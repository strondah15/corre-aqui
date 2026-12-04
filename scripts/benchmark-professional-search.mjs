import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import {
  BEST_UID, NOW, VIEWER, benchmarkRegions, benchmarkSource, benchmarkWorker, createProfessionalSearchStore, mockSearchFirebase,
  projectProfessionalSearchDocument, publishInitialSearchIndex, refreshProfessionalSearchEntries, searchWithProfessionalIndex,
} from './lib/professional-search-index-fixtures.mjs'

const sizesArg = process.argv.find((value) => value.startsWith('--sizes='))?.slice(8)
const sizes = sizesArg ? sizesArg.split(',').map(Number) : [1_000, 10_000, 100_000]
assert.ok(sizes.every((size) => Number.isInteger(size) && size >= 1_000 && size <= 100_000))
const queries = [
  ['initial-discovery', { view: 'discover' }],
  ['specific-near', { query: 'telescópio astronômico', location: { addressId: 'near' } }],
  ['common-near', { query: 'eletricista', location: { addressId: 'near' } }],
  ['unfiltered-national', { query: '' }],
]
const round = (number) => Number(number.toFixed(2))
const percentile = (numbers, p) => numbers.slice().sort((a, b) => a - b)[Math.ceil(numbers.length * p) - 1]

for (const size of sizes) {
  const db = mockSearchFirebase(benchmarkSource)
  let documents = Array.from({ length: size }, (_, index) => projectProfessionalSearchDocument(benchmarkWorker(index === size - 1 ? -1 : index)))
  assert.equal(documents.length, size)
  assert.ok(documents.slice(0, -1).every(({ uid }) => uid < BEST_UID))
  const before = performance.now()
  const publisher = createProfessionalSearchStore(db, { cold: true })
  const active = await publishInitialSearchIndex({ store: publisher, documents, now: NOW })
  const initializeMs = round(performance.now() - before)
  const persistedBytes = [...db.values.values()].reduce((sum, item) => sum + Buffer.byteLength(JSON.stringify(item)), 0)
  documents = null
  globalThis.gc?.()
  const baselineHeap = process.memoryUsage().heapUsed
  const manifest = await publisher.manifest(active)
  const groups = await Promise.all(Object.values(manifest.directory).map(({ digest }) => publisher.descriptors(digest)))
  const countsBySegment = new Map(groups.flatMap((descriptors) => Object.values(descriptors).map(({ digest, count }) => [digest, count])))

  async function query(input, store) {
    db.reset()
    const stats = { postings: 0, scored: 0, segments: 0, hydrated: 0 }
    const cpuBefore = process.cpuUsage()
    const start = performance.now()
    const response = await searchWithProfessionalIndex({ database: db, uid: VIEWER, input, now: NOW, store, metrics: stats })
    const wallMs = performance.now() - start
    const cpu = process.cpuUsage(cpuBefore)
    return {
      wallMs, cpuMs: (cpu.user + cpu.system) / 1000,
      bytes: db.counts.bytes, reads: db.counts.reads, blocksFetched: db.counts.segments, profiles: db.counts.sourceProfiles,
      recordsInFetchedBlocks: [...db.segmentIds].reduce((sum, id) => sum + countsBySegment.get(id), 0),
      responseBytes: Buffer.byteLength(JSON.stringify(response)), scored: stats.scored, postings: stats.postings, first: response.results[0]?.uid,
      firstGroup: response.results[0]?.group, results: response.results.length,
    }
  }

  const warmStore = createProfessionalSearchStore(db)
  const measurements = []
  for (const [kind, input] of queries) {
    const cold = await query(input, createProfessionalSearchStore(db, { cold: true }))
    await query(input, warmStore)
    const warm = []
    for (let i = 0; i < 20; i++) warm.push(await query(input, warmStore))
    assert.ok([cold, ...warm].every(({ profiles }) => profiles <= 12))
    if (kind === 'specific-near') {
      for (const attempt of [cold, ...warm]) {
        assert.equal(attempt.first, BEST_UID)
        assert.equal(attempt.firstGroup, 'in_area')
      }
    }
    measurements.push({
      kind, cold: { ...cold, wallMs: round(cold.wallMs), cpuMs: round(cold.cpuMs) },
      warm: {
        latencyP50Ms: round(percentile(warm.map((item) => item.wallMs), 0.50)),
        latencyP95Ms: round(percentile(warm.map((item) => item.wallMs), 0.95)),
        cpuMeanMs: round(warm.reduce((value, item) => value + item.cpuMs, 0) / warm.length),
        bytes: warm.at(-1).bytes, reads: warm.at(-1).reads, blocksFetched: warm.at(-1).blocksFetched, profiles: warm.at(-1).profiles,
        recordsInFetchedBlocks: warm.at(-1).recordsInFetchedBlocks, scored: warm.at(-1).scored, responseBytes: warm.at(-1).responseBytes,
      },
    })
  }
  globalThis.gc?.()
  const warmedHeapDeltaBytes = Math.max(0, process.memoryUsage().heapUsed - baselineHeap)
  const changed = benchmarkWorker(-1)
  changed.profile.profTitulo = 'Especialista em instrumentos astronômicos'
  db.reset()
  const startedUpdate = performance.now()
  await refreshProfessionalSearchEntries({
    database: db, uids: [BEST_UID], now: NOW + 100, readDocument: async () => projectProfessionalSearchDocument(changed),
  })
  console.log(JSON.stringify({
    size, municipalities: new Set(benchmarkRegions.map(([id]) => id)).size, states: new Set(benchmarkRegions.map((region) => region[2])).size,
    storedBlocks: countsBySegment.size, persistedBytes, initializeMs, warmedHeapDeltaBytes,
    singleUpdate: { latencyMs: round(performance.now() - startedUpdate), reads: db.counts.reads,
      bytesRead: db.counts.bytes, writes: db.counts.writes, bytesWritten: db.counts.writtenBytes },
    measurements,
  }))
}
