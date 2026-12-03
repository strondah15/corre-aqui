import { createHmac, timingSafeEqual } from 'node:crypto'
import { WorkAvailabilityError } from './professionalAvailability.js'
import { resolveServiceLocation } from './professionalAvailabilityServer.js'
import { PROFESSIONAL_SEARCH_GROUPS } from './professionalSearch.js'
import { checkedProfessionalSearchInput, searchProfessionalDirectory } from './professionalSearchServer.js'
import { hydrateProfessionalSearchHit } from './professionalSearchProfile.js'
import { compareIndexedHits, indexedSearchContext, rankSegmentCandidates, segmentSearchBound } from './professionalSearchIndexEngine.js'
import { createProfessionalSearchStore, isSearchGeneration } from './professionalSearchIndexStore.js'
import { mapDiscoveryReference } from './mapDiscovery.js'

const groups = PROFESSIONAL_SEARCH_GROUPS.map(([group]) => group)
const PAGE_SIZE = 12
const CONCURRENCY = 6
const MAX_HYDRATION = 60
const CURSOR_TTL_MS = 10 * 60_000
const CURSOR_PREFIX = 'i1.'
const expired = () => new WorkAvailabilityError('professional_search_cursor_expired', 409)

function sign(key, value) {
  return createHmac('sha256', Buffer.from(key, 'hex')).update(value).digest('base64url')
}

function scopeOf(key, uid, input, point) {
  const context = [uid, input.mode, input.categoryId, input.terms, point?.lat, point?.lng]
  if (input.view === 'map') context.push('map')
  return sign(key, JSON.stringify(context))
}

function unpackCursor(cursor, now) {
  const [prefix, body, signature, extra] = cursor.split('.')
  if (prefix !== 'i1' || !body || !/^[A-Za-z0-9_-]{43}$/.test(signature || '') || extra !== undefined) throw expired()
  let state
  try { state = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) } catch { throw expired() }
  if (!Array.isArray(state) || state.length !== 6) throw expired()
  const [generation, scope, phase, offset, rank, until] = state
  if (!isSearchGeneration(generation) || typeof scope !== 'string' || !Number.isInteger(phase) || phase < 0 || phase >= groups.length
    || !Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(rank) || rank < 0
    || !Number.isSafeInteger(until) || until < now) throw expired()
  return { generation, scope, phase, offset, rank, until, body, signature }
}

function packCursor(key, generation, scope, phase, offset, rank, until) {
  const body = Buffer.from(JSON.stringify([generation, scope, phase, offset, rank, until])).toString('base64url')
  return CURSOR_PREFIX + body + '.' + sign(key, body)
}

async function descriptorsFor(store, partitions, context, group) {
  const available = []
  const eligible = partitions.filter((partition) => segmentSearchBound(partition, context, group))
  for (let i = 0; i < eligible.length; i += CONCURRENCY) {
    const blocks = await Promise.all(eligible.slice(i, i + CONCURRENCY).map(({ digest }) => store.descriptors(digest)))
    for (const block of blocks) for (const descriptor of Object.values(block)) {
      const bound = segmentSearchBound(descriptor, context, group)
      if (bound) available.push({ digest: descriptor.digest, bound })
    }
  }
  return available.sort((a, b) => compareIndexedHits(a.bound, b.bound))
}

async function discoveryPage(samples, uid, query, hydrate, metrics) {
  const rows = (samples || []).filter(([id]) => id !== uid)
  const results = []
  for (let i = 0; i < rows.length && results.length < PAGE_SIZE;) {
    const batch = rows.slice(i, i + Math.min(CONCURRENCY, PAGE_SIZE - results.length))
    const verified = await Promise.all(batch.map(([id, group]) => hydrate({
      uid: id, group, coverage: 'unknown', remote: group === 'remote', score: 0, useProfileArea: true, hasOwnLocation: true,
    }, query, null)))
    i += batch.length
    metrics.hydrated += batch.length
    for (const row of verified) if (row) results.push({ ...row, rank: results.length })
  }
  return { results, cursor: null }
}

