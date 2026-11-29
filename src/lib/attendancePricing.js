import { ATENDIMENTO_STATUS, normalizeServiceAttendanceStatus } from './attendanceState.js'
import { formatServicePriceCents, isServicePriceCents, parseServicePriceCents } from './servicePricing.js'

export const NEGOTIATION_VERSION = 1

export function attendanceStatus(record, kind) {
  return normalizeServiceAttendanceStatus({ status: record?.status, type: record?.tipo, kind, record })
}

export function isNegotiableAttendance(record, kind) {
  const status = attendanceStatus(record, kind)
  return status === ATENDIMENTO_STATUS.EM_ANDAMENTO
    || status === ATENDIMENTO_STATUS.A_CAMINHO
    || status === ATENDIMENTO_STATUS.CHEGOU
    || status === ATENDIMENTO_STATUS.AGUARDANDO_CONFIRMACAO
}

export function attendanceNegotiation(record) {
  const value = record?.atendimento?.negociacao
  return value?.versao === NEGOTIATION_VERSION && Number.isSafeInteger(value.revisao) && value.revisao >= 0
    ? value
    : null
}

export function agreedAttendanceProposal(record) {
  const negotiation = attendanceNegotiation(record)
  const proposal = typeof negotiation?.acordoId === 'string'
    ? negotiation.propostas?.[negotiation.acordoId]
    : null
  return proposal?.status === 'aceita' && isServicePriceCents(proposal.valorCentavos) ? proposal : null
}

function advertisedAttendanceValue(record) {
  return record?.valor ?? record?.valorCombinado ?? record?.valor_combinado ?? record?.faixaPreco
    ?? record?.preco ?? record?.['preço'] ?? record?.orcamento ?? record?.servicoSnapshot?.valor
}

export function legacyAttendancePriceCents(record) {
  return parseServicePriceCents(advertisedAttendanceValue(record), { maxCents: Number.MAX_SAFE_INTEGER })
}

export function attendancePricePresentation(record) {
  const agreed = agreedAttendanceProposal(record)
  if (agreed) return { label: 'Valor acordado', value: formatServicePriceCents(agreed.valorCentavos) }

  const original = advertisedAttendanceValue(record)
  const cents = legacyAttendancePriceCents(record)
  const value = cents
    ? formatServicePriceCents(cents)
    : typeof original === 'string' && original.trim() ? original.trim() : 'A combinar'
  return { label: 'Valor anunciado', value }
}
