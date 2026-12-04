import { randomBytes } from 'node:crypto'
import { isWorkIdentity } from './professionalAvailabilityServer.js'
import { describeSearchPartition, describeSearchSegment, pickDiscoverySamples, searchDescriptorPartition, searchDocumentSegment, searchUidPartition } from './professionalSearchIndexEngine.js'
import { readProfessionalSearchDocument } from './professionalSearchProfile.js'
import { createProfessionalSearchStore, encodeSearchIndexBlock, isSearchGeneration, SEARCH_INDEX_PAUSED, SEARCH_INDEX_REBUILDING, SEARCH_INDEX_VERSION } from './professionalSearchIndexStore.js'

const CONCURRENCY = 6
const BACKFILL_PAGE_SIZE = 80
const compareUid = (a, b) => a < b ? -1 : a === b ? 0 : 1

async function applyInBatches(items, operation) {
  const results = []
  for (let i = 0; i < items.length; i += CONCURRENCY) results.push(...await Promise.all(items.slice(i, i + CONCURRENCY).map(operation)))
  return results
}

async function writeSegment(store, current, rows) {
  if (!rows.size) return null
  const documents = [...rows.values()].sort((a, b) => compareUid(a.uid, b.uid))
  const block = encodeSearchIndexBlock(documents)
  if (current?.digest === block.digest) return current
  await store.write('segments', block)
  return { digest: block.digest, ...describeSearchSegment(documents) }
}

async function writeLocator(store, current, rows) {
  if (!rows.size) return null
  const block = encodeSearchIndexBlock([...rows.entries()].sort(([a], [b]) => compareUid(a, b)))
  if (current !== block.digest) await store.write('locators', block)
  return block.digest
}

async function writeDescriptors(store, current, descriptors) {
  if (!Object.keys(descriptors).length) return null
  const block = encodeSearchIndexBlock(descriptors)
  if (current?.digest === block.digest) return current
  await store.write('descriptors', block)
  return { digest: block.digest, ...describeSearchPartition(descriptors) }
}

async function activate(store, previous, directory, locators, now) {
  const block = encodeSearchIndexBlock({
    version: SEARCH_INDEX_VERSION,
    createdAt: now,
    previous: isSearchGeneration(previous) ? previous : null,
    cursorKey: randomBytes(32).toString('hex'),
    directory,
    locators,
    discovery: pickDiscoverySamples(directory, 24),
  })
  await store.write('generations', block)
  return await store.activate(previous, block.digest) ? block.digest : null
}

function bucket(partitions, key) {
  if (!partitions.has(key)) partitions.set(key, new Map())
  return partitions.get(key)
}

export async function publishInitialSearchIndex({ store, documents, now = Date.now(), resume = false }) {
  const expected = resume ? SEARCH_INDEX_REBUILDING : null
  if (await store.pointer() !== expected) throw new Error('professional_search_index_not_ready_for_backfill')
  const segments = new Map()
  const locators = new Map()
  for (const doc of documents) {
    if (!isWorkIdentity(doc.uid)) throw new Error('professional_search_document_invalid')
    const segment = searchDocumentSegment(doc)
    const locator = bucket(locators, searchUidPartition(doc.uid))
    if (locator.has(doc.uid)) throw new Error('professional_search_document_duplicate')
    locator.set(doc.uid, segment)
    bucket(segments, segment).set(doc.uid, doc)
  }
  const descriptors = new Map()
  for (const [key, summary] of await applyInBatches([...segments], async ([key, rows]) => [key, await writeSegment(store, null, rows)])) {
    bucket(descriptors, searchDescriptorPartition(key)).set(key, summary)
  }
  const directory = Object.fromEntries(await applyInBatches([...descriptors], async ([key, group]) => [key, await writeDescriptors(store, null, Object.fromEntries(group))]))
  const publishedLocators = Object.fromEntries(await applyInBatches([...locators], async ([key, rows]) => [key, await writeLocator(store, null, rows)]))
  const generation = await activate(store, expected, directory, publishedLocators, now)
  if (!generation) throw new Error('professional_search_index_conflict')
  return generation
}

export async function readSearchIndexBackfill({ database, now = Date.now() }) {
  const documents = []
  let cursor = ''
  do {
    let query = database.ref('publicProfiles').orderByKey()
    if (cursor) query = query.startAfter(cursor)
    const page = await query.limitToFirst(BACKFILL_PAGE_SIZE).get()
    const profiles = []
    page.forEach((child) => { profiles.push([child.key, child.val()]) })
    const rows = await applyInBatches(profiles.filter(([uid]) => isWorkIdentity(uid)),
      ([uid, profile]) => readProfessionalSearchDocument(database, uid, now, profile))
    documents.push(...rows.filter(Boolean))
    cursor = profiles.length === BACKFILL_PAGE_SIZE ? profiles.at(-1)[0] : ''
  } while (cursor)
  return documents
}

