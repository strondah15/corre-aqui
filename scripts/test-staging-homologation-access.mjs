import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { getStagingHomologationAccess } from '../src/lib/stagingHomologationAccess.js'

const client = 'homolog-fixture-client'
const professional = 'homolog-fixture-professional'
const fresh = 'homolog-fixture-unused'
const staging = {
  CORRE_AQUI_ENV: 'staging',
  VERCEL_ENV: 'preview',
  VERCEL_TARGET_ENV: 'preview',
  VERCEL_GIT_COMMIT_REF: 'codex/staging/consolidated-2026-09-07',
  VERCEL_PROJECT_ID: 'prj_M3gKqNx4UkEzAEgL4pcyoYG5kTUB',
  FIREBASE_ADMIN_CREDENTIALS: '',
  FIREBASE_ADMIN_PROJECT_ID: 'corre-aqui-staging',
  FIREBASE_ADMIN_CLIENT_EMAIL: 'operator@example.test',
  FIREBASE_ADMIN_PRIVATE_KEY: 'fixture-not-a-credential',
  FIREBASE_ADMIN_DATABASE_URL: 'https://corre-aqui-staging-default-rtdb.firebaseio.com',
  NEXT_PUBLIC_FIREBASE_PROJECT_ID: 'corre-aqui-staging',
  NEXT_PUBLIC_FIREBASE_DATABASE_URL: 'https://corre-aqui-staging-default-rtdb.firebaseio.com',
  STAGING_SUBSCRIPTION_FIXTURES_ENABLED: 'false',
}
const now = Date.now()
const expiredProfessional = { status: 'expired', trialStartedAt: now - 120 * 86_400_000, trialEndsAt: now - 30 * 86_400_000 }
const fixtures = {
  users: {
    [client]: { clientFreeOrderUsed: true, subscriptions: { client: { status: 'expired', expiresAt: now - 1 } } },
    [professional]: { subscriptions: { professional: expiredProfessional } },
    [fresh]: { nome: 'Conta fictícia' },
    ordinary: { clientFreeOrderUsed: true, subscriptions: { professional: expiredProfessional } },
  },
  pedidos: { earlier: { criador: { id: client }, status: 'finalizado' } },
  subscriptionPaymentHistory: { [client]: { client: { historical: { id: 'historical', amountInCents: 1990, currency: 'BRL' } } } },
  processedPaymentEvents: { historical: { status: 'processed' } },
  stagingHomologationAccounts: { [client]: true, [professional]: true, [fresh]: true, ordinary: 'true' },
}
const data = structuredClone(fixtures)
const reads = []
let sequence = 0
const splitPath = (path) => path.split('/').filter(Boolean)
const read = (path) => splitPath(path).reduce((value, child) => value?.[child], data)
const write = (path, value) => {
  const children = splitPath(path)
  const target = children.slice(0, -1).reduce((parent, child) => parent[child] ||= {}, data)
  target[children.at(-1)] = structuredClone(value)
}
const snapshot = (value) => ({ val: () => structuredClone(value ?? null), exists: () => value != null })
const database = {
  ref(path = '') {
    return {
      get: async () => { reads.push(path); return snapshot(read(path)) },
      orderByChild: (field) => ({
        equalTo: (uid) => ({
          async get() {
            assert.equal(field, 'criador/id')
            reads.push(`${path}:${uid}`)
            return snapshot(Object.fromEntries(Object.entries(read(path) || {}).filter(([, order]) => order.criador.id === uid)))
          },
        }),
      }),
      push: () => ({ key: `order-${++sequence}` }),
      update: async (entries) => { assert.equal(path, ''); Object.entries(entries).forEach(([key, value]) => write(key, value)) },
      set: async (value) => write(path, value),
      transaction: async (update) => {
        const result = update(snapshot(read(path)).val())
        if (result !== undefined) write(path, result)
        return { committed: result !== undefined, snapshot: snapshot(read(path)) }
      },
    }
  },
}

assert.deepEqual(await getStagingHomologationAccess(database, client, staging), { staging: true, allowed: true })
assert.equal((await getStagingHomologationAccess(database, client.toUpperCase(), staging)).allowed, false)
assert.equal((await getStagingHomologationAccess(database, 'ordinary', staging)).allowed, false, 'somente booleano true concede acesso')
assert.equal((await getStagingHomologationAccess(database, 'fixture-other', staging)).allowed, false)
assert.equal((await getStagingHomologationAccess(database, '../invalid', staging)).allowed, false)
for (const override of [
  { CORRE_AQUI_ENV: 'production' },
  { VERCEL_ENV: 'production' },
  { VERCEL_TARGET_ENV: 'production' },
  { VERCEL_GIT_COMMIT_REF: 'main' },
  { VERCEL_GIT_COMMIT_REF: 'codex/another-preview' },
  { VERCEL_PROJECT_ID: 'another-project' },
  { FIREBASE_ADMIN_PROJECT_ID: 'corre-aqui-3f9ec' },
  { FIREBASE_ADMIN_DATABASE_URL: '' },
  { NEXT_PUBLIC_FIREBASE_PROJECT_ID: 'corre-aqui-3f9ec' },
  { NEXT_PUBLIC_FIREBASE_DATABASE_URL: 'https://corre-aqui-3f9ec-default-rtdb.firebaseio.com' },
  { FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099' },
  { FIREBASE_DATABASE_EMULATOR_HOST: '127.0.0.1:9000' },
]) {
  const numReads = reads.length
  const access = await getStagingHomologationAccess(database, client, { ...staging, ...override })
  assert.deepEqual(access, { staging: false, allowed: false }, JSON.stringify(override))
  assert.equal(reads.length, numReads, 'ambiente divergente não consulta o RTDB por homologação')
}

const fixtureKey = Symbol.for('corre-aqui.homologation-test')
globalThis[fixtureKey] = database
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'next/server') return next('next/server.js', context)
    if (specifier === '@/lib/commercialServer') {
      const mocked = `
        export const getCommercialDatabase = () => globalThis[Symbol.for('corre-aqui.homologation-test')]
        export const safeText = (value) => String(value || '').trim()
        export const getAuthenticatedUid = (request) => {
          const token = request.headers.get('authorization') || ''
          if (!token.startsWith('Bearer fixture-')) throw Object.assign(new Error('unauthorized'), { status: 401 })
          return token.slice('Bearer fixture-'.length)
        }
      `
      return { shortCircuit: true, url: `data:text/javascript,${encodeURIComponent(mocked)}` }
    }
    if (specifier.startsWith('@/')) return { shortCircuit: true, url: new URL(`../src/${specifier.slice(2)}.js`, import.meta.url).href }
    return next(specifier, context)
  },
})

