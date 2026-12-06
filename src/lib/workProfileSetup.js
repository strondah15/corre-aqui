import { getCategoryById } from '../constants/categories.js'
import { findProfessionById, getProfessionDisplayName, sanitizeCustomProfession } from '../constants/professions.js'
import { acceptsImmediateWork, buildAccountPreferenceUpdates, readAccountPrivacy } from './accountPreferences.js'
import { resolveLegacyAccountState } from './legacyAccountState.js'
import { isPublicWorkProfileBlocked, normalizeProfileStatus, safePublicImageUrl } from './publicWorkProfile.js'
import { classifyOrderWork } from './workModalities.js'

const ROLE_MODES = ['corre', 'profissional']
const MODE_CHOICES = { corre: ['corre'], profissional: ['profissional'], both: ROLE_MODES }
const text = (value, max = 120) => String(value ?? '').trim().slice(0, max)
const first = (...values) => values.map((value) => text(value, 2000)).find(Boolean) || ''

function categories(...sources) {
  const values = sources.flatMap((value) => value && typeof value === 'object' ? Object.values(value) : [value])
  return [...new Set(values.map((value) => getCategoryById(value)?.id).filter(Boolean))].slice(0, 12)
}

export function activeWorkModes(account, publicProfile) {
  const state = resolveLegacyAccountState({ sources: [account, publicProfile] })
  return ROLE_MODES.filter((mode) => mode === 'corre' ? state.isCorre : state.isProfissional)
}

export function selectedWorkModes(choice) {
  return Object.hasOwn(MODE_CHOICES, choice) ? MODE_CHOICES[choice] : []
}

export function workSetupSteps(choice, additionalMode) {
  return ROLE_MODES.includes(additionalMode) ? [additionalMode] : ['choice', ...selectedWorkModes(choice)]
}

export function initialWorkSetup({ account = {}, publicProfile, user, additionalMode }) {
  const profile = account.profile || {}
  const publicData = publicProfile || {}
  const modes = activeWorkModes(account, publicData)
  const pro = modes.includes('profissional')
  const city = first(profile.cidade, account.cidade, publicData.cidade, publicData.city)
  const professional = publicData.profissional || profile.profissional || {}
  const corre = publicData.corre || profile.corre || {}
  const professionId = pro ? first(professional.professionId, publicData.professionId, profile.professionId, publicData.profissaoId, profile.profissaoId) : ''
  const profession = findProfessionById(professionId)
  const specialty = pro ? first(publicData.profTitulo, profile.titulo, professional.titulo, profession?.name,
    getProfessionDisplayName(publicData, { mode: 'profissional' }), getProfessionDisplayName(account, { mode: 'profissional' })) : ''
  const primary = first(publicData.primaryCategoryId, publicData.categoriaId, profile.primaryCategoryId, profile.categoriaId)
  const allModes = ROLE_MODES.includes(additionalMode) ? new Set([...modes, additionalMode]) : new Set(modes)
  return {
    choice: allModes.size === 2 ? 'both' : [...allModes][0] || '',
    name: first(profile.nome, account.nome, publicData.nome, user?.displayName),
    city,
    consent: false,
    acceptsNew: acceptsImmediateWork(account),
    availabilityChanged: false,
    corre: {
      categoryIds: categories(publicData.correCategorias, profile.correCategorias, account.correCategorias, corre.categorias,
        modes.includes('corre') && !pro ? primary : '').filter((id) => getCategoryById(id)?.workMode !== 'profissional'),
      region: first(publicData.correRegiao, profile.correRegiao, corre.regiao, city),
    },
    profissional: {
      specialty: ['Profissional local', 'Profissional'].includes(specialty) ? '' : specialty,
      professionId: profession?.id || '',
      categoryId: categories(publicData.profCategorias, profile.profCategorias, account.profCategorias, professional.profCategorias,
        pro ? primary : '', profession?.categoryId)[0] || '',
      region: first(publicData.profCidadeAtende, profile.profRegiao, professional.regiao, city),
      summary: text(publicData.profResumo ?? profile.descricao ?? professional.descricao, 2000),
    },
  }
}

