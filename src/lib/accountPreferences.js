import { normalizeNotificationType } from './notificationPolicy.js'

export const DEFAULT_ACCOUNT_PRIVACY = Object.freeze({
  profileVisible: true,
  profileVisibilityExplicit: false,
  shareLocationDuringActiveJob: true,
  sharePhoneDuringActiveJob: false,
  showOnlineStatus: true,
  allowPublicContact: false,
})

const legacyNotificationCategories = ['orders', 'messages', 'schedules', 'attendances', 'reviews']

export function readNotificationPreferences(account = {}) {
  const source = {
    ...account.notificationPreferences,
    ...account.profile?.notificationPreferences,
    ...account.settings?.ui?.notificationPreferences,
  }
  return {
    ...Object.fromEntries(legacyNotificationCategories.map((key) => [key, source[key] !== false])),
    professionalRequests: (source.professionalRequests ?? source.orders) !== false,
    proposals: (source.proposals ?? source.attendances) !== false,
  }
}

export const NOTIFICATION_CATEGORIES = Object.freeze({
  novo_pedido: 'orders', pedido_aceito: 'orders',
  pedido_direto_aceito: 'professionalRequests', pedido_direto_recusado: 'professionalRequests',
  solicitacao_privada: 'professionalRequests', servico_portfolio_solicitado: 'professionalRequests',
  nova_mensagem: 'messages', chamar_atencao_chat: 'messages',
  agendamento_solicitado: 'schedules', agendamento_aceito: 'schedules', agendamento_recusado: 'schedules',
  horario_sugerido: 'schedules', horario_alterado: 'schedules',
  atendimento_iniciado: 'attendances', profissional_chegou: 'attendances', finalizacao_solicitada: 'attendances',
  atendimento_finalizado: 'attendances', pedido_cancelado: 'attendances',
  proposta_enviada: 'proposals', proposta_aceita: 'proposals', avaliacao_recebida: 'reviews',
})

export function allowsNotificationPreference(account, type) {
  const category = NOTIFICATION_CATEGORIES[normalizeNotificationType(type)]
  return !category || readNotificationPreferences(account)[category] !== false
}

export function allowsAccountNotifications(account = {}) {
  return account.notificacoes !== false && account.profile?.notificacoes !== false
}

export function acceptsImmediateWork(account) {
  return account?.settings?.work?.acceptNewServices !== false
}

export function readAccountPrivacy(account = {}) {
  const value = account.privacy || {}
  const explicit = value.profileVisibilityExplicit ?? value.profileVisibleExplicit
    ?? account.profile?.profileVisibilityExplicit ?? false
  return {
    profileVisible: value.profileVisible !== false || explicit !== true,
    profileVisibilityExplicit: explicit === true,
    shareLocationDuringActiveJob: value.shareLocationDuringActiveJob !== false,
    sharePhoneDuringActiveJob: value.sharePhoneDuringActiveJob === true,
    showOnlineStatus: (value.showOnlineStatus ?? account.showOnlineStatus ?? account.profile?.showOnlineStatus) !== false,
    allowPublicContact: (value.allowPublicContact ?? account.allowPublicContact ?? account.profile?.allowPublicContact) === true,
  }
}

export function buildAccountPreferenceUpdates({ uid, account, publicProfile, setting, value, timestamp }) {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(uid) || typeof value !== 'boolean') throw new Error('invalid_account_preference')
  const base = `users/${uid}`
  const publicBase = `publicProfiles/${uid}`
  const publicExists = publicProfile?.uid === uid || publicProfile?.id === uid
  if (setting === 'acceptNewServices') return { [`${base}/settings/work/acceptNewServices`]: value }

  if (setting === 'agendaAberta') {
    if (!publicExists) throw new Error('professional_profile_missing')
    return {
      [`${base}/settings/work/agendaOpen`]: value,
      [`${publicBase}/agendaAberta`]: value,
      [`${publicBase}/updatedAt`]: timestamp,
      [`${publicBase}/atualizadoEm`]: timestamp,
    }
  }

  if (setting.startsWith('notification:')) {
    const key = setting.slice(13)
    if (!Object.hasOwn(readNotificationPreferences(account), key)) throw new Error('invalid_account_preference')
    return { [`${base}/settings/ui/notificationPreferences/${key}`]: value }
  }
  if (setting === 'notificationVibrationEnabled') return { [`${base}/settings/ui/${setting}`]: value }
  if (setting === 'resumeNotifications' && value === true) return { [`${base}/notificacoes`]: true, [`${base}/profile/notificacoes`]: true }

  if (!['profileVisible', 'showOnlineStatus', 'sharePhoneDuringActiveJob', 'allowPublicContact'].includes(setting)) {
    throw new Error('invalid_account_preference')
  }
  const fields = readAccountPrivacy(account)
  const updates = Object.fromEntries(Object.entries(fields).filter(([field]) => typeof account?.privacy?.[field] !== 'boolean')
    .map(([field, enabled]) => [`${base}/privacy/${field}`, enabled]))
  updates[`${base}/privacy/${setting}`] = value
  updates[`${base}/privacy/updatedAt`] = timestamp
  if (setting === 'profileVisible') updates[`${base}/privacy/profileVisibilityExplicit`] = true
  if (setting === 'showOnlineStatus' || setting === 'allowPublicContact') updates[`${base}/${setting}`] = value

  if (!publicExists || setting === 'sharePhoneDuringActiveJob') return updates
  updates[`${publicBase}/${setting}`] = value
  updates[`${publicBase}/updatedAt`] = timestamp
  updates[`${publicBase}/atualizadoEm`] = timestamp
  if (setting === 'profileVisible') {
    updates[`${publicBase}/profileVisibilityExplicit`] = true
    updates[`${publicBase}/visibility`] = value ? 'public' : 'private'
    if (value && publicProfile.profileVisible === false && ['paused', 'pausado'].includes(publicProfile.profileStatus)) {
      updates[`${publicBase}/profileStatus`] = 'active'
    }
    if (value && publicProfile.visivel === false) updates[`${publicBase}/visivel`] = true
  }
  if (setting === 'allowPublicContact') {
    const candidate = account?.profile?.profissional?.whatsapp || account?.profile?.whatsapp || publicProfile?.profWhats || ''
    const phone = String(candidate).replace(/\D/g, '')
    const contact = value && phone.length >= 10 && phone.length <= 15 ? phone : null
    updates[`${publicBase}/profWhats`] = contact
    if (publicProfile.profissional) updates[`${publicBase}/profissional/whatsapp`] = contact
    if (!publicProfile.profissional) delete updates[`${publicBase}/profWhats`]
  }
  return updates
}