export function professionalSearchSourceUid(path) {
  const fields = String(path).replace(/^\//, '').split('/')
  const [root, uid, ...subpath] = fields
  if (!isWorkIdentity(uid)) return ''
  if (['publicProfiles', 'professionalServices', 'publicPortfolio', 'professionalWorkPreferences'].includes(root)) return uid
  if (root === 'users' && subpath.join('/') === 'portfolioSchemaVersion') return uid
  return ''
}

export function syncProfessionalSearchSourceWrite({ database, path, now, store }) {
  const uid = professionalSearchSourceUid(path)
  return uid ? refreshProfessionalSearchEntries({ database, uids: [uid], now, store }) : Promise.resolve(null)
}

export async function refreshProfessionalSearchEntries({ database, uids, now = Date.now(), store = createProfessionalSearchStore(database),
  readDocument = (uid) => readProfessionalSearchDocument(database, uid, now) }) {
  const ids = [...new Set(uids)]
  if (!ids.length || ids.length > 32 || !ids.every(isWorkIdentity)) throw new Error('professional_search_refresh_invalid')
  for (let attempt = 0; attempt < 4; attempt++) {
    const previous = await store.pointer()
    if (previous === SEARCH_INDEX_PAUSED) return { generation: null, changed: false, paused: true }
    if (!isSearchGeneration(previous)) throw new Error('professional_search_index_not_initialized')
    const manifest = await store.manifest(previous)
    if (!manifest) throw new Error('professional_search_index_invalid')
    const documents = await applyInBatches(ids, readDocument)
    const partitions = [...new Set(ids.map(searchUidPartition))]
    const locators = new Map(await applyInBatches(partitions, async (key) => [key, await store.locator(manifest.locators[key])]))
    const moves = ids.map((uid, index) => {
      const doc = documents[index]
      if (doc && doc.uid !== uid) throw new Error('professional_search_document_invalid')
      const locator = locators.get(searchUidPartition(uid))
      const from = locator.get(uid)
      const to = doc ? searchDocumentSegment(doc) : null
      if (to) locator.set(uid, to)
      else locator.delete(uid)
      return { uid, doc, from, to }
    })
    const affected = [...new Set(moves.flatMap(({ from, to }) => [from, to]).filter(Boolean))]
    const descriptorKeys = [...new Set(affected.map(searchDescriptorPartition))]
    const descriptors = new Map(await applyInBatches(descriptorKeys, async (key) => {
      const prior = manifest.directory[key]
      return [key, prior ? { ...await store.descriptors(prior.digest) } : {}]
    }))
    const previousSegment = (key) => descriptors.get(searchDescriptorPartition(key))[key]
    const replacements = await applyInBatches(affected, async (key) => {
      const saved = previousSegment(key)
      const rows = new Map(saved ? (await store.documents(saved.digest)).map((doc) => [doc.uid, doc]) : [])
      for (const { uid, doc, from, to } of moves) {
        if (from === key && to !== key) rows.delete(uid)
        if (to === key) rows.set(uid, doc)
      }
      return [key, await writeSegment(store, saved, rows)]
    })
    if (replacements.every(([key, descriptor]) => (previousSegment(key)?.digest || '') === (descriptor?.digest || ''))) return { generation: previous, changed: false }
    const directory = { ...manifest.directory }
    const nextLocators = { ...manifest.locators }
    for (const [key, segment] of replacements) {
      const partition = descriptors.get(searchDescriptorPartition(key))
      if (segment) partition[key] = segment
      else delete partition[key]
    }
    for (const [key, descriptor] of await applyInBatches([...descriptors], async ([key, rows]) => [key, await writeDescriptors(store, manifest.directory[key], rows)])) {
      if (descriptor) directory[key] = descriptor
      else delete directory[key]
    }
    for (const [key, digest] of await applyInBatches([...locators], async ([key, rows]) => [key, await writeLocator(store, manifest.locators[key], rows)])) {
      if (digest) nextLocators[key] = digest
      else delete nextLocators[key]
    }
    const generation = await activate(store, previous, directory, nextLocators, now)
    if (generation) return { generation, changed: true }
  }
  throw new Error('professional_search_index_conflict')
}
