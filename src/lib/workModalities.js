import { getCategoryById } from '../constants/categories.js'

export const WORK_MODALITIES = {
  corre: {
    label: 'Corre',
    tagline: 'Quem resolve o seu dia a dia.',
    examples: 'Entregas, compras e pequenas ajudas.',
  },
  profissional: {
    label: 'Profissional',
    tagline: 'Quem entende do assunto.',
    examples: 'Encanamento, informática e aulas.',
  },
}

export const WORK_MODALITY_MESSAGES = {
  work_qualification_unavailable: 'Este serviço exige habilitação específica. A contratação pelo app depende da verificação dessa habilitação.',
  professional_role_required: 'Este pedido é para quem atua como Profissional.',
  professional_category_required: 'Este pedido é para profissionais que atuam nessa categoria.',
  corre_role_required: 'Este pedido é para quem atua como Corre.',
}

// Explicit activities that the app cannot dispatch without proof of qualification.
const qualificationActivities = [
  ['reparos', /^(?:eletricista|instalac(?:ao|oes) eletricas?)\b|\b(?:contratar (?:um )?eletricista|preciso de (?:um )?eletricista|refazer (?:a )?fiacao|trocar (?:o )?disjuntor|(?:instalar|trocar) (?:uma )?tomada|(?:instalar|trocar) (?:o |um )?chuveiro|fazer (?:a )?instalacao eletrica)\b/],
  ['cuidados', /^(?:enfermeir[oa]|enfermagem|servicos? de enfermagem)\b|\b(?:preciso de (?:uma? )?enfermeir[oa]|atendimento de enfermagem|aplicar (?:uma )?injecao|administrar (?:uma )?injecao)\b/],
  ['cuidados', /^(?:fisioterapeuta|fisioterapia)\b|\b(?:sessao de fisioterapia|atendimento (?:de )?fisioterapico|preciso de (?:uma? )?fisioterapeuta)\b/],
]

const specializedActivities = [
  ['reparos', /\b(?:encanamento|encanador|instala(?:r|cao) (?:de )?(?:um )?ar condicionado|manutencao de ar condicionado)\b/],
  ['casa', /\b(?:montagem de moveis|montar (?:um )?(?:movel|guarda roupa)|pintura (?:residencial|de parede)|pintar (?:a |uma )?parede)\b/],
  ['tecnologia', /\b(?:instalar (?:uma )?tv|consertar (?:um )?(?:computador|notebook)|formatar (?:um )?(?:computador|notebook))\b/],
]

function activityCategory(fields, rules) {
  return rules.find(([, pattern]) => fields.some((field) => pattern.test(field)))?.[0]
}

export function classifyOrderWork(order = {}) {
  const normalize = (value) => String(value || '').toLowerCase().normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim()
  const fields = [normalize(order?.titulo || order?.nome), normalize(order?.descricao)]
  const qualificationCategory = activityCategory(fields, qualificationActivities)
  const selectedCategory = getCategoryById(order?.categoriaId || order?.categoria || order?.category)
  const inferredCategory = qualificationCategory || (
    selectedCategory?.workMode !== 'profissional' && activityCategory(fields, specializedActivities)
  )
  const category = inferredCategory ? getCategoryById(inferredCategory) : selectedCategory
  const declaredMode = String(order?.modoPedido || '').toLowerCase().trim()
  const mode = inferredCategory || category?.workMode === 'profissional' || declaredMode === 'profissional'
    ? 'profissional'
    : category?.workMode || (declaredMode === 'corre' ? declaredMode : 'geral')

  return { category, mode, requiresQualification: Boolean(qualificationCategory) }
}

export function openOrderWorkBlock(order, { isCorre, isProfissional, professionalCategories } = {}) {
  const { mode, category, requiresQualification } = classifyOrderWork(order)
  if (requiresQualification) return 'work_qualification_unavailable'
  if (mode === 'profissional') {
    if (!isProfissional) return 'professional_role_required'
    if (category && !professionalCategories?.includes(category.id)) return 'professional_category_required'
  }
  if (mode === 'corre' && !isCorre) return 'corre_role_required'
  return ''
}

export function serviceMatchesWorkMode(service, mode) {
  const { mode: serviceMode } = classifyOrderWork(service)
  return serviceMode === 'geral' || serviceMode === mode
}
