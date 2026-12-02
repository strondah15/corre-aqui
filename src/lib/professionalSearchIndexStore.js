import { createHash } from 'node:crypto'
import { gzipSync, gunzipSync } from 'node:zlib'
import { compileSearchSegment } from './professionalSearchIndexEngine.js'

export const PROFESSIONAL_SEARCH_INDEX_ROOT = 'professionalSearchIndexV1'
export const SEARCH_INDEX_VERSION = 1
export const SEARCH_INDEX_PAUSED = 'paused'
export const SEARCH_INDEX_REBUILDING = 'rebuilding'
const MAX_BLOCK_BYTES = 7_000_000
const MAX_RAW_BYTES = 32_000_000
const COMPILED_CACHE_BUDGET = 256 * 1024 * 1024
const HASH = /^[a-f0-9]{64}$/
const caches = new WeakMap()

export function searchIndexDigest(value) {
  return createHash('sha256').update(value).digest('hex')
}

export function encodeSearchIndexBlock(value) {
  const json = Buffer.from(JSON.stringify(value))
  if (json.length > MAX_RAW_BYTES) throw new Error('professional_search_block_too_large')
  const packed = gzipSync(json).toString('base64')
  if (packed.length > MAX_BLOCK_BYTES) throw new Error('professional_search_block_too_large')
  return { digest: searchIndexDigest(packed), packed }
}

function decodeSearchIndexBlock(raw, digest) {
  if (typeof raw !== 'string' || raw.length > MAX_BLOCK_BYTES || searchIndexDigest(raw) !== digest) throw new Error('professional_search_index_invalid')
  return JSON.parse(gunzipSync(Buffer.from(raw, 'base64'), { maxOutputLength: MAX_RAW_BYTES }).toString('utf8'))
}

function newCache() { return { entries: new Map(), bytes: 0 } }

function memoized(cache, key, limit, read, byteBudget = Infinity) {
  const { entries } = cache
  const trim = () => {
    while (entries.size > limit || cache.bytes > byteBudget) {
      const oldest = entries.keys().next().value
      cache.bytes -= entries.get(oldest).bytes
      entries.delete(oldest)
    }
  }
  let entry = entries.get(key)
  entries.delete(key)
  if (!entry) {
    entry = { bytes: 0 }
    entry.promise = read().then((value) => {
      if (entries.get(key) === entry) {
        entry.bytes = value?.estimatedBytes || 0
        cache.bytes += entry.bytes
        trim()
      }
      return value
    }).catch((error) => { if (entries.get(key) === entry) entries.delete(key); throw error })
  }
  entries.set(key, entry)
  trim()
  return entry.promise
}

export function isSearchGeneration(value) {
  return typeof value === 'string' && HASH.test(value)
}

export function createProfessionalSearchStore(database, { cold = false } = {}) {
  const initial = { manifests: newCache(), segments: newCache(), descriptors: newCache() }
  if (!cold && !caches.has(database)) caches.set(database, initial)
  const cachesForDb = cold ? initial : caches.get(database)
  const target = (path) => database.ref(PROFESSIONAL_SEARCH_INDEX_ROOT + '/' + path)
  const get = async (path) => (await target(path).get()).val()
  async function pointer() {
    const value = await get('active')
    if (value !== null && value !== SEARCH_INDEX_PAUSED && value !== SEARCH_INDEX_REBUILDING && !isSearchGeneration(value)) {
      throw new Error('professional_search_index_invalid')
    }
    return value
  }
  async function readBlock(kind, digest) {
    if (!isSearchGeneration(digest)) throw new Error('professional_search_index_invalid')
    const raw = await get(kind + '/' + digest)
    return raw === null ? null : decodeSearchIndexBlock(raw, digest)
  }
  return {
    pointer,
    async active() {
      const value = await pointer()
      return isSearchGeneration(value) ? value : null
    },
    manifest(digest) {
      return memoized(cachesForDb.manifests, digest, 6, async () => {
        const manifest = await readBlock('generations', digest)
        if (manifest && (manifest.version !== SEARCH_INDEX_VERSION || !manifest.directory || !manifest.locators
          || !/^[a-f0-9]{64}$/.test(manifest.cursorKey))) throw new Error('professional_search_index_invalid')
        return manifest
      })
    },
    descriptors(digest) {
      return memoized(cachesForDb.descriptors, digest, 256, async () => {
        const value = await readBlock('descriptors', digest)
        if (!value || Array.isArray(value) || typeof value !== 'object') throw new Error('professional_search_index_invalid')
        return value
      })
    },
    async documents(digest) {
      const rows = await readBlock('segments', digest)
      if (!Array.isArray(rows)) throw new Error('professional_search_index_invalid')
      return rows
    },
    async locator(digest) {
      if (!digest) return new Map()
      const rows = await readBlock('locators', digest)
      if (!Array.isArray(rows)) throw new Error('professional_search_index_invalid')
      return new Map(rows)
    },
    compiled(digest) {
      return memoized(cachesForDb.segments, digest, 1_024, async () => {
        const rows = await readBlock('segments', digest)
        if (!Array.isArray(rows)) throw new Error('professional_search_index_invalid')
        const compiled = compileSearchSegment(rows)
        let estimatedBytes = 3 * Buffer.byteLength(JSON.stringify(rows))
        for (const index of [compiled.terms, compiled.postings]) {
          for (const [key, values] of index) estimatedBytes += 100 + String(key).length * 2 + values.length * 8
        }
        return { ...compiled, estimatedBytes }
      }, COMPILED_CACHE_BUDGET)
    },
    async write(kind, block) {
      await target(kind + '/' + block.digest).set(block.packed)
    },
    async activate(previous, generation) {
      const result = await target('active').transaction((current) => {
        if (current === null && previous !== null) return current
        return current === previous ? generation : undefined
      })
      return result.committed && result.snapshot.val() === generation
    },
    async pause(expected) {
      if (!isSearchGeneration(expected) && expected !== SEARCH_INDEX_REBUILDING) throw new Error('professional_search_index_invalid')
      return this.activate(expected, SEARCH_INDEX_PAUSED)
    },
  }
}
