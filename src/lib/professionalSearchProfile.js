import { categoryMatches, getCategoryById } from '@/constants/categories'
import { getProfessionDisplayName, getProfessionSearchText } from '@/constants/professions'
import { getPublicCategoryIdsForMode, isPublicWorkProfileReady, safePublicImageUrl } from './publicWorkProfile'
import { buildProfessionalReputation } from './professionalReputation'
import { PUBLIC_AVAILABILITY_TTL_MS } from './publicAvailability.js'
import { listPublicProfessionalServices, readActiveProfessionalService } from './professionalServiceCatalog.js'
import { readProfessionalWorkPreferences, professionalCoverageArea, publicWorkAvailability } from './professionalAvailabilityServer.js'
import { workServiceModes } from './professionalAvailability.js'
import { classifyServiceSearch } from './serviceGeography.js'
import { scoreProfessionalSearch } from './professionalSearch.js'
import { professionalMapDiscoveryRow } from './professionalMapDiscovery.js'
import { classifyOrderWork, serviceMatchesWorkMode } from './workModalities.js'

function categoriesText(ids) {
  return ids.map((id) => getCategoryById(id)).filter(Boolean).flatMap(({ label, aliases = [] }) => [label, ...aliases])
}

export function profileSearchFields(profile, readiness, mode) {
  const work = mode === 'corre' ? profile.corre : profile.profissional
  return [
    [readiness.name, 9], [getProfessionSearchText(profile, mode), 7], [work?.titulo, 7],
    [mode === 'corre' ? profile.correTitulo : profile.profTitulo, 7],
    ...categoriesText(readiness.categories).map((value) => [value, 5]),
    [work?.descricao || work?.bio || (mode === 'corre' ? profile.correResumo : profile.profResumo), 2],
    [profile.bio, 1], [readiness.region.city, 2], [readiness.region.neighborhood, 2],
  ].filter(([value]) => typeof value === 'string' && value.trim())
    .map(([value, weight]) => [value.trim().slice(0, 900), weight])
}

export function serviceSearchFields(service) {
  return [[service.nome, 8], [service.descricao, 2], [service.categoriaNome, 5],
    ...categoriesText([service.categoriaId]).map((value) => [value, 5])]
    .filter(([value]) => typeof value === 'string' && value.trim())
    .map(([value, weight]) => [value.trim().slice(0, 900), weight])
}

export function isSearchCategoryMatch(ids, categoryId) {
  return !categoryId || ids.some((id) => categoryMatches(id, categoryId))
}

export function directoryPublicRow(profile, readiness, mode, presence, now) {
  const seen = Number(presence?.lastSeen)
  const online = profile.showOnlineStatus !== false && presence?.online === true && seen <= now && now - seen < PUBLIC_AVAILABILITY_TTL_MS
  return {
    uid: readiness.uid, id: readiness.uid, nome: readiness.name.slice(0, 120),
    fotoURL: safePublicImageUrl(profile.fotoURL || profile.photoURL || profile.avatar),
    cidade: readiness.region.city.slice(0, 120), bairro: readiness.region.neighborhood.slice(0, 120),
    avatarEmoji: typeof profile.avatarEmoji === 'string' ? profile.avatarEmoji.slice(0, 16) : '',
    isCorre: ['corre', 'both'].includes(readiness.type),
    isProfissional: ['professional', 'both'].includes(readiness.type),
    specialty: getProfessionDisplayName(profile, { mode, fallback: getCategoryById(readiness.categories[0])?.label }),
    completedServices: buildProfessionalReputation(profile).completedServices,
    online, onlineUntil: online ? seen + PUBLIC_AVAILABILITY_TTL_MS : 0,
  }
}

export function supportsSearchMode(readiness, mode) {
  return readiness.type === 'both' || readiness.type === (mode === 'corre' ? 'corre' : 'professional')
}

