export const ADMIN_STAGING_WORKER_UID = 'corre-aqui-admin-staging-rtdb'

const worker = `auth != null && auth.uid === '${ADMIN_STAGING_WORKER_UID}' && auth.token.firebase.sign_in_provider === 'custom' && auth.token.adminStagingRtdb === true && auth.token.adminStagingUntil > now`
const accountGuard = "root.child('adminUserModeration').child(auth.uid).child('sessionGuard')"
const sessionAllowed = `auth != null && auth.uid !== '${ADMIN_STAGING_WORKER_UID}' && ${accountGuard}.child('blocked').val() !== true && (!${accountGuard}.child('validAfter').exists() || auth.token.auth_time >= ${accountGuard}.child('validAfter').val())`

function protectSessions(node) {
  for (const [key, value] of Object.entries(node)) {
    if (key === '.read' || key === '.write') {
      if (typeof value === 'string' && /\bauth\b/u.test(value)) node[key] = `(${sessionAllowed}) && (${value})`
      else if (value !== false && value !== 'false') throw new Error('Unclassified client grant: ' + key)
    } else if (value && typeof value === 'object' && !Array.isArray(value)) {
      protectSessions(value)
    }
  }
}

function allow(node, key, condition = worker) {
  const grant = node[key]
  node[key] = grant === false || grant === 'false' || grant === undefined ? condition : `(${grant}) || (${condition})`
}

function windowOf(maximum) {
  return `((query.limitToFirst != null && query.limitToFirst <= ${maximum} && query.limitToLast == null) || (query.limitToLast != null && query.limitToLast <= ${maximum} && query.limitToFirst == null))`
}

function grow(node, ...path) {
  return path.reduce((current, key) => current[key] ??= {}, node)
}