export function workSetupError(form, step, { needsConsent = false, last = false } = {}) {
  if (step === 'choice' && !selectedWorkModes(form.choice).length) return 'Escolha como você quer atuar.'
  if (step === 'corre') {
    if (!categories(form.corre.categoryIds).some((id) => getCategoryById(id)?.workMode !== 'profissional')) return 'Escolha pelo menos um tipo de tarefa.'
    if (text(form.corre.region).length < 2) return 'Informe a região onde você atende como Corre.'
  }
  if (step === 'profissional') {
    if (sanitizeCustomProfession(form.profissional.specialty).length < 2) return 'Informe sua especialidade.'
    if (!getCategoryById(form.profissional.categoryId)) return 'Escolha a categoria da sua especialidade.'
    if (text(form.profissional.region).length < 2) return 'Informe a região onde você atua como Profissional.'
  }
  if (last && text(form.name).length < 2) return 'Informe o nome que vai aparecer no perfil.'
  if (last && text(form.city).length < 2) return 'Informe sua cidade.'
  if (last && needsConsent && !form.consent) return 'Confirme a criação da sua ficha de trabalho.'
  return ''
}

export function workSpecialtyRequiresQualification(professional) {
  return classifyOrderWork({ nome: professional.specialty, descricao: professional.summary, categoriaId: professional.categoryId }).requiresQualification
}

