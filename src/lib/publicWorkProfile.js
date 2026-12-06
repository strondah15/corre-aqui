import { getCanonicalCategoryId, getCategoryById } from '@/constants/categories'
import { resolveLegacyAccountState } from '@/lib/legacyAccountState'
import { findProfessionById, sanitizeCustomProfession } from '@/constants/professions'
import { getPublicAvailabilityLocation, PUBLIC_AVAILABILITY_TTL_MS } from '@/lib/publicAvailability'

export const PUBLIC_WORK_PROFILE_TYPES = {
  CORRE: 'corre',
  PROFESSIONAL: 'professional',
}

const BLOCKED_STATUSES = new Set([
  'blocked',
  'bloqueado',
  'suspended',
  'suspenso',
  'deleted',
  'deletado',
  'removed',
  'removido',
])

const PAUSED_STATUSES = new Set([
  'paused',
  'pausado',
  'draft',
  'rascunho',
  'incomplete',
  'incompleto',
  'hidden',
  'oculto',
])

const TRUE_VALUES = new Set(['true', '1', 'sim', 'yes', 'public', 'publico', 'visible', 'visivel', 'active', 'ativo'])
const FALSE_VALUES = new Set(['false', '0', 'nao', 'no', 'private', 'privado', 'hidden', 'oculto'])
const PUBLIC_PROFILE_PRIVATE_FIELDS = [
  'email',
  'telefone',
  'phone',
  'celular',
  'whatsapp',
  'contato',
  'endereco',
  'address',
  'local',
  'location',
  'localizacao',
  'geo',
  'coordenadas',
  'lat',
  'lng',
  'latitude',
  'longitude',
  'dataNascimento',
  'cpf',
  'cpfDigits',
  'cpfMasked',
  'cpfStatus',
  'cpfVerificacao',
  'documento',
  'documentoVerificacao',
  'admin',
  'role',
  'claims',
  'moderacao',
  'suspenso',
  'banido',
  'accountSuspended',
  'contaSuspensa',
  'suspended',
  'token',
  'pushToken',
  'pushTokens',
  'fcm',
  'fcmToken',
  'reputation',
  'reputacao',
  'trust',
  'trustStats',
  'rating',
  'ratingAvg',
  'ratingCount',
  'reviewCount',
  'avaliacoesCount',
  'avaliacaoMedia',
  'notaMedia',
  'nota',
  'estrelas',
  'stars',
  'totalAvaliacoes',
  'quantidadeAvaliacoes',
  'avaliacoes',
  'reviews',
  'avaliacao',
  'servicosConcluidos',
  'completedServices',
  'entregas',
  'servicosCorre',
  'servicosProf',
  'profile',
  'perfil',
  'xp',
  'moedas',
  'patente',
  'patenteCorre',
  'patenteProf',
  'verificado',
  'verified',
  'perfilVerificado',
  'destaque',
  'featured',
  'plano',
  'assinatura',
]

// These values may be written by a trusted backend on older profiles. A client
// profile refresh preserves them exactly; Rules reject client creates, changes,
// and deletes, so they can never become client-controlled data.
export const SERVER_MANAGED_REPUTATION_FIELDS = new Set([
  'reputation',
  'reputacao',
  'trust',
  'trustStats',
  'rating',
  'ratingAvg',
  'ratingCount',
  'reviewCount',
  'avaliacoesCount',
  'avaliacaoMedia',
  'notaMedia',
  'nota',
  'estrelas',
  'stars',
  'totalAvaliacoes',
  'quantidadeAvaliacoes',
  'avaliacoes',
  'reviews',
  'avaliacao',
  'servicosConcluidos',
  'completedServices',
  'entregas',
  'servicosCorre',
  'servicosProf',
  'profile',
  'perfil',
])

const SERVER_MANAGED_PUBLIC_FIELDS = new Set([
  ...SERVER_MANAGED_REPUTATION_FIELDS,
  'portfolioSchemaVersion',
  'xp',
  'moedas',
  'patente',
  'patenteCorre',
  'patenteProf',
  'verificado',
  'verified',
  'perfilVerificado',
  'destaque',
  'featured',
  'plano',
  'assinatura',
])

