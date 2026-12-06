import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'
import { buildPublicRequest } from '../src/lib/publicRequests.js'
import { createPublicationStamp } from '../src/lib/pedidoPublication.js'
import { classifyOrderWork, openOrderWorkBlock } from '../src/lib/workModalities.js'

const source = new URL('../src/', import.meta.url)
const runtime = { db: null, service: null }
globalThis.workModalitiesTest = runtime
const mocks = {
  'next/server': 'export const NextResponse = Response',
  '@/lib/commercialServer': `
    export const getAuthenticatedUid = async request => request.headers.get('Authorization').slice(7)
    export const getCommercialDatabase = () => globalThis.workModalitiesTest.db
    export const safeText = value => String(value)
    export const cleanFirebasePayload = value => value
  `,
  '@/lib/firebaseAdmin': `
    export const isFirebaseAdminConfigured = () => true
    export const getFirebaseAdminDatabase = () => globalThis.workModalitiesTest.db
    export const getFirebaseAdminAuth = () => ({ verifyIdToken: async (uid, checkRevocation) => {
      if (!checkRevocation || uid === 'revoked') throw new Error('revoked')
      return { uid }
    } })
  `,
  '@/lib/subscriptionServer': `
    export const defaultClientSubscription = value => value
    export const ensureProfessionalFeatureAccess = async () => ({})
    export const ensureClientDirectRequestAccess = async () => ({ account: {}, subscription: {} })
  `,
  '@/lib/stagingHomologationAccess': `
    export const STAGING_HOMOLOGATION_SOURCE = 'test'
    export const getStagingHomologationAccess = async () => ({ staging: true, allowed: true })
  `,
  '@/lib/professionalServiceCatalog': `
    export const resolveAuthoritativeProfessionalService = async () => globalThis.workModalitiesTest.service
    export const buildProfessionalServiceContractSnapshot = value => value
  `,
}

const resolver = registerHooks({
  resolve(specifier, context, next) {
    if (Object.hasOwn(mocks, specifier)) {
      return { url: 'data:text/javascript,' + encodeURIComponent(mocks[specifier]), shortCircuit: true }
    }
    if (specifier.startsWith('@/')) return next(new URL(specifier.slice(2) + '.js', source).href, context)
    if (context.parentURL?.startsWith(source.href) && /^\.{1,2}\//.test(specifier) && !/\.(js|json)$/.test(specifier)) {
      return next(specifier + '.js', context)
    }
    return next(specifier, context)
  },
})
const { POST: publish } = await import('../src/app/api/pedidos/create/route.js')
const { POST: claim } = await import('../src/app/api/pedidos/claim/route.js')
const { POST: requestService } = await import('../src/app/api/private-requests/create/route.js')
resolver.deregister()

const snapshot = (value) => ({ val: () => value ?? null })
const call = (handler, uid, body) => handler(new Request('http://127.0.0.1', {
  method: 'POST', headers: { Authorization: 'Bearer ' + uid }, body: JSON.stringify(body),
}))

function databaseWith(records = {}, beforeTransaction) {
  const values = new Map(Object.entries(records))
  const writes = []
  const set = (path, value) => {
    writes.push(path)
    values.set(path, value)
  }
  const database = {
    values, writes,
    ref(path) {
      return {
        get: async () => snapshot(values.get(path)),
        push: () => ({ key: 'new-order' }),
        set: async (value) => set(path, value),
        update: async (changes) => Object.entries(changes).forEach(([key, value]) => set(key, value)),
        async transaction(change) {
          beforeTransaction?.(path, values)
          const current = values.get(path)
          const next = change(current ?? null)
          if (next === undefined) return { committed: false, snapshot: snapshot(current) }
          set(path, next)
          return { committed: true, snapshot: snapshot(next) }
        },
      }
    },
  }
  runtime.db = database
  return database
}

test('compras e entregas vão para Corres; especialidades e categorias mistas mantêm destinos distintos', () => {
  const classify = (categoriaId, titulo) => classifyOrderWork({ categoriaId, titulo, modoPedido: 'corre' })
  assert.equal(classify('compras', 'Comprar um chuveiro').requiresQualification, false)
  assert.equal(classify('entregas', 'Entregar material para eletricista').mode, 'corre')
  assert.equal(classify('compras', 'Comprar material para instalação elétrica').requiresQualification, false)
  assert.equal(classifyOrderWork({ categoriaId: 'pets', titulo: 'Passear com cachorro' }).mode, 'geral')
  assert.equal(classify('REPARO', 'Desentupir uma pia').mode, 'profissional')
  assert.equal(classify('servicos_gerais', 'Montar um guarda-roupa').category.id, 'casa')
  assert.equal(classify('servicos_gerais', 'Trocar o disjuntor').requiresQualification, true)
  assert.equal(classify('cuidados', 'Sessão de fisioterapia').requiresQualification, true)
  assert.equal(classify('servicos_gerais', 'Preciso de uma enfermeira').requiresQualification, true)
  assert.equal(openOrderWorkBlock({ modoPedido: 'geral' }, {}), '')
})

