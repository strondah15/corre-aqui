import { normalizeNotificationType } from './notificationPolicy.js'

export const NOTIFICATION_SOUND_URL = '/sounds/corre-aqui-notification.mp3'
const FRESH_EVENT_MS = 30_000
const SOUND_GAP_MS = 2_000
const MAX_TRACKED_EVENTS = 256
const MAX_SHARED_EVENTS = 24

const categoryByType = Object.freeze({
  novo_pedido: 'orders',
  pedido_aceito: 'orders',
  pedido_direto_aceito: 'orders',
  pedido_direto_recusado: 'orders',
  solicitacao_privada: 'orders',
  nova_mensagem: 'messages',
  chamar_atencao_chat: 'messages',
  agendamento_solicitado: 'schedules',
  agendamento_aceito: 'schedules',
  agendamento_recusado: 'schedules',
  horario_sugerido: 'schedules',
  horario_alterado: 'schedules',
  servico_portfolio_solicitado: 'orders',
  atendimento_iniciado: 'attendances',
  profissional_chegou: 'attendances',
  finalizacao_solicitada: 'attendances',
  atendimento_finalizado: 'attendances',
  pedido_cancelado: 'attendances',
  proposta_enviada: 'attendances',
  proposta_aceita: 'attendances',
  avaliacao_recebida: 'reviews',
})
const stateEvents = new Set(Object.keys(categoryByType).filter((type) => ![
  'nova_mensagem', 'chamar_atencao_chat', 'proposta_enviada', 'proposta_aceita', 'horario_sugerido', 'horario_alterado',
].includes(type)))

export function resolveNotificationSoundPreferences(account = {}) {
  const profile = account.profile || {}
  const settingsUi = account.settings?.ui || {}
  return {
    enabled: account.notificacoes !== false && profile.notificacoes !== false,
    sound: settingsUi.notificationSoundEnabled !== false,
    categories: settingsUi.notificationPreferences ?? profile.notificationPreferences ?? account.notificationPreferences ?? {},
  }
}

function normalizeEvent(entry) {
  const { notification: item, id } = entry
  if (!item) return null
  const type = normalizeNotificationType(item.tipo || item.type || item.tipoEvento)
  if (!Object.hasOwn(categoryByType, type)) return null
  const explicitTimestamp = item.criadoEm || item.createdAt || item.aceitoEm
  const time = Number(explicitTimestamp) || Date.parse(explicitTimestamp)
  const sourceId = String(item.pedidoId || item.privateRequestId || item.conversaId || item.action?.id || '')
  const kind = item.privateRequest === true || item.privateRequestId || item.origem === 'privateRequest' ? 'private' : 'public'
  const eventId = item.eventId || item.id || id
  const key = sourceId && stateEvents.has(type) ? [kind, type, sourceId].join(':') : eventId
  if (typeof key !== 'string' || !/^[A-Za-z0-9_:-]{1,350}$/.test(key) || !Number.isFinite(time)) return null
  return {
    key, time, sourceId, type, category: categoryByType[type],
    actor: item.fromUid || item.autor?.id || item.autor?.uid || item.atorUid || item.criadorUid,
    recipient: item.toUid || item.destinatarioUid,
    read: item.lida === true || item.read === true,
    eligible: entry.eligible !== false,
  }
}

export function createNotificationAudio({ createContext, fetchAudio }) {
  let context = null
  let buffer = null
  let loading = null
  let request = null
  let source = null

  function stop() {
    if (!source) return
    const active = source
    source = null
    active.onended = null
    try { active.stop() } catch {}
    try { active.disconnect() } catch {}
  }

  function prepare() {
    try {
      const audio = context || (context = createContext())
      if (!audio) return Promise.resolve(false)
      // Calling resume synchronously inside the interaction is required by autoplay policy.
      const resumed = audio.state === 'running' ? Promise.resolve() : Promise.resolve(audio.resume())
      if (!buffer && !loading) {
        request = new AbortController()
        const signal = request.signal
        loading = Promise.resolve().then(() => fetchAudio(signal))
          .then((bytes) => audio.decodeAudioData(bytes))
          .then((decoded) => { if (context === audio) buffer = decoded })
          .catch(() => {})
          .finally(() => { if (context === audio) loading = null })
      }
      return Promise.all([resumed, loading]).then(() => (
        context === audio && audio.state === 'running' && Boolean(buffer)
      )).catch(() => false)
    } catch {
      return Promise.resolve(false)
    }
  }

  function play() {
    if (!context || context.state !== 'running' || !buffer || source) return false
    try {
      const next = context.createBufferSource()
      next.buffer = buffer
      next.connect(context.destination)
      next.onended = () => {
        next.disconnect()
        if (source === next) source = null
      }
      source = next
      next.start()
      return true
    } catch {
      stop()
      return false
    }
  }

  function dispose() {
    stop()
    const previous = context
    context = null
    buffer = null
    loading = null
    request?.abort()
    request = null
    try { Promise.resolve(previous?.close()).catch(() => {}) } catch {}
  }

  return { prepare, play, stop, dispose, ready: () => context?.state === 'running' && Boolean(buffer) }
}