// This is the public projection contract emitted by the only client writers.
// It deliberately excludes private, administrative, precise-location, and
// server-derived fields. Keep this in sync with database.rules.json.
export const PUBLIC_PROFILE_CLIENT_FIELDS = new Set([
  'uid',
  'id',
  'nome',
  'displayName',
  'fotoURL',
  'photoURL',
  'avatar',
  'avatarEmoji',
  'bio',
  'cidade',
  'city',
  'bairro',
  'neighborhood',
  'regiao',
  'regionKeys',
  'visibility',
  'profileVisible',
  'visivel',
  'profileVisibilityExplicit',
  'showOnlineStatus',
  'allowPublicContact',
  'profileStatus',
  'profileType',
  'workProfileType',
  'isCorre',
  'isProfissional',
  'primaryCategoryId',
  'categoriaId',
  'categoriaNome',
  'professionId',
  'professionName',
  'professionSource',
  'profissaoId',
  'profissaoNome',
  'customProfession',
  'correProfessionId',
  'correTitulo',
  'profTitulo',
  'correCategorias',
  'profCategorias',
  'correResumo',
  'correRegiao',
  'correTransporte',
  'profResumo',
  'profCidadeAtende',
  'profPrecoBase',
  'profWhats',
  'profExperiencia',
  'corre',
  'profissional',
  'portfolio',
  'createdAt',
  'updatedAt',
  'atualizadoEm',
  'statusProfissional',
  'ocupadoAte',
  'agendaAberta',
  'publicProfileVersion',
  'onboardingStatus',
  'workProfileCreated',
])

export function safePublicText(value, fallback = '') {
  return String(value ?? fallback).trim()
}

export const LEGACY_PUBLIC_WORK_ROLE_ALIASES = Object.freeze([
  'profileType',
  'workProfileType',
  'tipoPerfilPublico',
  'tipoTrabalho',
  'tipoConta',
  'tipoContaInicial',
  'isProf',
  'corre.ativo',
  'profissional.ativo',
])

export function safePublicImageUrl(value, fallback = '') {
  const url = safePublicText(value, fallback)
  return url.length <= 2048 && /^https?:\/\/[^\s]+$/i.test(url) ? url : ''
}

function compactPayload(value) {
  if (Array.isArray(value)) {
    return value.map(compactPayload).filter((entry) => entry !== undefined)
  }

  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .map(([key, entry]) => [key, compactPayload(entry)])
        .filter(([, entry]) => entry !== undefined)
    )
  }

  return value === undefined ? undefined : value
}

function normalizeFlag(value, fallback = false) {
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') return value > 0
  const text = safePublicText(value).toLowerCase()
  if (TRUE_VALUES.has(text)) return true
  if (FALSE_VALUES.has(text)) return false
  return fallback
}

export function clearPrivatePublicProfileFields(payload = {}) {
  return PUBLIC_PROFILE_PRIVATE_FIELDS.reduce(
    (acc, field) => {
      if (SERVER_MANAGED_PUBLIC_FIELDS.has(field)) {
        return acc
      }

      return {
        ...acc,
        [field]: null,
      }
    },
    { ...payload }
  )
}

/**
 * Produces the complete client-owned public projection for a transaction.
 * Raw `current` is never spread back into the result: doing so would preserve
 * arbitrary legacy fields after the Rules schema is closed. The only data
 * copied from `current` outside the public contract is explicitly server-only
 * data, which must remain byte-for-byte untouched by the client.
 */
export function projectPublicProfileForWrite({ current = {}, payload = {} } = {}) {
  const previous = current && typeof current === 'object' ? current : {}
  const nextPayload = payload && typeof payload === 'object' ? payload : {}
  const projected = {}

  for (const field of SERVER_MANAGED_PUBLIC_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(previous, field)) {
      projected[field] = previous[field]
    }
  }

  for (const field of PUBLIC_PROFILE_CLIENT_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(previous, field)) {
      projected[field] = previous[field]
    }
  }

  for (const field of PUBLIC_PROFILE_CLIENT_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(nextPayload, field)) {
      projected[field] = nextPayload[field]
    }
  }

  return clearPrivatePublicProfileFields(projected)
}

export function normalizeProfileStatus(profile = {}) {
  return safePublicText(
    profile.profileStatus ||
      profile.publicStatus ||
      profile.statusPerfil ||
      profile.statusPublico ||
      profile.status ||
      (profile.profileVisible === false || profile.visivel === false ? 'paused' : 'active')
  ).toLowerCase()
}

export function normalizeWorkProfileType(profile = {}, fallback = {}) {
  return resolveLegacyAccountState({ sources: [profile, fallback] }).workProfileType
}

