import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import {
  createNotificationAudio,
  createNotificationSoundSession,
  NOTIFICATION_SOUND_URL,
  resolveNotificationSoundPreferences,
} from '../src/lib/notificationSound.js'

const start = 1_795_000_000_000

function fixture({ uid = 'person-a', clock, storage, locks } = {}) {
  let now = start
  let current = true
  let visible = true
  const calls = { prepare: 0, play: 0, stop: 0, dispose: 0, effects: [] }
  const audio = {
    prepare: async () => { calls.prepare++; return true },
    play: () => { calls.play++; return true },
    stop: () => { calls.stop++ },
    dispose: () => { calls.dispose++ },
    ready: () => false,
    effectsReady: () => false,
    prepareEffects: async () => true,
    playEffect: async (name) => { calls.effects.push(name); return true },
  }
  const session = createNotificationSoundSession({
    uid, audio, storage, locks, clock: clock ?? (() => now), isCurrent: () => current, isVisible: () => visible,
  })
  session.applyPreferences(resolveNotificationSoundPreferences())
  return {
    session, calls,
    advance: (ms) => { now += ms },
    loseSession: () => { current = false },
    setVisibility: (next) => { visible = next; session.visibilityChanged() },
  }
}

function notice(id, at, fields = {}, options = {}) {
  return { id, ...options, notification: { tipo: 'nova_mensagem', criadoEm: at, fromUid: 'person-b', ...fields } }
}

test('o MP3 servido é o original aprovado e mantém o tamanho de 11.948 bytes', async () => {
  const audio = await readFile(new URL(`../public${NOTIFICATION_SOUND_URL}`, import.meta.url))
  assert.equal(audio.length, 11948)
  assert.equal(createHash('sha256').update(audio).digest('hex'), '348ff5dc69d82ae2bc59e05c40a5dc02159acbd4c74a978da96248d854b60a23')
})

test('ignora o primeiro snapshot, favoritos antigos, leitura, a própria conta e destinatários divergentes', () => {
  const f = fixture()
  const { session, calls } = f
  session.observe('notifications', [notice('from-first-snapshot', start)])
  f.advance(5_000)
  session.observe('notifications', [
    notice('from-first-snapshot', start),
    notice('before-login', start - 5_000),
    notice('old', start - 120_000),
    notice('already-read', start + 1_000, { lida: true }),
    notice('mine', start + 1_000, { fromUid: 'person-a' }),
    notice('wrong-recipient', start + 1_000, { toUid: 'person-c' }),
    notice('unknown-actor', start + 1_000, { fromUid: '' }),
  ])
  assert.equal(calls.play, 0)
  session.observe('notifications', [notice('real-event', start + 5_000)])
  assert.equal(calls.play, 1)
})

test('consolida os espelhos do aceite e limita rajadas sem guardar uma fila de som', () => {
  const f = fixture()
  f.session.observe('notifications', [])
  f.advance(500)
  const legacy = notice('old-id', start + 400, { tipo: 'corre_aceito', pedidoId: 'order-1' })
  const modern = notice('new-id', start + 400, { tipo: 'pedido_aceito', pedidoId: 'order-1' })
  const burst = [legacy, modern, notice('another-event', start + 300)]
  f.session.observe('notifications', burst)
  assert.equal(f.calls.play, 1)
  f.session.observe('notifications', [notice('during-gap', start + 500), ...burst])
  f.advance(2_200)
  f.session.observe('notifications', [notice('during-gap', start + 500), ...burst])
  assert.equal(f.calls.play, 1)
  f.session.observe('notifications', [notice('after-gap', start + 2700)])
  assert.equal(f.calls.play, 2)
})

