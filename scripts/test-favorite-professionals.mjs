import assert from 'node:assert/strict'
import test from 'node:test'
import { createFavoriteSession, favoriteProfessionalIds, FAVORITE_LIMIT } from '../src/lib/favoriteProfessionals.js'

const uid = 'person-a'
const target = 'professional-a'

function fixture({ initial = {}, isOnline = () => true, transact } = {}) {
  let current = true
  let stored = initial
  let subscription
  let reads = 0
  let writes = 0

  const session = createFavoriteSession({
    uid,
    isCurrent: () => current,
    isOnline,
    listen(onData, onError) {
      reads += 1
      subscription = { onData, onError }
      onData(stored)
      return () => { subscription = null }
    },
    async transact(update) {
      writes += 1
      if (transact) return transact(update)
      const next = update(stored)
      if (next !== undefined) {
        stored = next
        subscription?.onData(stored)
      }
      return { committed: next !== undefined, snapshot: { val: () => stored } }
    },
  })

  return {
    session,
    stored: () => stored,
    reads: () => reads,
    writes: () => writes,
    disconnect: () => { current = false },
    listener: () => subscription,
  }
}

test('usa a mesma contagem de favoritos verdadeiros para ler e gravar, preservando outros dados', async () => {
  const initial = { 'false-item': false, [uid]: true, 'bad key': true, 'legacy-value': { timestamp: 123 } }
  for (let i = 0; i < FAVORITE_LIMIT - 1; i += 1) initial['worker-' + i] = true
  const f = fixture({ initial })
  const unlisten = f.session.subscribe(() => {})
  assert.equal(f.session.getSnapshot().ids.length, FAVORITE_LIMIT - 1)

  await f.session.change(target, true)
  assert.equal(favoriteProfessionalIds(f.stored(), uid).length, FAVORITE_LIMIT)
  assert.equal(f.stored()[target], true)
  assert.deepEqual(f.stored()['legacy-value'], initial['legacy-value'])
  assert.equal(f.stored()['false-item'], false)
  assert.equal(f.stored()['bad key'], true)
  await f.session.change('another-profile', true)
  assert.match(f.session.getSnapshot().mutationError.message, /limite de 40 favoritos/)
  assert.equal(Object.hasOwn(f.stored(), 'another-profile'), false)

  await f.session.change(target, false)
  assert.equal(f.session.getSnapshot().ids.includes(target), false)
  assert.equal(favoriteProfessionalIds(f.stored(), uid).length, FAVORITE_LIMIT - 1)
  unlisten()
})

test('ficha e lista compartilham uma leitura e confirmam o estado ao reabrir', async () => {
  const f = fixture()
  const offProfile = f.session.subscribe(() => {})
  const offList = f.session.subscribe(() => {})
  assert.equal(f.reads(), 1)
  await f.session.change(target, true)
  offProfile()
  assert.equal(f.session.getSnapshot().ids.includes(target), true)
  assert.equal(f.reads(), 1)
  offList()
  assert.equal(f.listener(), null)
  const off = f.session.subscribe(() => {})
  assert.equal(f.session.getSnapshot().ids.includes(target), true)
  off()
})

test('toques concorrentes ficam bloqueados e uma falha reverte o coração otimista', async () => {
  let rejectWrite
  const f = fixture({
    initial: { [target]: true },
    transact: () => new Promise((resolve, reject) => { rejectWrite = reject }),
  })
  f.session.subscribe(() => {})
  const pending = f.session.change(target, false)
  assert.deepEqual(f.session.getSnapshot().pending, { target, saved: false })
  await f.session.change(target, true)
  assert.equal(f.writes(), 1)

  rejectWrite(Object.assign(new Error('test'), { code: 'NETWORK_ERROR' }))
  await pending
  const result = f.session.getSnapshot()
  assert.equal(result.pending, null)
  assert.deepEqual(result.ids, [target])
  assert.match(result.mutationError.message, /sem conexão/)
})

test('leitura negada, sessão ausente, perfil próprio e sem conexão não iniciam gravação', async () => {
  const f = fixture()
  const offline = fixture({ isOnline: () => false })
  f.session.subscribe(() => {})
  offline.session.subscribe(() => {})
  await f.session.change(uid, true)
  await f.session.change('invalid profile', true)
  assert.equal(f.writes(), 0)
  f.listener().onError({ code: 'PERMISSION_DENIED' })
  await f.session.change(target, true)
  assert.equal(f.writes(), 0)
  assert.match(f.session.getSnapshot().readError, /não tem permissão/)
  await offline.session.change(target, true)
  assert.equal(offline.writes(), 0)
  assert.match(offline.session.getSnapshot().mutationError.message, /sem conexão/)
  f.disconnect()
  await f.session.change(target, true)
  assert.equal(f.writes(), 0)
})

test('callbacks atrasados da conta anterior são descartados na troca de sessão', async () => {
  let finishWrite
  let shouldUpdate
  const f = fixture({ transact: (update) => new Promise((resolve) => {
    shouldUpdate = update
    finishWrite = resolve
  }) })
  let notifications = 0
  f.session.subscribe(() => { notifications += 1 })

  const pending = f.session.change(target, true)
  const staleUpdate = f.listener().onData
  f.disconnect()
  assert.equal(shouldUpdate({}), undefined)
  const before = notifications
  staleUpdate({ [target]: true })
  finishWrite({ committed: true, snapshot: { val: () => ({ [target]: true }) } })
  await pending
  assert.equal(notifications, before)
  assert.deepEqual(f.session.getSnapshot().ids, [])
  assert.equal(f.session.getSnapshot().pending, null)
})