function normalizeCategoryList(...values) {
  return Array.from(
    new Set(
      values
        .flatMap((value) => {
          if (!value) return []
          if (Array.isArray(value)) return value
          if (typeof value === 'object') return Object.values(value)
          return [value]
        })
        .map((value) => getCanonicalCategoryId(value))
        .filter((value) => value && getCategoryById(value))
    )
  )
}

export function getPublicCategoryIds(profile = {}, fallback = {}) {
  const type = normalizeWorkProfileType(profile, fallback)
  const categories = normalizeCategoryList(
    profile.primaryCategoryId,
    profile.categoriaPrincipal,
    profile.categoriaId,
    profile.categoryId,
    profile.profCategorias,
    profile.correCategorias,
    fallback.primaryCategoryId,
    fallback.categoriaId,
    fallback.profCategorias,
    fallback.correCategorias,
    fallback.profissional?.categoriaId,
    fallback.profissional?.profCategorias,
    fallback.corre?.categoriaId,
    fallback.corre?.categorias,
    profile.profissional?.categoriaId,
    profile.profissional?.profCategorias,
    profile.corre?.categoriaId,
    profile.corre?.categorias
  )

  if (!categories.length && (type === PUBLIC_WORK_PROFILE_TYPES.CORRE || type === 'both')) {
    return ['servicos_gerais']
  }

  return categories
}

export function getPublicCategoryIdsForMode(profile = {}, mode, fallback = {}) {
  const accountProfile = fallback.profile || {}
  const nodes = [profile, fallback, accountProfile].filter(Boolean)
  const corre = mode === 'corre'
  const declared = normalizeCategoryList(...nodes.flatMap((node) => corre
    ? [node.correCategorias, node.corre?.categorias, node.corre?.categoriaId]
    : [node.profCategorias, node.profissional?.profCategorias, node.profissional?.categoriaId]))
  if (declared.length) return declared

  const shared = normalizeCategoryList(...nodes.flatMap((node) => [
    node.primaryCategoryId, node.categoriaPrincipal, node.categoriaId, node.categoryId,
  ])).filter((id) => !corre || getCategoryById(id)?.workMode !== 'profissional')
  return shared.length || !corre ? shared : ['servicos_gerais']
}

export function getPublicRegion(profile = {}, fallback = {}) {
  const city = safePublicText(
    profile.city ||
      profile.cidade ||
      profile.profCidadeAtende ||
      profile.profRegiao ||
      profile.correRegiao ||
      profile.regiao ||
      profile.profissional?.regiao ||
      profile.corre?.regiao ||
      fallback.city ||
      fallback.cidade ||
      fallback.regiao ||
      fallback.profissional?.regiao ||
      fallback.corre?.regiao
  )

  const neighborhood = safePublicText(
    profile.neighborhood ||
      profile.bairro ||
      profile.area ||
      profile.areaAtendimento ||
      profile.profBairro ||
      profile.correBairro ||
      fallback.neighborhood ||
      fallback.bairro
  )

  const regionKeys = Array.from(new Set([city, neighborhood].map((value) => safePublicText(value).toLowerCase()).filter(Boolean)))

  return {
    city,
    neighborhood,
    regionKeys,
  }
}

export function isPublicWorkProfileReady(profile = {}, fallback = {}) {
  if (!profile || typeof profile !== 'object') {
    return { ready: false, reason: 'missing_profile' }
  }

  const uid = safePublicText(profile.uid || profile.id || fallback.uid || fallback.id)
  if (!uid) return { ready: false, reason: 'missing_uid' }

  const status = normalizeProfileStatus(profile)
  if (BLOCKED_STATUSES.has(status)) return { ready: false, reason: 'blocked_status' }
  if (PAUSED_STATUSES.has(status)) return { ready: false, reason: 'paused_status' }

  const visible = normalizeFlag(profile.profileVisible ?? profile.visivel ?? profile.visibility, true)
  if (!visible) return { ready: false, reason: 'profile_hidden' }

  const type = normalizeWorkProfileType(profile, fallback)
  if (!type) return { ready: false, reason: 'missing_work_type' }

  const categories = getPublicCategoryIds(profile, fallback)
  if (!categories.length) return { ready: false, reason: 'missing_category' }

  const region = getPublicRegion(profile, fallback)
  if (!region.city && !region.regionKeys.length) return { ready: false, reason: 'missing_region' }

  const name = safePublicText(profile.nome || profile.name || profile.displayName || fallback.nome || fallback.name)
  if (name.length < 2) return { ready: false, reason: 'missing_name' }

  return {
    ready: true,
    reason: 'ready',
    uid,
    type,
    categories,
    region,
    status,
    visible,
    name,
  }
}

