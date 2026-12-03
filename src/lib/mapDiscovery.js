import { serviceCoordinates, straightLineKm } from './professionalAvailability.js'
import { fromPublicRequestGrid, sanitizePublicRequestText } from './publicRequests.js'
import { formatServicePriceCents, parseServicePriceCents } from './servicePricing.js'
import { classifyPublicOrderArea, publicOrderPosition } from './serviceGeography.js'
import { ATENDIMENTO_STATUS, normalizeAtendimentoStatus } from './attendanceState.js'
import { scoreProfessionalSearch } from './professionalSearch.js'

const DISCOVERY_RADIUS_KM = 20
const DISCOVERY_GRID_SCALE = 100
export const DISCOVERY_RESULT_LIMIT = 60
const ROUTE_STATUSES = new Set([
  ATENDIMENTO_STATUS.ACEITO,
  ATENDIMENTO_STATUS.EM_ANDAMENTO,
  ATENDIMENTO_STATUS.A_CAMINHO,
  ATENDIMENTO_STATUS.CHEGOU,
  ATENDIMENTO_STATUS.AGUARDANDO_CONFIRMACAO,
])

export function mapDiscoveryReference(value) {
  const point = serviceCoordinates(value)
  if (!point) return null
  return serviceCoordinates({
    lat: Math.round(point.lat * DISCOVERY_GRID_SCALE) / DISCOVERY_GRID_SCALE,
    lng: Math.round(point.lng * DISCOVERY_GRID_SCALE) / DISCOVERY_GRID_SCALE,
  })
}

export function mapDistanceFrom(reference, point) {
  const origin = serviceCoordinates(reference)
  const target = serviceCoordinates(point)
  return origin && target ? Math.round(straightLineKm(origin, target)) : null
}

export function isNearbyMapPoint(reference, point) {
  const origin = serviceCoordinates(reference)
  const target = serviceCoordinates(point)
  return Boolean(origin && target && straightLineKm(origin, target) <= DISCOVERY_RADIUS_KM)
}

export function scoreDiscoveryOrderSearch(order, terms, category) {
  if (!order?.publicDiscovery) return null
  return scoreProfessionalSearch(terms, [
    [sanitizePublicRequestText(order.titulo, 100), 9],
    [sanitizePublicRequestText(order.descricao, 250), 4],
    [category?.label || sanitizePublicRequestText(order.categoriaLabel, 56), 7],
    [category?.aliases?.join(' '), 5],
  ])
}

export function discoveryOrderMarker(order, { uid, reference, area }) {
  if (!order?.id || !order.publicDiscovery || order.status !== 'aberto' || order.criador?.id === uid) return null
  if (!Number.isInteger(order.gridLat) || !Number.isInteger(order.gridLng)) return null
  const point = serviceCoordinates(fromPublicRequestGrid(order))
  if (!isNearbyMapPoint(reference, point) || (area && classifyPublicOrderArea(area, point) !== 'inside')) return null

  const amount = parseServicePriceCents(order.valor)
  return {
    id: order.id,
    ...point,
    kind: 'order',
    title: sanitizePublicRequestText(order.titulo || 'Pedido', 100),
    categoryId: sanitizePublicRequestText(order.categoriaId || '', 56),
    category: sanitizePublicRequestText(order.categoriaLabel || '', 56),
    value: amount ? formatServicePriceCents(amount) : '',
    distanceKm: mapDistanceFrom(reference, point),
    label: area ? 'Região compatível' : 'Área a confirmar',
  }
}

export function orderMapLocations(order, uid, isPrivate = false) {
  if (!order) return { pedidoLocal: null, aceiteLocal: null, allowRoute: false }
  const point = (location) => publicOrderPosition({ local: location })
  const approximate = Number.isInteger(order.gridLat) && Number.isInteger(order.gridLng)
    ? point(fromPublicRequestGrid(order)) : null
  const participant = Boolean(uid) && (order.criador?.id === uid || order.aceite?.id === uid)
  const privateParticipant = isPrivate && participant && !order.publicDiscovery && !order.local?.approximate
  const allowed = privateParticipant && ROUTE_STATUSES.has(normalizeAtendimentoStatus(order.status))
  const region = approximate || (privateParticipant ? mapDiscoveryReference(point(order.local)) : null)
  return {
    pedidoLocal: allowed ? point(order.local) : region,
    aceiteLocal: allowed ? point(order.aceite?.local) : null,
    allowRoute: allowed,
  }
}
