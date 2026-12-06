import { PROFESSIONAL_SEARCH_GROUPS, professionalSearchCandidateKeys, professionalSearchWords, professionalSearchWordScore, scoreProfessionalSearch } from './professionalSearch.js'
import { serviceCoordinates, straightLineKm, workServiceModes } from './professionalAvailability.js'
import { classifyServiceSearch } from './serviceGeography.js'

const EARTH_KM = 6371.0088
const DEGREES = 180 / Math.PI
const MAX_BLOOM_BYTES = 8_192
const MAX_EXACT_WORDS = 2_048
const SEARCH_ROLES = ['corre', 'profissional']
const groupOrder = new Map(PROFESSIONAL_SEARCH_GROUPS.map(([group], rank) => [group, rank]))

export function pickDiscoverySamples(partitions, limit) {
  return Object.fromEntries(SEARCH_ROLES.map((mode) => {
    const lists = Object.keys(partitions).sort().map((key) => partitions[key].discovery?.[mode] || [])
    const rows = new Map()
    for (let offset = 0; offset < limit; offset++) {
      for (const list of lists) {
        const row = list[offset]
        if (row && rows.size < limit) rows.set(row[0], row)
      }
      if (rows.size >= limit || lists.every((list) => list.length <= offset + 1)) break
    }
    return [mode, [...rows.values()]]
  }))
}

function hash(text) {
  let value = 2166136261
  for (let i = 0; i < text.length; i++) value = Math.imul(value ^ text.charCodeAt(i), 16777619)
  return value >>> 0
}

function cell(latitude, longitude) {
  const row = Math.min(179, Math.max(0, Math.floor(latitude + 90)))
  const column = ((Math.floor(longitude + 180) % 360) + 360) % 360
  return row * 360 + column
}

export function searchPointCell(point) {
  return cell(point.lat, point.lng)
}

export function searchAreaCells(area) {
  if (!area?.modes.includes('client_address')) return []
  if (area.radiusKm === 0) return ['anywhere']
  const center = serviceCoordinates(area.center)
  if (!center || !area.radiusKm) return []
  const angular = (area.radiusKm + 0.000001) / EARTH_KM
  const latitudeDelta = angular * DEGREES
  const low = Math.max(-90, Math.floor(center.lat - latitudeDelta))
  const high = Math.min(89, Math.floor(center.lat + latitudeDelta))
  const longitudeDelta = Math.abs(center.lat) + latitudeDelta >= 90 ? 180
    : Math.asin(Math.min(1, Math.sin(angular) / Math.cos(center.lat / DEGREES))) * DEGREES
  const west = Math.floor(center.lng - longitudeDelta)
  const east = Math.floor(center.lng + longitudeDelta)
  const cells = new Set()
  for (let row = low; row <= high; row++) for (let column = west; column <= east; column++) cells.add(cell(row, column))
  return [...cells]
}

export function searchDocumentSegment(document) {
  const center = serviceCoordinates(document.area?.center)
  return (center ? 'geo_' + searchPointCell(center) : 'no_base') + '_' + (hash(document.uid) % 4)
}

export function searchUidPartition(uid) {
  return String(hash(uid) % 64)
}

function searchWords(document) {
  const entries = [...Object.values(document.roles), ...document.services]
  const weights = new Map()
  for (const { fields } of entries) for (const [value, weight] of fields) for (const word of professionalSearchWords(value)) {
    if ((weights.get(word) || 0) < weight) weights.set(word, weight)
  }
  return weights
}

export function searchDescriptorPartition(segment) {
  if (segment.startsWith('no_base')) return 'no_base'
  const [, index] = segment.split('_')
  return 'region_' + Math.floor(Number(index) / 360 / 5) + '_' + Math.floor((Number(index) % 360) / 5)
}

function bloomPositions(key, bytes) {
  const first = hash(key)
  const second = Math.imul(first ^ (first >>> 16), 0x85ebca6b) >>> 0
  const step = second | 1
  return [0, 1, 2, 3].map((item) => ((first + item * step) >>> 0) % (8 * bytes))
}