export function hasPublicWorkProfile(profile = {}, fallback = {}) {
  return isPublicWorkProfileReady(profile, fallback).ready
}

export function canAppearInPublicDirectory(profile = {}, fallback = {}) {
  return isPublicWorkProfileReady(profile, fallback).ready
}

function mergeOwnerWorkProfile(ownerProfile = {}) {
  const owner = ownerProfile && typeof ownerProfile === 'object' ? ownerProfile : {}
  const nested = owner.profile && typeof owner.profile === 'object' ? owner.profile : {}
  return {
    ...nested,
    ...owner,
    privacy: { ...(nested.privacy || {}), ...(owner.privacy || {}) },
    corre: { ...(nested.corre || {}), ...(owner.corre || {}) },
    profissional: { ...(nested.profissional || {}), ...(owner.profissional || {}) },
  }
}

function firstBoolean(...values) {
  return values.find((value) => typeof value === 'boolean')
}

export function getOwnPublicAvailabilityProfileNormalization(
  profile = {},
  { now = Date.now(), ownerProfile = {}, uid: targetUid = '' } = {}
) {
  const publicProfile = profile && typeof profile === 'object' ? profile : {}
  const ownerFallback = mergeOwnerWorkProfile(ownerProfile)
  const ownerPrivacy = ownerFallback.privacy || {}
  const uid = safePublicText(publicProfile.uid || publicProfile.id || targetUid || ownerFallback.uid || ownerFallback.id)
  if (!uid) return { required: false, reason: 'missing_uid', patch: null }

  const status = normalizeProfileStatus(publicProfile)
  if (BLOCKED_STATUSES.has(status)) return { required: false, reason: 'blocked_status', patch: null }

  const effectiveProfileVisible = firstBoolean(
    publicProfile.profileVisible,
    ownerFallback.profileVisible,
    ownerPrivacy.profileVisible
  )
  const effectiveVisible = firstBoolean(publicProfile.visivel, ownerFallback.visivel)
  const effectiveShowOnline = firstBoolean(
    publicProfile.showOnlineStatus,
    ownerFallback.showOnlineStatus,
    ownerPrivacy.showOnlineStatus
  )
  if (effectiveProfileVisible === false) return { required: false, reason: 'profile_visible_false', patch: null }
  if (effectiveVisible === false) return { required: false, reason: 'visivel_false', patch: null }
  if (effectiveShowOnline === false) return { required: false, reason: 'show_online_status_false', patch: null }
  if (PAUSED_STATUSES.has(status)) return { required: false, reason: 'paused_status', patch: null }

  const legacyType = normalizeWorkProfileType(publicProfile, ownerFallback)
  const explicitCorre = firstBoolean(publicProfile.isCorre, ownerFallback.isCorre)
  const explicitProfessional = firstBoolean(publicProfile.isProfissional, ownerFallback.isProfissional, ownerFallback.isProf)
  let wantsCorre = legacyType === PUBLIC_WORK_PROFILE_TYPES.CORRE || legacyType === 'both' || explicitCorre === true
  let wantsProfessional = legacyType === PUBLIC_WORK_PROFILE_TYPES.PROFESSIONAL || legacyType === 'both' || explicitProfessional === true
  if (explicitCorre === false) wantsCorre = false
  if (explicitProfessional === false) wantsProfessional = false
  if (!wantsCorre && !wantsProfessional) {
    return {
      required: false,
      reason: legacyType ? 'canonical_work_role_disabled' : 'missing_work_type',
      patch: null,
    }
  }

  const canonicalType = wantsCorre && wantsProfessional
    ? 'both'
    : wantsProfessional
      ? PUBLIC_WORK_PROFILE_TYPES.PROFESSIONAL
      : PUBLIC_WORK_PROFILE_TYPES.CORRE
  const candidate = {
    ...publicProfile,
    uid,
    id: uid,
    profileType: canonicalType,
    workProfileType: canonicalType,
    isCorre: wantsCorre,
    isProfissional: wantsProfessional,
    profileVisible: effectiveProfileVisible !== false,
    visivel: effectiveVisible !== false,
    showOnlineStatus: effectiveShowOnline !== false,
  }
  const readiness = isPublicWorkProfileReady(candidate, ownerFallback)
  if (!readiness.ready) return { required: false, reason: readiness.reason, patch: null }

  const safeNow = Number.isFinite(Number(now)) ? Number(now) : Date.now()
  const patch = {}

  if (publicProfile.uid !== uid) patch.uid = uid
  if (publicProfile.id !== uid) patch.id = uid
  if (publicProfile.profileType !== canonicalType) patch.profileType = canonicalType
  if (publicProfile.workProfileType !== canonicalType) patch.workProfileType = canonicalType
  if (typeof publicProfile.isCorre !== 'boolean') patch.isCorre = wantsCorre
  if (typeof publicProfile.isProfissional !== 'boolean') patch.isProfissional = wantsProfessional
  if (typeof publicProfile.profileVisible !== 'boolean') patch.profileVisible = true
  if (typeof publicProfile.visivel !== 'boolean') patch.visivel = true
  if (typeof publicProfile.showOnlineStatus !== 'boolean') patch.showOnlineStatus = true
  const publicName = readiness.name.slice(0, 120)
  const publicCity = readiness.region.city.slice(0, 120)
  const publicNeighborhood = readiness.region.neighborhood.slice(0, 120)
  if (!safePublicText(publicProfile.nome)) patch.nome = publicName
  if (!safePublicText(publicProfile.displayName)) patch.displayName = publicName

  const primaryCategoryId = readiness.categories[0]
  if (!safePublicText(publicProfile.primaryCategoryId)) patch.primaryCategoryId = primaryCategoryId
  if (!safePublicText(publicProfile.categoriaId)) patch.categoriaId = primaryCategoryId
  if (wantsCorre && !normalizeCategoryList(publicProfile.correCategorias).length) {
    patch.correCategorias = readiness.categories
  }
  if (wantsProfessional && !normalizeCategoryList(publicProfile.profCategorias).length) {
    patch.profCategorias = readiness.categories
  }

  if (!safePublicText(publicProfile.cidade)) patch.cidade = publicCity
  if (!safePublicText(publicProfile.city)) patch.city = publicCity
  if (!safePublicText(publicProfile.bairro) && publicNeighborhood) {
    patch.bairro = publicNeighborhood
  }
  if (!safePublicText(publicProfile.neighborhood) && publicNeighborhood) {
    patch.neighborhood = publicNeighborhood
  }
  if (!safePublicText(publicProfile.regiao)) {
    patch.regiao = (publicNeighborhood ? `${publicNeighborhood}, ${publicCity}` : publicCity).slice(0, 160)
  }
  if (!Array.isArray(publicProfile.regionKeys) || !publicProfile.regionKeys.length) {
    patch.regionKeys = readiness.region.regionKeys
  }
  if (!safePublicText(publicProfile.profileStatus)) patch.profileStatus = 'active'
  if (!safePublicText(publicProfile.visibility)) patch.visibility = 'public'
  if (typeof publicProfile.createdAt !== 'number' || !Number.isFinite(publicProfile.createdAt)) {
    patch.createdAt = safeNow
  }
  if (typeof publicProfile.updatedAt !== 'number' || !Number.isFinite(publicProfile.updatedAt)) {
    patch.updatedAt = safeNow
  }
  if (typeof publicProfile.atualizadoEm !== 'number' || !Number.isFinite(publicProfile.atualizadoEm)) {
    patch.atualizadoEm = safeNow
  }

  if (!Object.keys(patch).length) {
    return { required: false, reason: 'canonical_profile_ready', patch: null }
  }

  return {
    required: true,
    reason: 'legacy_profile_normalization_required',
    patch: {
      ...patch,
      updatedAt: safeNow,
      atualizadoEm: safeNow,
    },
  }
}

