import { normalizeNotificationType } from './notificationPolicy.js'

export const NOTIFICATION_SOUND_URL = '/sounds/corre-aqui-notification.mp3'
const FRESH_EVENT_MS = 30_000
const SOUND_GAP_MS = 2_000
const MAX_TRACKED_EVENTS = 256
const MAX_SHARED_EVENTS = 24
const chatEffectTones = Object.freeze({ send: [580, 820], recordStart: [460, 660], recordEnd: [660, 490], recordCancel: [360, 240] })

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
    chatEffects: settingsUi.chatEffectsEnabled !== false,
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
    if (!source) return false
    const active = source
    source = null
    active.node.onended = null
    try { active.node.stop() } catch {}
    active.finish()
    return true
  }

  function output(node, dispose = () => {}) {
    const finish = () => {
      node.onended = null
      if (source?.node === node) source = null
      try { node.disconnect() } catch {}
      dispose()
    }
    source = { node, finish }
    node.onended = finish
  }

  function prepareEffects() {
    try {
      const audio = context || (context = createContext())
      if (!audio) return Promise.resolve(false)
      // Chrome needs resume to be called directly from the original interaction.
      const resumed = audio.state === 'running' ? Promise.resolve() : Promise.resolve(audio.resume())
      return resumed.then(() => context === audio && audio.state === 'running').catch(() => false)
    } catch {
      return Promise.resolve(false)
    }
  }

  function prepare() {
    try {
      const resumed = prepareEffects()
      const audio = context
      if (!audio) return Promise.resolve(false)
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
      output(next)
      next.start()
      return true
    } catch {
      stop()
      return false
    }
  }

  function playEffect(name) {
    if (!Object.hasOwn(chatEffectTones, name) || context?.state !== 'running' || source) return Promise.resolve(false)
    const tone = chatEffectTones[name]
    return new Promise((resolve) => {
      let node
      let gain
      try {
        node = context.createOscillator()
        gain = context.createGain()
        const start = context.currentTime
        const end = start + 0.09
        node.type = 'sine'
        node.frequency.setValueAtTime(tone[0], start)
        node.frequency.exponentialRampToValueAtTime(tone[1], end)
        gain.gain.setValueAtTime(0.0001, start)
        gain.gain.linearRampToValueAtTime(0.055, start + 0.012)
        gain.gain.exponentialRampToValueAtTime(0.0001, end)
        node.connect(gain)
        gain.connect(context.destination)
        output(node, () => { gain.disconnect(); resolve(true) })
        node.start(start)
        node.stop(end)
      } catch {
        if (source?.node === node) stop()
        else { node?.disconnect(); gain?.disconnect() }
        resolve(false)
      }
    })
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

  return {
    prepare, prepareEffects, play, playEffect, stop, dispose,
    ready: () => context?.state === 'running' && Boolean(buffer),
    effectsReady: () => context?.state === 'running',
    outputDrainMs: () => Math.max(60, Math.ceil(1_000 * ((context?.baseLatency || 0) + (context?.outputLatency || 0)))),
  }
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
  let capture = null

  const live = () => !disposed && isCurrent() && isVisible()
  const enabled = () => live() && preferences?.enabled === true && preferences?.sound === true
  const effectsEnabled = () => live() && preferences?.chatEffects === true

  function playEvent(key) {
    const play = () => {
      const now = clock()
      if (!enabled() || capture || now - lastPlayedAt < SOUND_GAP_MS) return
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

  function observe(scope, entries, fromChat = false) {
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
      const inOpenChat = event.category === 'messages' && event.sourceId && activeChat === event.sourceId
      if (fromChat && !inOpenChat) continue
      const noticeSuppressed = !fromChat && inOpenChat
      const previous = seen.get(event.key)
      if (previous && !(fromChat && previous.noticeOnly)) continue
      seen.set(event.key, { time: now, noticeOnly: noticeSuppressed && event.type === 'nova_mensagem' })
      if (!wasReady || event.time < foregroundSince || !event.eligible || event.read
        || !event.actor || event.actor === uid || (event.recipient && event.recipient !== uid)
        || preferences?.categories?.[event.category] === false
        || noticeSuppressed) continue
      if (!candidate || event.time > candidate.time) candidate = event
    }
    for (const [key, event] of seen) {
      if (seen.size <= MAX_TRACKED_EVENTS && now - event.time <= FRESH_EVENT_MS) break
      seen.delete(key)
    }
    if (candidate && enabled()) playEvent(candidate.key)
  }

  async function withDeadline(result, milliseconds) {
    let timer
    try {
      return await Promise.race([
        result,
        new Promise((resolve) => { timer = setTimeout(() => resolve(false), milliseconds) }),
      ])
    } finally {
      clearTimeout(timer)
    }
  }

  function prepareFromInteraction(event) {
    if (!event.isTrusted || event.repeat || preparing) return
    const withNotifications = enabled() && !audio.ready()
    if (!withNotifications && (!effectsEnabled() || audio.effectsReady())) return
    preparing = true
    void withDeadline(withNotifications ? audio.prepare() : audio.prepareEffects(), 3_000).finally(() => { preparing = false })
  }

  async function preview() {
    if (!live() || capture) return false
    return await withDeadline(audio.prepare(), 3_000) && live() && !capture ? audio.play() : false
  }

  function playChatEffect(name) {
    if (capture || !effectsEnabled()) return
    void audio.playEffect(name)
  }

  function beginChatCapture() {
    if (!live() || capture) return null
    const ticket = { preparing: true }
    capture = ticket
    const stoppedPlayback = audio.stop()
    const ready = (async () => {
      const resumed = effectsEnabled() && await withDeadline(audio.prepareEffects(), 130)
      if (capture !== ticket) return
      const startCue = resumed && effectsEnabled()
      if (startCue) await withDeadline(audio.playEffect('recordStart'), 200)
      if (capture !== ticket) return
      audio.stop()
      if (startCue || stoppedPlayback) {
        await new Promise((resolve) => setTimeout(resolve, audio.outputDrainMs?.() || 60))
      }
      ticket.preparing = false
    })()
    return {
      ready,
      release: (name) => {
        if (capture !== ticket) return
        if (ticket.preparing) audio.stop()
        capture = null
        if (name) playChatEffect(name)
      },
    }
  }

  return {
    observe,
    resetScope: (scope) => scopes.delete(scope),
    applyPreferences: (next) => {
      const playedNotifications = enabled()
      const playedEffects = effectsEnabled()
      preferences = next
      if ((playedNotifications && !enabled()) || (playedEffects && !effectsEnabled())) audio.stop()
    },
    setActiveChat: (id) => { activeChat = id },
    visibilityChanged: () => {
      foregroundSince = clock()
      if (!live()) audio.stop()
    },
    prepareFromInteraction,
    preview,
    beginChatCapture,
    playChatEffect,
    dispose: () => {
      disposed = true
      capture = null
      scopes.clear()
      seen.clear()
      audio.dispose()
    },
  }
}
