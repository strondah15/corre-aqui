import { getCategoryById } from '../constants/categories.js'
import { attendancePricePresentation } from './attendancePricing.js'
import { ATENDIMENTO_STATUS, normalizeServiceAttendanceStatus } from './attendanceState.js'
import { normalizeProfessionalSearch, scoreProfessionalSearch } from './professionalSearch.js'
import { formatServicePriceCents, parseServicePriceCents } from './servicePricing.js'
import { serviceCoordinates } from './professionalAvailability.js'

export const CLIENT_ORDER_TABS = Object.freeze([
  ['ativos', 'Ativos'], ['concluidos', 'Concluídos'], ['cancelados', 'Cancelados'],
])

const statuses = {
  aberto: ['ativos', 'Aguardando aceite', 0],
  pendente: ['ativos', 'Aguardando aceite', 0],
  em_andamento: ['ativos', 'Combinando', 1],
  a_caminho: ['ativos', 'A caminho', 2],
  chegou: ['ativos', 'Chegou', 3],
  aguardando_confirmacao: ['ativos', 'Aguardando confirmação', 4],
  finalizado: ['concluidos', 'Concluído', 5],
  cancelado: ['cancelados', 'Cancelado', null],
  recusado: ['cancelados', 'Recusado', null],
}

const text = (value, length) => typeof value === 'string' ? value.trim().slice(0, length) : ''

function timestamp(value) {
  const ms = typeof value === 'number' ? value : typeof value === 'string' ? Date.parse(value) : Number(value?.seconds) * 1000
  return Number.isFinite(ms) && ms > 0 && ms <= 8.64e15 ? ms : 0
}

function safePhoto(value) {
  try {
    const url = new URL(text(value, 2048))
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : ''
  } catch { return '' }
}

export function clientOrderStatus(record, kind) {
  const status = normalizeServiceAttendanceStatus({ status: record.status, type: record.tipo, kind, record })
  if (status === 'agendado' || status === 'andamento') return ATENDIMENTO_STATUS.EM_ANDAMENTO
  if (status === 'feito') return ATENDIMENTO_STATUS.FINALIZADO
  return typeof status === 'string' ? status : ''
}

export function clientOrderStatusView(status) {
  const [tab, label, step] = Object.hasOwn(statuses, status) ? statuses[status] : ['ativos', 'Status indisponível', null]
  return { tab, label, step }
}

export function clientOrderSummary(record, kind, uid, id = record?.id) {
  const direct = kind === 'privateRequest'
  if (!uid || !id || !record || (direct ? record.clienteId : record.criador?.id) !== uid) return null

  const service = direct ? record.servicoSnapshot : null
  const categoryId = text(record.categoriaId || service?.categoriaId, 100)
  const category = getCategoryById(categoryId)?.label || text(record.categoriaLabel || record.categoriaNome || service?.categoriaNome, 80)
  const status = clientOrderStatus(record, kind)
  const progress = clientOrderStatusView(status)
  const professionalId = text(direct ? record.profissionalId : record.aceite?.id, 128)
  const canChat = Boolean(professionalId && (direct
    ? progress.step >= 1 || (status === 'cancelado' && Boolean(record.respondidoPor?.id || record.conversaId))
    : !['aberto', 'pendente'].includes(status)))
  const price = attendancePricePresentation(record)
  const agreedLegacy = parseServicePriceCents(record.valorCombinado ?? record.valor_combinado)
  const requested = parseServicePriceCents(record.valorSolicitado)
  const estimated = ['a_partir_de', 'estimado'].includes(service?.modalidadePreco)
  const isAgreed = price.label === 'Valor acordado' || Boolean(agreedLegacy)
  const value = price.label === 'Valor acordado' ? price.value
    : agreedLegacy ? formatServicePriceCents(agreedLegacy) : requested ? formatServicePriceCents(requested) : price.value
  const priceLabel = isAgreed ? 'Valor acordado' : value === 'A combinar' ? ''
    : estimated && !requested ? 'Valor estimado' : 'Valor solicitado'

  return {
    id, kind, privateRequest: direct, status, categoryId,
    title: text(record.servicoTitulo || record.titulo || record.texto, 100) || (direct ? 'Solicitação de serviço' : 'Pedido sem título'),
    category: category || (record.tipo === 'agendamento' ? 'Agendamento' : direct ? 'Pedido direto' : 'Serviços gerais'),
    scheduled: record.tipo === 'agendamento',
    createdAt: timestamp(record.criadoEm || record.createdAt || record.atualizadoEm),
    updatedAt: timestamp(record.atualizadoEm || record.updatedAt || record.criadoEm),
    professional: professionalId ? {
      name: text(direct ? record.profissionalNome : record.aceite?.nome, 80),
      photo: safePhoto(direct ? record.profissionalFotoURL : record.aceite?.fotoURL),
    } : null,
    price: { label: priceLabel, value },
    canChat,
    canRate: status === ATENDIMENTO_STATUS.FINALIZADO && canChat && !record.avaliacao,
    canTrack: !direct && !record.publicDiscovery && [ATENDIMENTO_STATUS.A_CAMINHO, ATENDIMENTO_STATUS.CHEGOU].includes(status)
      && Boolean(record.aceite?.id && serviceCoordinates(record.local)),
  }
}

export function clientOrderMatches(order, tab, query) {
  if (clientOrderStatusView(order.status).tab !== tab) return false
  return scoreProfessionalSearch(normalizeProfessionalSearch(query), [
    [order.title, 8], [order.category, 6], [order.professional?.name, 7],
    [order.scheduled ? 'Agendamento' : '', 5],
  ]) !== null
}

export function clientOrderKey(order) {
  return `${order.kind}:${order.id}`
}

export function mergeClientOrderSummaries(history, live) {
  const byId = new Map(history.map((row) => [clientOrderKey(row), row]))
  for (const row of live) {
    const key = clientOrderKey(row)
    const previous = byId.get(key)
    if (!previous || row.updatedAt >= previous.updatedAt) byId.set(key, row)
  }
  return [...byId.values()].sort((a, b) => b.createdAt - a.createdAt || clientOrderKey(a).localeCompare(clientOrderKey(b)))
}