// One update writes only the account's current modality fields and the corresponding public projection.
export function workSetupUpdates({ uid, form, account = {}, publicProfile, user, additionalMode, timestamp }) {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(uid || '')) throw new Error('Entre novamente para salvar seu perfil.')
  if (isPublicWorkProfileBlocked(publicProfile)) throw new Error('O perfil de trabalho está indisponível. Consulte o suporte.')
  const addMode = ROLE_MODES.includes(additionalMode) ? additionalMode : ''
  const edits = addMode ? [addMode] : selectedWorkModes(form.choice)
  const last = edits.at(-1)
  if (!last) throw new Error('Escolha como você quer atuar.')
  for (const mode of edits) {
    const message = workSetupError(form, mode, { last: mode === last, needsConsent: !publicProfile })
    if (message) throw new Error(message)
  }

  const current = publicProfile || {}
  const modes = addMode ? new Set([...activeWorkModes(account, current), addMode]) : new Set(edits)
  const isCorre = modes.has('corre')
  const isProfissional = modes.has('profissional')
  const type = isCorre && isProfissional ? 'both' : isCorre ? 'corre' : 'professional'
  const identity = { isCorre, isProfissional, workProfileType: type }
  const accountName = first(account.profile?.nome, account.nome)
  const accountCity = first(account.profile?.cidade, account.cidade)
  const owner = { ...identity }
  const projection = {
    ...identity, profileType: type, uid, id: uid,
    nome: text(first(current.nome, accountName, form.name, user?.displayName)),
    cidade: text(first(current.cidade, accountCity, form.city)),
    workProfileCreated: true, updatedAt: timestamp, atualizadoEm: timestamp,
  }
  const changes = {}
  const profileBase = 'publicProfiles/' + uid
  const accountBase = 'users/' + uid
  if (!current.createdAt && current.createdAt !== 0) projection.createdAt = timestamp
  if (!publicProfile) {
    const privacy = readAccountPrivacy(account)
    const photo = safePublicImageUrl(account.profile?.fotoURL || account.fotoURL || user?.photoURL)
    const neighborhood = first(account.profile?.bairro, account.bairro)
    Object.assign(projection, {
      displayName: projection.nome,
      ...(photo ? { fotoURL: photo, photoURL: photo } : {}),
      ...(neighborhood ? { bairro: neighborhood } : {}),
      visibility: privacy.profileVisible ? 'public' : 'private',
      profileVisible: privacy.profileVisible, profileVisibilityExplicit: privacy.profileVisibilityExplicit, visivel: privacy.profileVisible,
      profileStatus: privacy.profileVisible ? 'active' : 'paused',
      showOnlineStatus: privacy.showOnlineStatus,
    })
  }
  if (accountName.length < 2) owner.nome = text(form.name)
  if (accountCity.length < 2) owner.cidade = text(form.city)
  if (projection.nome.length < 2) projection.nome = owner.nome
  if (projection.cidade.length < 2) projection.cidade = owner.cidade

  if (edits.includes('corre')) {
    const correCategorias = categories(form.corre.categoryIds).filter((id) => getCategoryById(id)?.workMode !== 'profissional')
    const correRegiao = text(form.corre.region, 160)
    Object.assign(owner, { correCategorias, correRegiao })
    Object.assign(projection, { correCategorias, correRegiao })
    const correTitulo = first(current.correTitulo, account.profile?.correTitulo, account.correTitulo,
      account.corre?.titulo, getCategoryById(correCategorias[0]).label)
    if (!current.correTitulo) projection.correTitulo = correTitulo
    if (!account.profile?.correTitulo) owner.correTitulo = correTitulo
    if (current.corre) changes[profileBase + '/corre/regiao'] = correRegiao
  }
  if (edits.includes('profissional')) {
    const pro = form.profissional
    const categoryId = getCategoryById(pro.categoryId).id
    const specialty = sanitizeCustomProfession(pro.specialty)
    const profession = findProfessionById(pro.professionId)
    const professionId = profession?.name === specialty && profession.categoryId === categoryId ? profession.id : null
    const profCategorias = categories(categoryId, current.profCategorias, account.profile?.profCategorias, account.profCategorias)
    const details = {
      profTitulo: specialty, profCategorias, professionName: specialty, professionId,
      professionSource: professionId ? 'catalog' : 'custom', customProfession: professionId ? null : specialty,
      profissaoId: professionId, profissaoNome: specialty,
    }
    const profRegiao = text(pro.region, 160)
    const summary = text(pro.summary, 2000)
    Object.assign(owner, details, { titulo: specialty, descricao: summary, profRegiao })
    Object.assign(projection, details, { profResumo: summary, profCidadeAtende: profRegiao })
    if (current.profissional) {
      changes[profileBase + '/profissional/titulo'] = specialty
      changes[profileBase + '/profissional/descricao'] = summary
      changes[profileBase + '/profissional/regiao'] = profRegiao
    }
  }

  const preferredCategory = isProfissional
    ? categories(projection.profCategorias, current.profCategorias, account.profile?.profCategorias, account.profCategorias)[0]
    : categories(projection.correCategorias, current.correCategorias, account.profile?.correCategorias, account.correCategorias)[0]
  const primary = getCategoryById(preferredCategory || current.primaryCategoryId || current.categoriaId)
  if (primary) {
    const fields = { primaryCategoryId: primary.id, categoriaId: primary.id, categoriaNome: primary.label }
    Object.assign(projection, fields)
    Object.assign(owner, fields)
  }
  for (const [path, value] of [['corre', isCorre], ['profissional', isProfissional]]) {
    if (current[path]) changes[profileBase + '/' + path + '/ativo'] = value
    if (account[path]) changes[accountBase + '/' + path + '/ativo'] = value
    if (account.profile?.[path]) changes[accountBase + '/profile/' + path + '/ativo'] = value
  }
  for (const [field, value] of Object.entries(projection)) changes[profileBase + '/' + field] = value
  for (const [field, value] of Object.entries(owner)) {
    changes[accountBase + '/' + field] = value
    changes[accountBase + '/profile/' + field] = value
  }
  if (!account.workProfileStatus) changes[accountBase + '/workProfileStatus'] = 'quick_complete'
  if (form.availabilityChanged) Object.assign(changes, buildAccountPreferenceUpdates({
    uid, setting: 'acceptNewServices', value: form.acceptsNew,
  }))
  return { updates: changes, owner, modes: [...modes], visible: normalizeProfileStatus({ ...current, ...projection }) === 'active' }
}