export function isPubliclyAvailableWorker(profile = {}, presence = {}, now = Date.now()) {
  if (!canAppearInPublicDirectory(profile, presence)) return false
  const lastSeen = Number(presence?.lastSeen || presence?.updatedAt || 0)
  return (
    presence?.online === true &&
    presence?.disponivel !== false &&
    presence?.showOnlineStatus !== false &&
    Number.isFinite(lastSeen) &&
    now - lastSeen <= PUBLIC_AVAILABILITY_TTL_MS
  )
}

export function mergePublicProfileWithPresence(publicProfile = {}, presence = {}, now = Date.now()) {
  const uid = safePublicText(publicProfile.uid || publicProfile.id || presence.uid || presence.id)
  if (!uid) return null
  if (!canAppearInPublicDirectory(publicProfile, presence)) return null

  const online = isPubliclyAvailableWorker(publicProfile, presence, now)
  const publicLocation = getPublicAvailabilityLocation(presence)
  const merged = {
    ...publicProfile,
    uid,
    id: uid,
    online,
    disponivel: online,
    lastSeen: presence?.lastSeen ?? publicProfile.lastSeen ?? null,
    updatedAt: publicProfile.updatedAt ?? presence?.updatedAt ?? null,
    local: publicLocation,
    modoAtual: presence?.modoAtual || publicProfile.modoAtual || '',
    publicProfileReady: true,
  }

  return compactPayload(merged)
}

