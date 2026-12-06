import assert from 'node:assert/strict'
import test from 'node:test'
import {
  BEST_UID, FAR, NEAR, NOW, VIEWER, benchmarkWorker, benchmarkSource, createProfessionalSearchStore, mockSearchFirebase,
  PROFESSIONAL_SEARCH_INDEX_ROOT, professionalSearchSourceUid, projectProfessionalSearchDocument, publishInitialSearchIndex,
  refreshProfessionalSearchEntries, searchWithProfessionalIndex, service, worker,
} from './lib/professional-search-index-fixtures.mjs'
import {
  compareIndexedHits, evaluateSearchDocument, indexedSearchContext, searchAreaCells, searchPointCell,
} from '../src/lib/professionalSearchIndexEngine.js'
import { normalizeProfessionalSearch, PROFESSIONAL_SEARCH_GROUPS } from '../src/lib/professionalSearch.js'

const pass = async ({ uid, group, coverage, remote, score, serviceId }) => ({ uid, group, coverage, remote, score, serviceId })
const home = (center = NEAR) => ({ modes: ['client_address'], radiusKm: 10, center })
const doc = (uid, serviceName, area = home(), fields = {}) => projectProfessionalSearchDocument({
  uid, profile: worker(uid, fields), services: [service('repair-service', serviceName, 'Montagem e reparo de equipamentos')], area,
})
const run = (database, input, options = {}) => searchWithProfessionalIndex({ database, uid: VIEWER, input, now: NOW, hydrate: pass, ...options })
const init = (database, documents) => publishInitialSearchIndex({ store: createProfessionalSearchStore(database), documents, now: NOW })

test('uma ficha distante na ordem de UID chega ao primeiro resultado do índice', async () => {
  const database = mockSearchFirebase(benchmarkSource)
  const records = Array.from({ length: 1_000 }, (_, index) => projectProfessionalSearchDocument(benchmarkWorker(index)))
  const target = projectProfessionalSearchDocument(benchmarkWorker(-1))
  assert.ok(records.every(({ uid }) => uid < target.uid))
  await init(database, [...records, target])
  database.reset()
  const result = await searchWithProfessionalIndex({
    database, uid: VIEWER, input: { query: 'telescópios astronômico', location: { addressId: 'near' } }, now: NOW,
  })
  assert.equal(result.results[0].uid, BEST_UID)
  assert.equal(result.results[0].group, 'in_area')
  assert.equal(result.results[0].matchedService.title, 'Reparo de telescópio')
  assert.ok(database.counts.sourceProfiles <= 12)
  assert.equal(database.counts.writes, 0)
  assert.doesNotMatch(JSON.stringify(result), /\bcenter\b|meters|coordinates|cursorKey|"-22.905"/)
})

test('chaves derivadas cobrem prefixo, sinônimos, plural, acento e edição de um caractere', async () => {
  const database = mockSearchFirebase()
  const records = [
    doc('artist', 'Instalação de torneira'),
    doc('electrician', 'Eletricista especializado'),
    doc('cleaner', 'Faxina residencial'),
    projectProfessionalSearchDocument({
      uid: 'painter', area: home(),
      profile: worker('painter', { isCorre: true, isProfissional: false, profCategorias: [], correCategorias: ['casa'] }),
      services: [service('painter-service', 'Pintura decorativa', 'Retoque em vasos', { categoriaId: 'casa' })],
    }),
  ]
  await init(database, records)
  for (const query of ['instal', 'Instalações', 'TORNÊIRA', 'torniera', 'tornira', 'torneirra', 'tornejra']) {
    assert.equal((await run(database, { query })).results[0]?.uid, 'artist', query)
  }
  assert.equal((await run(database, { query: 'limpeza' })).results[0]?.uid, 'cleaner')
  assert.deepEqual((await run(database, { query: 'pintura' })).results, [])
  assert.equal((await run(database, { query: 'pintura', mode: 'corre' })).results[0]?.uid, 'painter')
})

test('geografia conserva candidatos em bordas de células, polos e antimeridiano', () => {
  const entries = [
    [{ lat: -22.999, lng: -43.001 }, { lat: -23.002, lng: -43.004 }],
    [{ lat: -0.001, lng: 179.99 }, { lat: 0.001, lng: -179.999 }],
    [{ lat: 89.98, lng: 10 }, { lat: 89.999, lng: -130 }],
    [{ lat: -89.98, lng: -40 }, { lat: -90, lng: 80 }],
  ]
  for (const [origin, target] of entries) assert.ok(searchAreaCells(home(origin)).includes(searchPointCell(target)), [origin, target].toString())
  assert.deepEqual(searchAreaCells({ modes: ['client_address'], radiusKm: 0 }), ['anywhere'])
})