export function describeSearchSegment(documents) {
  const cells = new Set()
  const roles = new Set()
  const categories = new Set()
  const vocabulary = new Map()
  const discovery = { corre: [], profissional: [] }
  let remote = false
  for (const document of documents) {
    for (const cellId of searchAreaCells(document.area)) cells.add(cellId)
    if (document.area?.modes.includes('remote')) remote = true
    for (const role of SEARCH_ROLES) {
      if (!document.roles[role]) continue
      roles.add(role)
      if (discovery[role].length < 4) discovery[role].push([document.uid, document.area?.modes.includes('remote') ? 'remote' : 'unconfirmed'])
      for (const category of document.roles[role].categories) categories.add(category)
    }
    for (const service of document.services) if (service.categoryId) categories.add(service.categoryId)
    for (const [word, weight] of searchWords(document)) {
      const previous = vocabulary.get(word)
      if (!previous) vocabulary.set(word, [weight, document.uid])
      else previous[0] = Math.max(previous[0], weight)
    }
  }
  // A saturated filter is omitted. That can cause extra reads and cannot remove a match.
  let textSummary = {}
  if (vocabulary.size <= MAX_EXACT_WORDS) {
    textSummary = { vocabulary: [...vocabulary].sort(([a], [b]) => a < b ? -1 : a === b ? 0 : 1).map(([word, [weight, firstUid]]) => [word, weight, firstUid]) }
  } else {
    const keys = new Set()
    for (const word of vocabulary.keys()) {
      for (const key of professionalSearchCandidateKeys(word)) keys.add(key)
      if (keys.size > MAX_BLOOM_BYTES) break
    }
    if (keys.size <= MAX_BLOOM_BYTES) {
      const length = 2 ** Math.ceil(Math.log2(Math.max(64, keys.size)))
      const bits = Buffer.alloc(length)
      for (const key of keys) for (const bit of bloomPositions(key, length)) bits[bit >> 3] |= 1 << (bit & 7)
      textSummary = { bloom: bits.toString('base64') }
    }
  }
  return {
    count: documents.length, firstUid: documents[0].uid, cells: [...cells], roles: [...roles], categories: [...categories], remote, discovery,
    ...textSummary,
  }
}

export function describeSearchPartition(descriptors) {
  const segments = Object.values(descriptors)
  return {
    firstUid: segments.map(({ firstUid }) => firstUid).sort()[0],
    roles: [...new Set(segments.flatMap(({ roles }) => roles))],
    categories: [...new Set(segments.flatMap(({ categories }) => categories))],
    cells: [...new Set(segments.flatMap(({ cells }) => cells))],
    remote: segments.some((segment) => segment.remote),
    discovery: pickDiscoverySamples(descriptors, 4),
  }
}

export function segmentSearchBound(descriptor, context, group) {
  if (!descriptor.roles.includes(context.mode) || (context.categoryId && !descriptor.categories.includes(context.categoryId))) return null
  if (group === 'in_area' && (!context.point || (!descriptor.cells.includes(context.pointCell) && !descriptor.cells.includes('anywhere')))) return null
  if (group === 'remote' && !descriptor.remote) return null
  const meters = group === 'in_area' ? 0 : Number.MAX_SAFE_INTEGER
  if (descriptor.vocabulary) {
    if (!context.terms.length) return { score: 0, meters, uid: descriptor.firstUid }
    const top = context.terms.map(() => 0)
    const earliest = context.terms.map(() => '')
    for (const [word, weight, uid] of descriptor.vocabulary) {
      if (!context.wordScores.has(word)) context.wordScores.set(word, context.terms.map((term) => professionalSearchWordScore(term, word)))
      const scores = context.wordScores.get(word)
      for (let i = 0; i < scores.length; i++) {
        if (!scores[i]) continue
        top[i] = Math.max(top[i], 10 * scores[i] + weight)
        if (!earliest[i] || uid < earliest[i]) earliest[i] = uid
      }
    }
    if (top.some((value) => !value)) return null
    return { score: top.reduce((total, score) => total + score, 0), meters, uid: earliest.reduce((a, b) => a > b ? a : b, descriptor.firstUid) }
  }
  if (descriptor.bloom && context.termKeys.length) {
    const bits = Buffer.from(descriptor.bloom, 'base64')
    if (!context.termKeys.every((keys) => keys.some((key) => bloomPositions(key, bits.length).every((bit) => bits[bit >> 3] & (1 << (bit & 7)))))) return null
  }
  return { score: context.terms.length ? Infinity : 0, meters, uid: descriptor.firstUid }
}

