import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { assertFails, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { get, ref, set } from 'firebase/database'
import { initializeApp, deleteApp } from 'firebase-admin/app'
import { getDatabase } from 'firebase-admin/database'
import {
  BEST_UID, FAR, NEAR, NOW, VIEWER, benchmarkSource, benchmarkWorker, createProfessionalSearchStore, createProfessionalSearchIndexWorker,
  PROFESSIONAL_SEARCH_INDEX_ROOT, publishInitialSearchIndex, readSearchIndexBackfill, searchWithProfessionalIndex,
} from './lib/professional-search-index-fixtures.mjs'

const projectId = 'demo-corre-aqui-search'
const target = /^(127\.0\.0\.1|localhost):(\d+)$/.exec(process.env.FIREBASE_DATABASE_EMULATOR_HOST || '')
assert.ok(target, 'Use exclusivamente um Firebase Emulator local.')
for (const variable of ['GCLOUD_PROJECT', 'GOOGLE_CLOUD_PROJECT']) {
  if (process.env[variable]) assert.equal(process.env[variable], projectId)
}
const environment = await initializeTestEnvironment({ projectId, database: {
  host: target[1], port: Number(target[2]), rules: await readFile(new URL('../database.rules.json', import.meta.url), 'utf8'),
} })
const app = initializeApp({ projectId, databaseURL: 'http://' + target[0] + '?ns=' + projectId }, 'search-index-test')
const database = getDatabase(app)
const store = createProfessionalSearchStore(database)
const owner = environment.authenticatedContext(BEST_UID).database()
const visitor = environment.unauthenticatedContext().database()
const input = { query: 'telescópio astronômico', location: { addressId: 'near' } }
const search = (body = input) => searchWithProfessionalIndex({ database, uid: VIEWER, input: body, now: NOW })
const handlers = createProfessionalSearchIndexWorker({ database, region: 'us-central1', onValueWritten(options, handler) {
  assert.equal(options.retry, true)
  assert.equal(options.instance, projectId)
  return handler
} })
const event = (path) => ({ instance: projectId, firebaseDatabaseHost: target[0], ref: path, params: { uid: BEST_UID } })
const initialProfilePath = 'publicProfiles/' + BEST_UID

try {
  assert.deepEqual(await handlers.searchProfileWritten({ ...event(initialProfilePath), instance: 'other-instance' }), { ignored: true, reason: 'event_scope_invalid' })
  assert.deepEqual(await handlers.searchProfileWritten(event(PROFESSIONAL_SEARCH_INDEX_ROOT + '/active')), { ignored: true, reason: 'event_scope_invalid' })
  await assert.rejects(handlers.searchProfileWritten(event(initialProfilePath)), /index_not_initialized/)
  const updates = { ['enderecos/' + VIEWER + '/near']: NEAR, 'enderecos/other/private': FAR }
  for (const index of [-1, ...Array.from({ length: 85 }, (_, row) => row)]) {
    const { uid, profile } = benchmarkWorker(index)
    updates['publicProfiles/' + uid] = profile
    updates['professionalWorkPreferences/' + uid] = benchmarkSource('professionalWorkPreferences/' + uid)
    updates['professionalServices/' + uid] = benchmarkSource('professionalServices/' + uid)
  }
  await database.ref().update(updates)
  assert.equal(await store.pointer(), null)
  const suggestions = await search({ view: 'discover' })
  assert.equal(suggestions.results.length, 12)
  assert.equal(suggestions.cursor, null)
  const byCategory = await search({ query: 'eletricista', categoryId: 'reparos' })
  assert.ok(byCategory.results.length > 0)
  const seen = new Set()
  let cursor = ''
  for (let page = 0; page < 8; page++) {
    const result = await search({ ...input, cursor })
    for (const hit of result.results) {
      assert.equal(seen.has(hit.uid), false)
      seen.add(hit.uid)
      if (hit.uid === BEST_UID) {
        assert.equal(hit.group, 'in_area')
        assert.equal(hit.matchedService?.title, 'Reparo de telescópio')
      }
    }
    if (!result.cursor) break
    cursor = result.cursor
  }
  assert.ok(seen.has(BEST_UID), 'catalog search finds a relevant profile across transition pages')
  await assert.rejects(search({ ...input, location: { addressId: 'private' } }), { code: 'work_address_required' })
  assert.equal((await database.ref(PROFESSIONAL_SEARCH_INDEX_ROOT).get()).exists(), false)

  const documents = await readSearchIndexBackfill({ database, now: NOW })
  assert.equal(documents.length, 86)
  const initial = await publishInitialSearchIndex({ store, documents, now: NOW })
  const first = await search()
  assert.equal(first.results[0]?.uid, BEST_UID)
  assert.equal(first.results[0]?.group, 'in_area')
  assert.equal(first.results[0]?.matchedService?.title, 'Reparo de telescópio')
  assert.doesNotMatch(JSON.stringify(first), /center|cursorKey|base|meters|"-22.905"/)
  await assertFails(get(ref(owner, PROFESSIONAL_SEARCH_INDEX_ROOT)))
  await assertFails(get(ref(owner, PROFESSIONAL_SEARCH_INDEX_ROOT + '/generations/' + initial)))
  await assertFails(get(ref(visitor, PROFESSIONAL_SEARCH_INDEX_ROOT + '/active')))
  await assertFails(set(ref(owner, PROFESSIONAL_SEARCH_INDEX_ROOT + '/active'), 'fake'))
  await assert.rejects(search({ ...input, location: { addressId: 'private' } }), { code: 'work_address_required' })

  const areaPath = 'professionalWorkPreferences/' + BEST_UID
  await database.ref(areaPath + '/base').set(FAR)
  assert.equal((await search()).results.some(({ uid }) => uid === BEST_UID), false, 'cobertura antiga é descartada na validação canônica')
  const moved = await handlers.searchAreaWritten(event(areaPath))
  assert.equal(moved.changed, true)
  assert.equal((await search()).results.find(({ uid }) => uid === BEST_UID)?.group, 'outside')

  const servicePath = 'professionalServices/' + BEST_UID + '/servico-a'
  const profilePath = 'publicProfiles/' + BEST_UID
  await database.ref().update({ [profilePath + '/nome']: 'Oficina Técnica', [servicePath + '/ativo']: false })
  assert.equal((await search()).results.some(({ uid }) => uid === BEST_UID), false)
  const changed = await Promise.all([handlers.searchProfileWritten(event(profilePath)), handlers.searchServiceWritten(event('professionalServices/' + BEST_UID))])
  assert.equal(changed.filter(({ changed }) => changed).length, 1)
  const edited = await search({ query: 'Oficina Técnica' })
  assert.equal(edited.results[0]?.nome, 'Oficina Técnica')
  await database.ref(profilePath + '/profileVisible').set(false)
  assert.equal((await search({ query: 'Oficina Técnica' })).results.some(({ uid }) => uid === BEST_UID), false)
  assert.equal((await handlers.searchProfileWritten(event(profilePath))).changed, true)
  assert.equal((await search({ query: 'Oficina Técnica' })).results.some(({ uid }) => uid === BEST_UID), false)

  const active = await store.active()
  assert.equal(await store.pause(active), true)
  assert.equal((await handlers.searchProfileWritten(event(profilePath))).paused, true)
  assert.equal(await store.activate('paused', 'rebuilding'), true)
  await assert.rejects(handlers.searchProfileWritten(event(profilePath)), /index_not_initialized/)
  const rebuilt = await readSearchIndexBackfill({ database, now: NOW })
  await database.ref(profilePath + '/profileVisible').set(true)
  await publishInitialSearchIndex({ store, documents: rebuilt, now: NOW + 500, resume: true })
  assert.equal((await handlers.searchProfileWritten(event(profilePath))).changed, true)
  assert.equal((await search({ query: 'Oficina Técnica' })).results[0]?.uid, BEST_UID)

  console.log('PASS Emulator: busca de transição com índice vazio, backfill de 86 perfis, ranking, privacidade, concorrência e retomada.')
} finally {
  await deleteApp(app)
  await environment.cleanup()
}