test('preserva as preferências antigas e novas e silencia a conversa aberta', async () => {
  const f = fixture()
  const { session, calls } = f
  session.observe('notifications', [])
  session.setActiveChat('chat-1')
  f.advance(400)
  session.observe('notifications', [notice('in-active-chat', start + 200, { conversaId: 'chat-1' })])
  assert.equal(calls.play, 0)
  session.setActiveChat('')
  session.applyPreferences(resolveNotificationSoundPreferences({ profile: { notificationPreferences: { messages: false } } }))
  session.observe('notifications', [notice('category-off', start + 300)])
  assert.equal(calls.play, 0)
  session.applyPreferences(resolveNotificationSoundPreferences({ settings: { ui: { notificationSoundEnabled: false } } }))
  session.observe('notifications', [notice('sound-off', start + 300)])
  assert.equal(calls.play, 0)
  assert.equal(await session.preview(), true, 'teste manual é deliberado')
  session.applyPreferences(resolveNotificationSoundPreferences({ notificacoes: false }))
  f.advance(2_200)
  session.observe('notifications', [notice('all-off', start + 2_500)])
  assert.equal(calls.play, 1)
})

test('segundo plano e troca de conta descartam avisos interrompidos', () => {
  const f = fixture()
  f.session.observe('notifications', [])
  f.advance(500)
  f.setVisibility(false)
  f.session.observe('notifications', [notice('in-background', start + 500)])
  f.advance(2_500)
  f.setVisibility(true)
  f.session.observe('notifications', [notice('in-background', start + 500), notice('late-while-hidden', start + 1_500)])
  assert.equal(f.calls.play, 0)
  f.loseSession()
  f.session.observe('notifications', [notice('after-switch', start + 3_000)])
  f.session.dispose()
  assert.equal(f.calls.play, 0)
  assert.equal(f.calls.dispose, 1)
})

test('chat aberto toca pelo histórico ao vivo, com deduplicação da notificação e filtros', () => {
  const { session, calls, advance } = fixture()
  const event = (id, time) => notice(id, time, { pedidoId: 'chat-1', toUid: 'person-a' })
  session.setActiveChat('chat-1')
  session.observe('notifications', [event('opening', start)])
  session.observe('chat:chat-1', [event('history', start)], true)
  assert.equal(calls.play, 0)
  advance(2_100)
  const incoming = event('one-event', start + 2_100)
  session.observe('notifications', [incoming])
  assert.equal(calls.play, 0)
  session.observe('chat:chat-1', [incoming], true)
  assert.equal(calls.play, 1)
  session.setActiveChat('')
  advance(2_100)
  session.observe('notifications', [incoming])
  assert.equal(calls.play, 1)
  session.setActiveChat('chat-1')
  session.applyPreferences(resolveNotificationSoundPreferences({ settings: { ui: { notificationPreferences: { messages: false } } } }))
  session.observe('chat:chat-1', [event('muted', start + 4_200)], true)
  assert.equal(calls.play, 1)
})

test('efeitos de conversa são independentes, e todos os avisos do app ficam em silêncio durante a captura', async () => {
  const { session, calls, advance } = fixture()
  session.observe('notifications', [])
  const hold = session.beginChatCapture()
  assert.equal(session.beginChatCapture(), null)
  await hold.ready
  assert.deepEqual(calls.effects, ['recordStart'])
  session.playChatEffect('send')
  assert.equal(await session.preview(), false)
  advance(2_100)
  const duringCapture = notice('during-capture', start + 2_100)
  session.observe('notifications', [duringCapture])
  assert.equal(calls.play, 0)
  hold.release('recordEnd')
  session.observe('notifications', [duringCapture])
  assert.equal(calls.play, 0)
  assert.deepEqual(calls.effects, ['recordStart', 'recordEnd'])
  session.applyPreferences(resolveNotificationSoundPreferences({ settings: { ui: { chatEffectsEnabled: false } } }))
  const muted = session.beginChatCapture()
  await muted.ready
  muted.release('recordCancel')
  session.playChatEffect('send')
  assert.deepEqual(calls.effects, ['recordStart', 'recordEnd'])
  session.observe('notifications', [notice('notification-independent', start + 2_100)])
  assert.equal(calls.play, 1)
})