const previousEnv = { ...process.env }
Object.assign(process.env, staging)
delete process.env.FIREBASE_AUTH_EMULATOR_HOST
delete process.env.FIREBASE_DATABASE_EMULATOR_HOST
try {
  const { POST } = await import('../src/app/api/pedidos/create/route.js')
  const {
    ensureClientDirectRequestAccess,
    ensureProfessionalFeatureAccess,
    ensureProfessionalTrial,
    readSubscriptionAccessSummary,
  } = await import('../src/lib/subscriptionServer.js')
  const order = async (uid, body = {}) => {
    const result = await POST(new Request('https://preview.example.test/api/pedidos/create', {
      method: 'POST',
      headers: uid ? { authorization: `Bearer fixture-${uid}` } : {},
      body: JSON.stringify({ order: { titulo: 'Pedido de teste', modoPedido: 'geral' }, ...body }),
    }))
    return { status: result.status, body: await result.json() }
  }
  assert.equal((await order(null)).status, 401)
  for (let i = 0; i < 3; i += 1) {
    const result = await order(client)
    assert.equal(result.status, 200)
    assert.equal(result.body.accessReason, 'staging_homologation')
  }
  assert.ok(!reads.some((path) => path.startsWith('pedidos:')), 'conta autorizada não carrega histórico de pedidos para o limite')
  assert.deepEqual(data.users[client], fixtures.users[client])
  assert.deepEqual(data.subscriptionPaymentHistory, fixtures.subscriptionPaymentHistory)
  assert.deepEqual(data.processedPaymentEvents, fixtures.processedPaymentEvents)
  assert.equal((await order('ordinary', { uid: client, homologationAccess: true })).status, 402)
  assert.equal((await ensureClientDirectRequestAccess(database, client)).accessSource, 'staging_homologation')
  await assert.rejects(ensureClientDirectRequestAccess(database, 'ordinary'), { status: 402 })
  await ensureProfessionalFeatureAccess(database, professional)
  await ensureProfessionalTrial(database, fresh)
  assert.deepEqual(data.users[professional], fixtures.users[professional])
  assert.deepEqual(data.users[fresh], fixtures.users[fresh])
  await assert.rejects(ensureProfessionalFeatureAccess(database, 'ordinary'), { status: 402 })
  const access = await readSubscriptionAccessSummary(database, client)
  assert.deepEqual(access.capabilities, { clientDirectRequests: true, homologationAccess: true })
  assert.equal(access.subscriptions.client.active, false)
  assert.deepEqual((await readSubscriptionAccessSummary(database, 'ordinary')).capabilities, { clientDirectRequests: false })

  const trialOrder = await order(fresh)
  assert.equal(trialOrder.status, 200)
  assert.equal(data.stagingHomologationOrders[fresh][trialOrder.body.order.id], true)
  assert.equal(data.publicRequests[trialOrder.body.order.id].homologationAccess, undefined)
  assert.deepEqual(data.users[fresh], fixtures.users[fresh])
  for (const uid of [client, professional, fresh]) data.stagingHomologationAccounts[uid] = false
  assert.equal((await order(client)).status, 402, 'remoção da lista restaura o bloqueio do cliente que gastou a gratuidade')
  await assert.rejects(ensureClientDirectRequestAccess(database, client), { status: 402 })
  await assert.rejects(ensureProfessionalFeatureAccess(database, professional), { status: 402 })
  const firstOrdinaryOrder = await order(fresh)
  assert.equal(firstOrdinaryOrder.status, 200)
  assert.equal(firstOrdinaryOrder.body.accessReason, 'first_free_order')
  assert.equal(data.users[fresh].clientFreeOrderUsed, true)
  assert.equal((await order(fresh)).status, 409)
  assert.equal(data.stagingHomologationOrders[fresh][trialOrder.body.order.id], true)
  assert.deepEqual(data.subscriptionPaymentHistory, fixtures.subscriptionPaymentHistory)
  assert.deepEqual(data.processedPaymentEvents, fixtures.processedPaymentEvents)
} finally {
  for (const key of Object.keys(process.env)) if (!(key in previousEnv)) delete process.env[key]
  Object.assign(process.env, previousEnv)
  hooks.deregister()
  delete globalThis[fixtureKey]
}

console.log('Homologação Staging: UID autenticado, isolamento, pedidos ilimitados, acesso profissional, gratuidade, revogação e histórico OK')