function addToIndex(index, key, item) {
  if (index.has(key)) index.get(key).push(item)
  else index.set(key, [item])
}

export function compileSearchSegment(documents) {
  const terms = new Map()
  const postings = new Map()
  const geography = new Map()
  const roles = new Map()
  const categories = new Map()
  for (const [index, document] of documents.entries()) {
    for (const word of searchWords(document).keys()) {
      if (!postings.has(word)) for (const key of professionalSearchCandidateKeys(word)) addToIndex(terms, key, word)
      addToIndex(postings, word, index)
    }
    for (const cellId of searchAreaCells(document.area)) addToIndex(geography, cellId, index)
    for (const role of Object.keys(document.roles)) addToIndex(roles, role, index)
    const ids = new Set([...Object.values(document.roles).flatMap(({ categories }) => categories), ...document.services.map(({ categoryId }) => categoryId)])
    for (const category of ids) if (category) addToIndex(categories, category, index)
  }
  return { documents, terms, postings, geography, roles, categories }
}

export function indexedSearchContext(input, point) {
  return { ...input, point, pointCell: point ? searchPointCell(point) : null,
    termKeys: input.terms.map((term) => professionalSearchCandidateKeys(term, true)), wordScores: new Map() }
}

function union(index, keys, metrics) {
  const result = new Set()
  for (const key of keys) {
    const bucket = index.get(key) || []
    metrics.postings += bucket.length
    for (const item of bucket) result.add(item)
  }
  return result
}

function rankDocument(document, context, score, modes, serviceId = '', showMatch = false) {
  const geo = classifyServiceSearch(document.area, context.point, modes)
  const meters = geo.group === 'in_area' && document.area.center
    ? Math.round(1_000 * straightLineKm(document.area.center, context.point)) : Number.MAX_SAFE_INTEGER
  return { uid: document.uid, score, ...geo, meters, serviceId, showMatch, hasOwnLocation: modes.includes('own_location'),
    useProfileArea: !context.terms.length && !context.categoryId }
}

export function evaluateSearchDocument(document, context) {
  const role = document.roles[context.mode]
  if (!role) return null
  const inCategory = !context.categoryId || role.categories.includes(context.categoryId)
  const profileScore = inCategory ? scoreProfessionalSearch(context.terms, role.fields) : null
  if (!context.terms.length && !context.categoryId) return rankDocument(document, context, 0, workServiceModes(document.area))
  let best = null
  for (const service of document.services) {
    if (service.workMode && service.workMode !== 'geral' && service.workMode !== context.mode) continue
    if (context.categoryId && service.categoryId !== context.categoryId) continue
    const score = scoreProfessionalSearch(context.terms, [...role.fields, ...service.fields])
    if (score === null) continue
    const hit = rankDocument(document, context, score, workServiceModes(document.area, service), service.id, profileScore === null || score > profileScore)
    if (!best || (groupOrder.get(hit.group) - groupOrder.get(best.group) || compareIndexedHits(hit, best)) < 0) best = hit
  }
  return best || (profileScore === null ? null : rankDocument(document, context, profileScore, []))
}

export function rankSegmentCandidates(segment, context, group, metrics) {
  const sets = []
  if (context.categoryId) sets.push(new Set(segment.categories.get(context.categoryId) || []))
  if (group === 'in_area') sets.push(union(segment.geography, [context.pointCell, 'anywhere'], metrics))
  for (const [index, keys] of context.termKeys.entries()) {
    const words = [...union(segment.terms, keys, metrics)].filter((word) => professionalSearchWordScore(context.terms[index], word))
    const ordinals = union(segment.postings, words, metrics)
    if (!ordinals.size) return []
    sets.push(ordinals)
  }
  sets.sort((a, b) => a.size - b.size)
  const hits = []
  for (const index of sets[0] || segment.roles.get(context.mode) || []) {
    const document = segment.documents[index]
    if (!document.roles[context.mode] || document.uid === context.uid || !sets.every((set) => set.has(index))) continue
    metrics.scored++
    const hit = evaluateSearchDocument(document, context)
    if (hit && (!group || hit.group === group)) hits.push(hit)
  }
  return hits
}

export function compareIndexedHits(a, b) {
  return b.score - a.score || a.meters - b.meters || (a.uid < b.uid ? -1 : a.uid === b.uid ? 0 : 1)
}