test('a modalidade do serviço ranqueado é compatível com o grupo do resultado', async () => {
  const database = mockSearchFirebase()
  const record = projectProfessionalSearchDocument({
    uid: 'two-services', profile: worker('two-services'), area: { ...home(), modes: ['client_address', 'remote'] },
    services: [
      service('remote-repair', 'Reparo especializado', '', { atendeDomicilio: false }),
      service('home-repair', 'Visita técnica', 'Reparo especializado no local'),
    ],
  })
  await init(database, [record])
  const result = await run(database, { query: 'reparo especializado', location: { point: NEAR } })
  assert.equal(result.results[0].group, 'in_area')
  assert.equal(result.results[0].serviceId, 'home-repair')
})

test('paginação indexada coincide com ordenação exaustiva e fixa a geração original', async () => {
  const database = mockSearchFirebase()
  const records = Array.from({ length: 59 }, (_, index) => {
    const uid = 'fixture-' + String(index).padStart(3, '0')
    const area = index % 4 === 0 ? home(NEAR) : index % 4 === 1 ? home(FAR) : index % 4 === 2 ? { modes: ['remote'] } : null
    return doc(uid, 'Conserto eletrônico', area)
  })
  await init(database, records)
  const input = { query: 'conserto', location: { point: NEAR } }
  const context = indexedSearchContext({ terms: normalizeProfessionalSearch(input.query), uid: VIEWER, mode: 'profissional', categoryId: '' }, NEAR)
  const expected = PROFESSIONAL_SEARCH_GROUPS.flatMap(([group]) => records.map((row) => evaluateSearchDocument(row, context))
    .filter((hit) => hit?.group === group).sort(compareIndexedHits).map(({ uid }) => uid))
  const first = await run(database, input)
  assert.equal(first.results.length, 12)
  const extra = doc('new-stronger', 'Conserto de Conserto', home(NEAR), { nome: 'Conserto urgente' })
  await refreshProfessionalSearchEntries({ database, uids: [extra.uid], readDocument: async () => extra, now: NOW + 10_000 })
  assert.equal((await run(database, input)).results[0].uid, extra.uid)
  const result = [...first.results]
  let cursor = first.cursor
  while (cursor) {
    const page = await run(database, { ...input, cursor })
    result.push(...page.results)
    cursor = page.cursor
    assert.ok(result.length <= records.length)
  }
  assert.deepEqual(result.map(({ uid }) => uid), expected)
  assert.deepEqual(result.map(({ rank }) => rank), records.map((_, index) => index))
})

test('cursor é autenticado e vinculado à conta, filtros, referência e prazo', async () => {
  const database = mockSearchFirebase()
  await init(database, Array.from({ length: 15 }, (_, index) => doc('worker-' + index, 'Pintura')))
  const input = { query: '', location: { point: NEAR } }
  const { cursor } = await run(database, input)
  assert.ok(cursor)
  const damaged = cursor.slice(0, -8) + (cursor.at(-8) === 'A' ? 'B' : 'A') + cursor.slice(-7)
  await Promise.all([
    run(database, { ...input, cursor: damaged }),
    run(database, { ...input, cursor, query: 'pintura' }),
    run(database, { cursor, location: { point: FAR } }),
    run(database, { ...input, cursor }, { uid: 'someone-else' }),
    run(database, { ...input, cursor }, { now: NOW + 601_000 }),
  ].map((attempt) => assert.rejects(attempt, { code: 'professional_search_cursor_expired' })))
  await database.ref(PROFESSIONAL_SEARCH_INDEX_ROOT + '/active').set(null)
  await assert.rejects(run(database, { ...input, cursor }), { code: 'professional_search_cursor_expired' })
})

test('quando muitas fichas foram revogadas, o cursor alcança todas as fichas ainda válidas', async () => {
  const database = mockSearchFirebase()
  const records = Array.from({ length: 84 }, (_, index) => doc('worker-' + String(index).padStart(3, '0'), 'Pintura'))
  await init(database, records)
  const input = { location: { point: NEAR } }
  const valid = new Set(records.slice(63).map(({ uid }) => uid))
  const hydrate = async (hit) => valid.has(hit.uid) ? pass(hit) : null
  const first = await run(database, input, { hydrate })
  assert.deepEqual(first.results, [])
  assert.ok(first.cursor)
  const output = []
  let cursor = first.cursor
  while (cursor) {
    const page = await run(database, { ...input, cursor }, { hydrate })
    output.push(...page.results.map(({ uid }) => uid))
    cursor = page.cursor
  }
  assert.deepEqual(output, [...valid])
})