test('a publicação reclassifica o pedido mesmo com modalidade e rótulo falsos no corpo', async () => {
  const database = databaseWith({ 'users/client': { nome: 'Cliente sintético' } })
  const response = await call(publish, 'client', { order: {
    titulo: 'Preciso de um conserto de torneira', categoriaId: 'reparo', categoriaLabel: 'Entregas', modoPedido: 'corre',
  } })
  assert.equal(response.status, 200)
  for (const path of ['pedidos/new-order', 'publicRequests/new-order']) {
    assert.equal(database.values.get(path).modoPedido, 'profissional')
    assert.equal(database.values.get(path).categoriaId, 'reparos')
    assert.equal(database.values.get(path).categoriaLabel, 'Reparos')
  }
  const restrictedDb = databaseWith()
  const denied = await call(publish, 'client', { order: { titulo: 'Aplicar uma injeção', categoriaId: 'compras' } })
  assert.equal(denied.status, 409)
  assert.equal((await denied.json()).error, 'work_qualification_unavailable')
  assert.deepEqual(restrictedDb.writes, [])
})

function orderFixture(duringClaim) {
  const pedido = {
    id: 'order', titulo: 'Reparar torneira', categoriaId: 'reparos', modoPedido: 'profissional',
    status: 'aberto', criador: { id: 'client', nome: 'Cliente sintético' },
  }
  pedido.publicacao = createPublicationStamp({ pedido, now: 1 })
  return databaseWith({
    'pedidos/order': pedido, 'publicRequests/order': buildPublicRequest(pedido),
    'users/worker': { isCorre: true, isProfissional: true, profCategorias: ['tecnologia'] },
  }, duringClaim)
}

test('o aceite valida a conta e a categoria do pedido privado, inclusive no callback da transação', async () => {
  const order = { pedidoId: 'order', categoriaId: 'tecnologia' }
  const database = orderFixture()
  assert.equal((await call(claim, 'revoked', order)).status, 401)
  assert.equal((await (await call(claim, 'worker', order)).json()).reason, 'professional_category_required')
  database.values.set('users/worker', { isCorre: true, isProfissional: false })
  database.values.set('publicProfiles/worker', { isProfissional: true, profCategorias: ['reparos'] })
  assert.equal((await (await call(claim, 'worker', order)).json()).reason, 'professional_role_required')
  assert.deepEqual(database.writes, [])
  database.values.set('users/worker', { isCorre: true, isProfissional: true, profCategorias: ['reparos'] })
  assert.equal((await call(claim, 'worker', order)).status, 200)
  assert.equal(database.values.get('pedidos/order').aceite.id, 'worker')
  assert.equal((await (await call(claim, 'worker', order)).json()).reason, 'already_accepted')

  const changed = orderFixture((path, values) => {
    if (path === 'pedidos/order') values.set(path, { ...values.get(path), titulo: 'Trocar disjuntor' })
  })
  changed.values.set('users/worker', { isProfissional: true, profCategorias: ['reparos'] })
  const conflict = await call(claim, 'worker', order)
  assert.equal(conflict.status, 409)
  assert.equal((await conflict.json()).reason, 'work_qualification_unavailable')
  assert.deepEqual(changed.writes, [])
})

test('pedido direto e agendamento conferem o serviço publicado e um selo genérico nunca habilita a atividade', async () => {
  const database = databaseWith({ 'publicProfiles/worker': { isProfissional: true, perfilVerificado: true } })
  runtime.service = { nome: 'Eletricista especializado', categoriaId: 'reparos', ativo: true }
  for (const tipo of ['pedido_direto', 'agendamento']) {
    const response = await call(requestService, 'client', {
      profissionalId: 'worker', tipo, servico: { id: 'service', nome: 'Levar encomenda', categoriaId: 'entregas' },
    })
    assert.equal(response.status, 409)
    assert.equal((await response.json()).error, 'work_qualification_unavailable')
  }
  assert.deepEqual(database.writes, [])
})