test('pedidos novos respeitam a elegibilidade no momento em que chegam', () => {
  const f = fixture()
  const order = (id, eligible) => notice(id, start + 100, { tipo: 'novo_pedido', pedidoId: id }, { eligible })
  f.advance(200)
  f.session.observe('openOrders', [order('initial', true)])
  f.session.observe('openOrders', [order('outside-filter', false)])
  f.session.observe('openOrders', [order('outside-filter', true)])
  assert.equal(f.calls.play, 0)
  f.session.observe('openOrders', [order('fresh-order', true)])
  assert.equal(f.calls.play, 1)
  f.session.resetScope('openOrders')
  f.advance(2_500)
  f.session.observe('openOrders', [order('while-off-tab', true)])
  assert.equal(f.calls.play, 1)
})

test('abas da mesma conta compartilham a deduplicação pelo Web Locks e storage', () => {
  let now = start
  const values = new Map()
  const storage = { getItem: values.get.bind(values), setItem: values.set.bind(values) }
  const locks = { request: (_key, _options, handler) => Promise.resolve(handler({})) }
  const sameClock = () => now
  const one = fixture({ clock: sameClock, storage, locks })
  const two = fixture({ clock: sameClock, storage, locks })
  one.session.observe('notifications', [])
  two.session.observe('notifications', [])
  now += 500
  const first = notice('shared-1', now)
  one.session.observe('notifications', [first])
  two.session.observe('notifications', [first])
  assert.equal(one.calls.play + two.calls.play, 1)
  now += 2_500
  one.session.observe('notifications', [notice('shared-2', now)])
  const third = fixture({ clock: sameClock, storage, locks })
  third.session.observe('notifications', [])
  now += 2_500
  third.session.observe('notifications', [notice('shared-1', now)])
  assert.equal(third.calls.play, 0)
})

test('um único contexto e download atendem cliques simultâneos, bloqueio e limpeza', async () => {
  let starts = 0
  let contexts = 0
  let requests = 0
  let closed = false
  let stopped = false
  const context = {
    state: 'suspended',
    destination: {},
    resume: async () => { context.state = 'running' },
    close: async () => { closed = true },
    decodeAudioData: async () => ({ duration: 1 }),
    createBufferSource: () => ({
      connect: () => {}, disconnect: () => {}, start: () => { starts++ }, stop: () => { stopped = true },
    }),
  }
  const audio = createNotificationAudio({
    createContext: () => { contexts++; return context },
    fetchAudio: async () => { requests++; return new ArrayBuffer(1) },
  })
  assert.equal(audio.play(), false)
  assert.equal(contexts + requests, 0)
  assert.deepEqual(await Promise.all([audio.prepare(), audio.prepare()]), [true, true])
  assert.equal(contexts, 1)
  assert.equal(requests, 1)
  assert.equal(audio.play(), true)
  assert.equal(audio.play(), false)
  assert.equal(starts, 1)
  audio.dispose()
  assert.ok(closed && stopped)
  assert.equal(audio.play(), false)

  const blocked = createNotificationAudio({
    createContext: () => ({ ...context, state: 'suspended', resume: async () => { throw new Error('autoplay') } }),
    fetchAudio: async () => new ArrayBuffer(1),
  })
  assert.equal(await blocked.prepare(), false)
  assert.equal(blocked.play(), false)
  blocked.dispose()
})

test('eventos sintéticos não preparam áudio e um gesto válido prepara uma vez enquanto carrega', async () => {
  const f = fixture()
  f.session.prepareFromInteraction({ isTrusted: false })
  assert.equal(f.calls.prepare, 0)
  f.session.prepareFromInteraction({ isTrusted: true })
  f.session.prepareFromInteraction({ isTrusted: true })
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(f.calls.prepare, 1)
})