export async function searchWithProfessionalIndex({
  database, uid, input, now = Date.now(),
  store = createProfessionalSearchStore(database),
  hydrate = (hit, query, point) => hydrateProfessionalSearchHit({ database, hit, query, point, now }),
  metrics = { postings: 0, scored: 0, segments: 0, hydrated: 0 },
}) {
  const query = checkedProfessionalSearchInput(input)
  const following = query.cursor.startsWith(CURSOR_PREFIX)
  const cursor = following ? unpackCursor(query.cursor, now) : null
  const active = await store.active()
  const generation = cursor?.generation ?? active
  // A deployment can serve the approved directory while the initial generation is being built.
  if (!active && !following) return searchProfessionalDirectory({ database, uid, input, now })
  if (!active || (query.cursor && !cursor)) throw expired()
  const manifest = await store.manifest(generation)
  if (!manifest) {
    if (cursor) throw expired()
    throw new WorkAvailabilityError('professional_search_unavailable', 503)
  }
  if (query.view === 'discover') return discoveryPage(manifest.discovery?.[query.mode], uid, query, hydrate, metrics)
  const point = query.location ? await resolveServiceLocation(database, uid, query.location) : null
  if (query.location && !point) throw new WorkAvailabilityError('work_address_required')
  const scope = scopeOf(manifest.cursorKey, uid, query, point)
  if (cursor && (cursor.scope !== scope || !timingSafeEqual(Buffer.from(cursor.signature), Buffer.from(sign(manifest.cursorKey, cursor.body))))) throw expired()

  const context = indexedSearchContext({ ...query, uid }, point)
  const partitions = Object.values(manifest.directory)
  const results = []
  const evaluated = new Map()
  let hydrated = 0
  let phase = cursor?.phase ?? 0
  let offset = cursor?.offset ?? 0
  let rank = cursor?.rank ?? 0
  while (phase < groups.length && results.length < PAGE_SIZE && hydrated < MAX_HYDRATION) {
    const group = groups[phase]
    const available = await descriptorsFor(store, partitions, context, group)
    const hits = []
    let visited = 0
    while (results.length < PAGE_SIZE && hydrated < MAX_HYDRATION) {
      const needed = offset + PAGE_SIZE - results.length
      while (visited < available.length) {
        // A block can be skipped only when even its most favorable possible hit ranks below this page.
        if (hits.length >= needed && compareIndexedHits(hits[needed - 1], available[visited].bound) < 0) break
        const batches = await Promise.all(available.slice(visited, visited + CONCURRENCY).map(async ({ digest }) => {
          if (evaluated.has(digest)) return evaluated.get(digest).filter((hit) => hit.group === group)
          const segment = await store.compiled(digest)
          metrics.segments++
          if (group === 'in_area') return rankSegmentCandidates(segment, context, group, metrics)
          const matches = rankSegmentCandidates(segment, context, null, metrics)
          evaluated.set(digest, matches)
          return matches.filter((hit) => hit.group === group)
        }))
        for (const batch of batches) hits.push(...batch)
        visited += batches.length
        hits.sort(compareIndexedHits)
      }
      if (offset >= hits.length) break
      const batch = hits.slice(offset, offset + Math.min(CONCURRENCY, PAGE_SIZE - results.length, MAX_HYDRATION - hydrated))
      const rows = await Promise.all(batch.map((hit) => hydrate(hit, query, point)))
      metrics.hydrated += batch.length
      hydrated += batch.length
      offset += batch.length
      for (const row of rows) if (row) results.push({ ...row, rank: rank++ })
    }
    if (offset >= hits.length && visited === available.length) { phase++; offset = 0 }
  }
  const more = groups.slice(phase).some((group) => partitions.some((partition) => segmentSearchBound(partition, context, group)))
  return {
    results,
    cursor: more ? packCursor(manifest.cursorKey, generation, scope, phase, offset, rank, cursor?.until ?? now + CURSOR_TTL_MS) : null,
    ...(query.view === 'map' ? { reference: mapDiscoveryReference(point) } : {}),
  }
}