export function createNotificationSoundSession({ uid, audio, isCurrent, isVisible, storage, locks, clock = Date.now }) {
  const sessionStartedAt = clock()
  const scopes = new Set()
  const seen = new Map()
  const sharedKey = `correaqui:notification-sound:${uid}`
  let preferences = null
  let disposed = false
  let activeChat = ''
  let lastPlayedAt = -Infinity
  let foregroundSince = sessionStartedAt
  let preparing = false

  const live = () => !disposed && isCurrent() && isVisible()
  const enabled = () => live() && preferences?.enabled === true && preferences?.sound === true

  function playEvent(key) {
    const play = () => {
      const now = clock()
      if (!enabled() || now - lastPlayedAt < SOUND_GAP_MS) return
      let previous = []
      try {
        const stored = JSON.parse(storage?.getItem(sharedKey) || 'null')
        if (Array.isArray(stored)) {
          previous = stored.filter((event) => event && event.time <= now && now - event.time <= FRESH_EVENT_MS)
        }
      } catch {}
      if (previous.some((event) => event.key === key || now - event.time < SOUND_GAP_MS)) return
      if (!audio.play()) return
      lastPlayedAt = now
      try { storage?.setItem(sharedKey, JSON.stringify([...previous, { key, time: now }].slice(-MAX_SHARED_EVENTS))) } catch {}
    }

    if (locks?.request) {
      try {
        void Promise.resolve(locks.request(sharedKey, { ifAvailable: true }, (lock) => {
          if (lock) play()
        })).catch(() => {})
      } catch {}
    } else {
      play()
    }
  }

  function observe(scope, entries) {
    if (disposed || !isCurrent()) return
    const wasReady = scopes.has(scope)
    const now = clock()
    const byKey = new Map()
    for (const entry of entries) {
      const event = normalizeEvent(entry)
      if (!event || event.time < now - FRESH_EVENT_MS || event.time > now + 5_000) continue
      const previous = byKey.get(event.key)
      byKey.set(event.key, previous ? { ...event, read: previous.read || event.read } : event)
    }
    scopes.add(scope)

    let candidate = null
    for (const event of byKey.values()) {
      if (seen.has(event.key)) continue
      seen.set(event.key, now)
      if (!wasReady || event.time < foregroundSince || !event.eligible || event.read
        || !event.actor || event.actor === uid || (event.recipient && event.recipient !== uid)
        || preferences?.categories?.[event.category] === false
        || (event.category === 'messages' && event.sourceId && activeChat === event.sourceId)) continue
      if (!candidate || event.time > candidate.time) candidate = event
    }
    for (const [key, time] of seen) {
      if (seen.size <= MAX_TRACKED_EVENTS && now - time <= FRESH_EVENT_MS) break
      seen.delete(key)
    }
    if (candidate && enabled()) playEvent(candidate.key)
  }

  async function prepareWithDeadline() {
    let timer
    try {
      return await Promise.race([
        audio.prepare(),
        new Promise((resolve) => { timer = setTimeout(() => resolve(false), 3_000) }),
      ])
    } finally {
      clearTimeout(timer)
    }
  }

  function prepareFromInteraction(event) {
    if (!event.isTrusted || event.repeat || !enabled() || preparing || audio.ready()) return
    preparing = true
    void prepareWithDeadline().finally(() => { preparing = false })
  }

  async function preview() {
    if (!live()) return false
    return await prepareWithDeadline() && live() ? audio.play() : false
  }

  return {
    observe,
    resetScope: (scope) => scopes.delete(scope),
    applyPreferences: (next) => {
      preferences = next
      if (!enabled()) audio.stop()
    },
    setActiveChat: (id) => { activeChat = id },
    visibilityChanged: () => {
      foregroundSince = clock()
      if (!live()) audio.stop()
    },
    prepareFromInteraction,
    preview,
    dispose: () => {
      disposed = true
      scopes.clear()
      seen.clear()
      audio.dispose()
    },
  }
}