// Only the search inputs are persisted in the derived index. Fresh public data is read for the page.
export function projectProfessionalSearchDocument({ uid, profile, services, area }) {
  const readiness = isPublicWorkProfileReady(profile)
  if (!readiness.ready || readiness.uid !== uid) return null
  const roles = {}
  for (const mode of ['corre', 'profissional']) {
    if (!supportsSearchMode(readiness, mode)) continue
    const categories = getPublicCategoryIdsForMode(profile, mode)
    roles[mode] = { fields: profileSearchFields(profile, { ...readiness, categories }, mode), categories }
  }
  return {
    uid,
    roles,
    services: services.filter((service) => service.ativo).map((service) => ({
      id: service.id, categoryId: getCategoryById(service.categoriaId)?.id || service.categoriaId,
      workMode: classifyOrderWork(service).mode,
      sourceSchemaVersion: service.sourceSchemaVersion, atendeDomicilio: service.atendeDomicilio,
      fields: serviceSearchFields(service),
    })).sort((a, b) => a.id.localeCompare(b.id)),
    area: area ? { modes: area.modes, radiusKm: area.radiusKm ?? null, center: area.center || null } : null,
  }
}

export async function readProfessionalSearchDocument(database, uid, now, knownProfile) {
  const profile = knownProfile ?? (await database.ref('publicProfiles/' + uid).get()).val()
  const readiness = isPublicWorkProfileReady(profile)
  if (!readiness.ready || readiness.uid !== uid) return null
  const [catalog, record] = await Promise.all([
    listPublicProfessionalServices({ database, professionalId: uid, knownPublicProfile: profile, now }),
    readProfessionalWorkPreferences(database, uid),
  ])
  return projectProfessionalSearchDocument({ uid, profile, services: catalog.services, area: professionalCoverageArea(record) })
}

export async function hydrateProfessionalSearchHit({ database, hit, query, point, now }) {
  const { mode, terms, categoryId } = query
  const { uid, serviceId, showMatch, coverage, group, remote, hasOwnLocation, score } = hit
  const profile = (await database.ref('publicProfiles/' + uid).get()).val()
  const readiness = isPublicWorkProfileReady(profile)
  if (!readiness.ready || readiness.uid !== uid || !supportsSearchMode(readiness, mode)) return null
  const roleCategories = getPublicCategoryIdsForMode(profile, mode)
  const [record, presence, immediate, service] = await Promise.all([
    readProfessionalWorkPreferences(database, uid),
    database.ref('publicAvailability/' + uid).get(),
    database.ref('users/' + uid + '/settings/work/acceptNewServices').get(),
    serviceId ? readActiveProfessionalService({ database, professionalId: uid, serviceId, knownPublicProfile: profile, now }) : null,
  ])
  if (serviceId && (!service || !serviceMatchesWorkMode(service, mode))) return null
  const categories = service ? [service.categoriaId] : roleCategories
  const fields = profileSearchFields(profile, { ...readiness, categories: roleCategories }, mode)
  if (!isSearchCategoryMatch(categories, categoryId)
    || scoreProfessionalSearch(terms, service ? [...fields, ...serviceSearchFields(service)] : fields) === null) return null
  const currentArea = professionalCoverageArea(record)
  const currentModes = service || hit.useProfileArea ? workServiceModes(currentArea, service) : []
  const currentCoverage = classifyServiceSearch(currentArea, point, currentModes)
  if (currentCoverage.group !== group || currentCoverage.coverage !== coverage || currentCoverage.remote !== remote) return null
  const row = {
    ...directoryPublicRow(profile, { ...readiness, categories: roleCategories }, mode, presence.val(), now),
    coverage, group, remote, hasOwnLocation: hasOwnLocation && currentModes.includes('own_location'), score,
    ...(service && showMatch ? { matchedService: { id: service.id, title: service.nome } } : {}),
    workAvailability: publicWorkAvailability(record, { agendaOpen: profile.agendaAberta ?? profile.profissional?.agendaAberta, acceptsImmediate: immediate.val() }),
  }
  return query.view === 'map' ? professionalMapDiscoveryRow(row, profile, point, currentModes) : row
}