test('descoberta inicial lê a amostra publicada, preservando a busca nacional explícita', async () => {
  const database = mockSearchFirebase(benchmarkSource)
  const records = Array.from({ length: 150 }, (_, index) => projectProfessionalSearchDocument(benchmarkWorker(index)))
  await init(database, [...records, projectProfessionalSearchDocument(benchmarkWorker(-1))])
  database.reset()
  const initial = await searchWithProfessionalIndex({ database, uid: VIEWER, input: { view: 'discover' }, now: NOW })
  assert.equal(initial.results.length, 12)
  assert.equal(initial.cursor, null)
  assert.equal(database.counts.segments, 0)
  assert.ok(database.counts.sourceProfiles <= 24)
  assert.ok(new Set(initial.results.map(({ cidade }) => cidade)).size > 1)
  await assert.rejects(run(database, { view: 'discover', query: 'pintura' }), { code: 'professional_search_invalid' })
  const directed = await run(database, { query: 'telescópio astronômico', location: { point: NEAR } })
  assert.equal(directed.results[0].uid, BEST_UID)
  assert.equal(directed.results[0].group, 'in_area')
})

test('rollback por CAS rejeita ponteiro obsoleto, pausa eventos e permite carga nova explícita', async () => {
  const database = mockSearchFirebase()
  const store = createProfessionalSearchStore(database)
  const documents = Array.from({ length: 14 }, (_, index) => doc('rollback-' + String(index), 'Pintura'))
  const generation = await init(database, documents)
  const input = { location: { point: NEAR } }
  const page = await run(database, input)
  assert.ok(page.cursor)
  assert.equal(await store.pause('1'.repeat(64)), false)
  assert.equal(await store.pause(generation), true)
  assert.equal(await store.active(), null)
  assert.ok(await store.manifest(generation))
  await assert.rejects(run(database, { ...input, cursor: page.cursor }), { code: 'professional_search_cursor_expired' })
  database.reset()
  assert.equal((await refreshProfessionalSearchEntries({ database, uids: [documents[0].uid], readDocument: async () => assert.fail('processou evento pausado') })).paused, true)
  assert.equal(database.counts.writes, 0)
  await assert.rejects(init(database, documents), /not_ready_for_backfill/)
  await assert.rejects(publishInitialSearchIndex({ store, documents, now: NOW + 100, resume: true }), /not_ready_for_backfill/)
  assert.equal(await store.activate('paused', 'rebuilding'), true)
  assert.equal(await store.active(), null)
  await assert.rejects(refreshProfessionalSearchEntries({ database, uids: [documents[0].uid] }), /professional_search_index_not_initialized/)
  const resumed = await publishInitialSearchIndex({ store, documents, now: NOW + 100, resume: true })
  assert.notEqual(resumed, generation)
  assert.equal(await store.active(), resumed)
  const renamed = doc(documents[0].uid, 'Serviço alterado durante a nova carga')
  assert.equal((await refreshProfessionalSearchEntries({ database, uids: [renamed.uid], readDocument: async () => renamed })).changed, true)
  assert.equal((await run(database, { query: 'alterado durante a nova carga' })).results[0]?.uid, renamed.uid)
})

test('edições, remoção e movimento de base atualizam somente as partições atingidas e são idempotentes', async () => {
  const database = mockSearchFirebase()
  const renamed = doc('first', 'Restauração de relógios', home(FAR))
  const second = doc('second', 'Reparo doméstico')
  const remote = doc('remote', 'Suporte de informática', { modes: ['remote'] })
  await init(database, [doc('first', 'Manutenção de portas'), second, remote])
  database.reset()
  const refresh = (uids, readDocument) => refreshProfessionalSearchEntries({ database, uids, readDocument, now: NOW + 1000 })
  const [one, two] = await Promise.all([
    refresh(['first'], async () => renamed),
    refresh(['second'], async () => null),
  ])
  assert.equal(one.changed, true)
  assert.equal(two.changed, true)
  assert.equal((await run(database, { query: 'relógio', location: { point: NEAR } })).results[0].group, 'outside')
  assert.deepEqual((await run(database, { query: 'portas' })).results, [])
  assert.deepEqual((await run(database, { query: 'doméstico' })).results, [])
  assert.equal((await run(database, { query: 'informática' })).results[0].group, 'remote')
  const seenWrites = database.counts.writes
  assert.equal((await refresh(['first'], async () => renamed)).changed, false)
  assert.equal(database.counts.writes, seenWrites)
  for (const path of ['publicProfiles/first', 'professionalServices/first/id', 'publicPortfolio/first/id', 'professionalWorkPreferences/first/area', 'users/first/portfolioSchemaVersion']) {
    assert.equal(professionalSearchSourceUid(path), 'first')
  }
  assert.equal(professionalSearchSourceUid('publicAvailability/first'), '')
  assert.equal(professionalSearchSourceUid('users/first/subscriptions'), '')
})