export function buildAdminStagingRules(base) {
  if (!base?.rules?.users?.$uid || !base.rules.adminUserModeration || !base.rules.publicProfiles?.$uid || !base.rules.adminAuditLogs) {
    throw new Error('Unsupported baseline rules')
  }
  const candidate = structuredClone(base)
  const rules = candidate.rules
  protectSessions(rules)

  // The app's disconnect hooks may clear ephemeral state while an account is suspended.
  const offlineOwner = `auth != null && auth.uid !== '${ADMIN_STAGING_WORKER_UID}' && auth.uid === $uid && ${accountGuard}.child('blocked').val() === true`
  for (const path of ['presence', 'usuariosOnline', 'publicAvailability']) {
    allow(rules[path].$uid, '.write', `(${offlineOwner}) && !newData.exists()`)
  }
  const presence = rules.presence.$uid
  for (const field of ['online', 'disponivel']) {
    allow(grow(presence, field), '.write', `(${offlineOwner}) && data.parent().exists() && newData.val() === false`)
  }
  for (const field of ['local', 'latitude', 'longitude']) {
    allow(grow(presence, field), '.write', `(${offlineOwner}) && !newData.exists()`)
  }
  for (const field of ['lastSeen', 'updatedAt']) {
    allow(grow(presence, field), '.write', `(${offlineOwner}) && data.parent().exists() && newData.parent().child('online').val() === false && newData.isNumber() && newData.val() >= 0 && newData.val() <= now + 60000`)
  }

  for (const name of ['User', 'Order', 'Schedule', 'Notification', 'Report']) {
    const directory = rules[`admin${name}Directory`]
    allow(directory, '.read', `(${worker}) && ${windowOf(102)}`)
    for (const suffix of ['Directory', 'Stats', 'Relations']) {
      const record = grow(rules, `admin${name}${suffix}`, '$id')
      allow(record, '.read')
      allow(record, '.write')
    }
    const index = grow(rules, `admin${name}Indexes`, '$scope', '$sort')
    const search = grow(rules, `admin${name}Search`, '$scope')
    for (const location of [index, search]) {
      allow(location, '.read', `(${worker}) && ${windowOf(102)}`)
      allow(grow(location, '$entry'), '.write')
    }
  }

  allow(grow(rules, 'adminMetrics', 'global'), '.read')
  allow(rules.adminErrors, '.read', `(${worker}) && ${windowOf(102)}`)
  allow(grow(rules, 'adminErrors', '$fingerprint'), '.read')
  allow(grow(rules, 'adminErrors', '$fingerprint'), '.write', `(${worker}) && newData.exists()`)
  allow(grow(rules, 'adminErrorOccurrences', '$fingerprint'), '.read', `(${worker}) && ${windowOf(102)}`)
  allow(grow(rules, 'adminErrorOccurrences', '$fingerprint', '$occurrence'), '.write')
  allow(grow(rules, 'adminNotes', 'errors', '$fingerprint'), '.read', `(${worker}) && ${windowOf(52)}`)
  allow(grow(rules, 'adminNotes', 'errors', '$fingerprint', '$note'), '.write', `(${worker}) && !data.exists() && newData.exists()`)
  for (const access of ['.read', '.write']) allow(grow(rules, 'adminRateLimits', 'errorReport', '$uid', '$bucket'), access)

  const audit = rules.adminAuditLogs
  allow(audit, '.read', `(${worker}) && query.orderByChild === 'createdAt' && ${windowOf(102)}`)
  allow(audit, '.read', `(${worker}) && query.orderByChild === 'targetId' && query.equalTo != null && ${windowOf(102)}`)
  const entry = grow(audit, '$entry')
  allow(entry, '.read')
  const sameAudit = ['adminUid', 'adminRole', 'action', 'targetType', 'targetId', 'reason', 'createdAt', 'fingerprint']
    .map((field) => `newData.child('${field}').val() === data.child('${field}').val()`).join(' && ')
  allow(entry, '.write', `(${worker}) && newData.exists() && (!data.exists() || (data.child('metadata/state').val() === 'pending' && (newData.child('metadata/state').val() === 'pending' || newData.child('metadata/state').val() === 'completed') && ${sameAudit}))`)

  for (const scope of ['moderation', 'homologation']) {
    for (const access of ['.read', '.write']) allow(grow(rules, 'adminStagingOperations', scope, '$uid'), access)
  }
  allow(grow(rules, 'adminStagingAnnouncements', '$operation'), '.read')
  allow(grow(rules, 'adminStagingAnnouncements', '$operation'), '.write', `(${worker}) && newData.exists()`)
  const homologation = grow(rules, 'stagingHomologationAccounts', '$uid')
  allow(homologation, '.read')
  allow(homologation, '.write', `(${worker}) && newData.isBoolean()`)
  allow(rules.stagingHomologationAccounts, '.read', `(${worker}) && ${windowOf(51)}`)
  allow(rules.admins.$uid, '.read')

  const moderation = grow(rules, 'adminUserModeration', '$uid')
  allow(moderation, '.read')
  for (const name of ['revision', 'status', 'source', 'suspensionSource', 'suspensionProfile', 'professionalVerification', 'updatedAt']) {
    allow(grow(moderation, name), '.write')
  }
  const profile = rules.publicProfiles.$uid
  allow(profile, '.read')
  allow(profile, '.validate')
  for (const [key, check] of Object.entries({
    perfilVerificado: 'newData.val() === true',
    profileStatus: "(!newData.exists() || (newData.isString() && newData.val().length <= 40))",
    accountSuspended: "(!newData.exists() || newData.isBoolean())",
  })) {
    allow(profile[key], '.write', `(${worker}) && data.parent().exists() && ${check}`)
    allow(profile[key], '.validate', `(${worker}) && ${check}`)
  }
  allow(rules.professionalServices.$uid, '.read', `(${worker}) && ${windowOf(13)}`)

  const ticket = grow(rules, 'supportRequests', '$ticket')
  allow(rules.supportRequests, '.read', `(${worker}) && ${windowOf(26)}`)
  allow(ticket, '.read')
  const sameTicket = ['uid', 'reference', 'type', 'message', 'createdAt', 'selectedAt']
    .map((field) => `newData.child('${field}').val() === data.child('${field}').val()`).join(' && ')
  const ticketState = "newData.child('triageStatus').val() === 'in_review' || newData.child('triageStatus').val() === 'answered' || newData.child('triageStatus').val() === 'resolved'"
  allow(ticket, '.write', `(${worker}) && data.exists() && newData.exists() && ${sameTicket} && newData.child('status').val() === 'reviewed' && (${ticketState})`)
  const inbox = rules.notifications.$uid.$notificacaoId
  const noticeType = "(($notificacaoId.matches(/^admin_announcement_[0-9a-f-]{36}$/) && newData.child('tipo').val() === 'admin_announcement') || ($notificacaoId.matches(/^support_[0-9a-f]{64}$/) && newData.child('tipo').val() === 'support_reply'))"
  const noticeRead = "($notificacaoId.matches(/^admin_announcement_[0-9a-f-]{36}$/) || $notificacaoId.matches(/^support_[0-9a-f]{64}$/))"
  allow(inbox, '.read', `(${worker}) && ${noticeRead}`)
  allow(inbox, '.write', `(${worker}) && !data.exists() && newData.child('toUid').val() === $uid && newData.child('read').val() === false && newData.child('titulo').isString() && newData.child('titulo').val().length <= 160 && newData.child('mensagem').isString() && newData.child('mensagem').val().length <= 700 && newData.child('criadoEm').isNumber() && ${noticeType}`)
  allow(inbox.read, '.validate', `(${worker}) && newData.val() === false`)
  for (const field of ['toUid', 'tipo', 'titulo', 'mensagem', 'criadoEm', 'eventId']) grow(inbox, field)
  grow(inbox, '$field')['.validate'] = `!(${worker})`

  for (const field of ['nome', 'cidade', 'modoAtual', 'tipoContaInicial', 'plano', 'portfolioSchemaVersion', 'cadastroCompleto', 'onboardingCompleto', 'perfilCompleto', 'isCorre', 'isProfissional', 'xp', 'moedas', 'patenteCorre', 'patenteProf', 'criadoEm', 'updatedAt', 'visivel']) {
    allow(grow(rules, 'users', '$uid', field), '.read')
  }
  for (const field of ['online', 'lastSeen', 'updatedAt']) allow(grow(rules, 'presence', '$uid', field), '.read')
  for (const kind of ['client', 'professional']) {
    allow(grow(rules, 'users', '$uid', 'subscriptions', kind), '.read')
    allow(grow(rules, 'subscriptionPaymentHistory', '$uid', kind), '.read', `(${worker}) && ${windowOf(101)}`)
  }
  allow(grow(rules, 'users', '$uid', 'clientFreeOrderUsed'), '.read')
  return candidate
}