export function buildQuickPublicWorkProfilePayload({ uid, account = {}, form = {}, now = Date.now() }) {
  const cleanUid = safePublicText(uid || account.uid || account.id)
  const name = safePublicText(form.nome || account.nome || account.displayName || account.profile?.nome)
  const type = form.profileType === PUBLIC_WORK_PROFILE_TYPES.PROFESSIONAL ? PUBLIC_WORK_PROFILE_TYPES.PROFESSIONAL : PUBLIC_WORK_PROFILE_TYPES.CORRE
  const catalogProfession = findProfessionById(form.professionId)
  const professionName = sanitizeCustomProfession(form.professionName || form.customProfession || catalogProfession?.name)
  const professionId = catalogProfession?.id || ''
  const professionSource = form.professionSource === 'custom' && professionName ? 'custom' : professionId ? 'catalog' : ''
  const categoryId = getCanonicalCategoryId(catalogProfession?.categoryId || form.categoriaId || form.primaryCategoryId || '')
  const category = getCategoryById(categoryId)
  const city = safePublicText(form.cidade || form.city || account.cidade || account.profile?.cidade)
  const neighborhood = safePublicText(form.bairro || form.neighborhood || account.bairro || account.profile?.bairro)
  const photoURL = safePublicImageUrl(form.fotoURL || account.fotoURL || account.photoURL || account.profile?.fotoURL || account.profile?.photoURL)
  const isCorre = type === PUBLIC_WORK_PROFILE_TYPES.CORRE
  const isProfissional = type === PUBLIC_WORK_PROFILE_TYPES.PROFESSIONAL
  const workTitle = professionName || category?.label || (isProfissional ? 'Profissional local' : 'Corre rapido')

  return compactPayload(clearPrivatePublicProfileFields({
    uid: cleanUid,
    id: cleanUid,
    nome: name,
    displayName: name,
    fotoURL: photoURL || null,
    photoURL: photoURL || null,
    avatar: photoURL || safePublicText(account.avatarEmoji || account.profile?.avatarEmoji),
    avatarEmoji: safePublicText(account.avatarEmoji || account.profile?.avatarEmoji),
    profileType: type,
    workProfileType: type,
    isCorre,
    isProfissional,
    primaryCategoryId: categoryId,
    categoriaId: categoryId,
    categoriaNome: category?.label || '',
    professionId: professionId || null,
    professionName: professionName || null,
    professionSource: professionSource || null,
    profissaoId: professionId || null,
    profissaoNome: professionName || null,
    customProfession: professionSource === 'custom' ? professionName : undefined,
    correProfessionId: isCorre ? professionId : undefined,
    correTitulo: isCorre ? workTitle : undefined,
    profTitulo: isProfissional ? workTitle : undefined,
    correCategorias: isCorre ? [categoryId] : [],
    profCategorias: isProfissional ? [categoryId] : [],
    cidade: city,
    city,
    bairro: neighborhood,
    neighborhood,
    regiao: neighborhood ? `${neighborhood}, ${city}` : city,
    regionKeys: [city, neighborhood].map((value) => safePublicText(value).toLowerCase()).filter(Boolean),
    visibility: 'public',
    profileVisible: true,
    visivel: true,
    showOnlineStatus: true,
    profileStatus: 'active',
    publicProfileVersion: 1,
    onboardingStatus: 'quick_complete',
    workProfileCreated: true,
    createdAt: now,
    updatedAt: now,
    atualizadoEm: now,
  }))
}
