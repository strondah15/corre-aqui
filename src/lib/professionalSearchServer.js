import { getCategoryById } from '@/constants/categories'
import { getPublicCategoryIdsForMode, isPublicWorkProfileReady } from './publicWorkProfile'
import { listPublicProfessionalServices } from './professionalServiceCatalog.js'
import { classifyServiceSearch } from './serviceGeography.js'
import { workServiceModes, WorkAvailabilityError } from './professionalAvailability.js'
import { isWorkIdentity, professionalCoverageArea, publicWorkAvailability, readProfessionalWorkPreferences, resolveServiceLocation } from './professionalAvailabilityServer.js'
import { normalizeProfessionalSearch, PROFESSIONAL_SEARCH_GROUPS, scoreProfessionalSearch, sortProfessionalSearchResults } from './professionalSearch.js'
import { directoryPublicRow, isSearchCategoryMatch, profileSearchFields, serviceSearchFields, supportsSearchMode } from './professionalSearchProfile.js'
import { mapDiscoveryReference } from './mapDiscovery.js'
import { knownProfessionalMapLocation, professionalMapDiscoveryRow } from './professionalMapDiscovery.js'
import { serviceMatchesWorkMode } from './workModalities.js'

const SCAN_LIMIT = 40
const DISCOVERY_SCAN_LIMIT = 16
const READ_CONCURRENCY = 6
const PAGE_SIZE = 12
const groupOrder = new Map(PROFESSIONAL_SEARCH_GROUPS.map(([group], position) => [group, position]))

export function checkedProfessionalSearchInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)
    || !Object.keys(input).every((key) => ['query', 'mode', 'categoryId', 'cursor', 'location', 'view'].includes(key))) {
    throw new WorkAvailabilityError('professional_search_invalid')
  }
  const { query = '', mode = 'profissional', categoryId = '', cursor = '', location, view = 'search' } = input
  const validCursor = typeof cursor === 'string' && (cursor.startsWith('i1.') ? /^[A-Za-z0-9_.-]{1,512}$/.test(cursor) : /^[A-Za-z0-9_-]{0,200}$/.test(cursor))
  if (typeof query !== 'string' || query.length > 80 || !['corre', 'profissional'].includes(mode)
    || typeof categoryId !== 'string' || (categoryId && !getCategoryById(categoryId))
    || !validCursor || !['search', 'discover', 'map'].includes(view)
    || (view === 'map' && !location)
    || (view === 'discover' && (query.trim() || categoryId || cursor || location))) {
    throw new WorkAvailabilityError('professional_search_invalid')
  }
  return { terms: normalizeProfessionalSearch(query), mode, categoryId: categoryId ? getCategoryById(categoryId).id : '', cursor, location, view }
}

async function searchProfile(database, candidate, input, point, now) {
  const { id, profile } = candidate
  const { mode, terms, categoryId } = input
  const publicProfile = isPublicWorkProfileReady(profile)
  if (!publicProfile.ready || publicProfile.uid !== id || !supportsSearchMode(publicProfile, mode)) return null
  const readiness = { ...publicProfile, categories: getPublicCategoryIdsForMode(profile, mode) }
  const mapping = input.view === 'map'
  const mapRecord = mapping ? await readProfessionalWorkPreferences(database, id) : null
  if (mapping && !knownProfessionalMapLocation(mapRecord?.area, readiness.region.city, profile.uf || profile.estado, point)) return null
  const fields = profileSearchFields(profile, readiness, mode)
  const profileScore = isSearchCategoryMatch(readiness.categories, categoryId) ? scoreProfessionalSearch(terms, fields) : null
  // Search the active catalog even when the profile itself does not match a category or a keyword.
  const catalog = terms.length || categoryId || mapping
    ? await listPublicProfessionalServices({ database, professionalId: id, knownPublicProfile: profile, now })
    : null
  const services = (catalog?.services || [])
    .filter((service) => serviceMatchesWorkMode(service, mode) && isSearchCategoryMatch([service.categoriaId], categoryId))
    .map((service) => ({
      service,
      score: scoreProfessionalSearch(terms, [...fields, ...serviceSearchFields(service)]),
    })).filter(({ score }) => score !== null)
  if (profileScore === null && !services.length) return null

  const [record, presenceSnapshot, immediateSnapshot] = await Promise.all([
    mapping ? mapRecord : readProfessionalWorkPreferences(database, id),
    database.ref('publicAvailability/' + id).get(),
    database.ref('users/' + id + '/settings/work/acceptNewServices').get(),
  ])
  const availability = publicWorkAvailability(record, {
    agendaOpen: profile.agendaAberta ?? profile.profissional?.agendaAberta,
    acceptsImmediate: immediateSnapshot.val(),
  })
  const area = professionalCoverageArea(record)
  const best = services.map((match) => {
    const modes = workServiceModes(area, match.service)
    return { ...match, modes, geography: classifyServiceSearch(area, point, modes) }
  }).filter(({ modes, geography }) => !mapping || !area || (modes.some((mode) => mode !== 'remote') && geography.coverage !== 'outside'))
    .sort((a, b) => groupOrder.get(a.geography.group) - groupOrder.get(b.geography.group)
    || b.score - a.score || a.service.id.localeCompare(b.service.id))[0]
  if (mapping && area && services.length && !best) return null
  const modes = best?.modes ?? (catalog && !mapping ? [] : workServiceModes(area))
  const matchedService = best && (mapping || profileScore === null || best.score > profileScore) ? best.service : null
  const row = {
    ...(best?.geography ?? classifyServiceSearch(area, point, modes)),
    ...directoryPublicRow(profile, readiness, mode, presenceSnapshot.val(), now),
    ...(matchedService ? { matchedService: { id: matchedService.id, title: matchedService.nome } } : {}),
    workAvailability: availability,
    hasOwnLocation: modes.includes('own_location'),
    score: best?.score ?? profileScore ?? 0,
  }
  return input.view === 'map' ? professionalMapDiscoveryRow(row, profile, point, modes) : row
}

export async function searchProfessionalDirectory({ database, uid, input, now = Date.now() }) {
  const query = checkedProfessionalSearchInput(input)
  const point = query.location ? await resolveServiceLocation(database, uid, query.location) : null
  if (query.location && !point) throw new WorkAvailabilityError('work_address_required')
  const scanLimit = query.view === 'discover' ? DISCOVERY_SCAN_LIMIT : SCAN_LIMIT
  let ordered = database.ref('publicProfiles').orderByKey()
  if (query.cursor) ordered = ordered.startAfter(query.cursor)
  const snapshot = await ordered.limitToFirst(scanLimit + 1).get()
  const candidates = []
  snapshot.forEach((child) => { candidates.push({ id: child.key, profile: child.val() }) })
  const results = []
  let consumed = 0
  while (consumed < Math.min(candidates.length, scanLimit) && results.length < PAGE_SIZE) {
    const length = Math.min(READ_CONCURRENCY, PAGE_SIZE - results.length, scanLimit - consumed)
    const batch = candidates.slice(consumed, consumed + length)
    const matches = await Promise.all(batch.map((entry) => isWorkIdentity(entry.id) && entry.id !== uid
      ? searchProfile(database, entry, query, point, now) : null))
    results.push(...matches.filter(Boolean))
    consumed += batch.length
  }
  return {
    results: results.sort(sortProfessionalSearchResults),
    cursor: query.view !== 'discover' && consumed < candidates.length ? candidates[consumed - 1].id : null,
    ...(query.view === 'map' ? { reference: mapDiscoveryReference(point) } : {}),
  }
}
