import { clientAddressCoverage, serviceCoordinates, straightLineKm } from './professionalAvailability.js'

// The saved reference is rounded before persistence. Searches can reveal coverage, not an exact doorstep.
const BASE_GRID = 200
const PUBLIC_ORDER_GRID_MARGIN_KM = 0.8
const NEARBY_ALERT_RADIUS_KM = 20
export const ORDER_AREA_PRIORITY = { inside: 0, unknown: 1, nonlocal: 2, outside: 3 }
export const ORDER_AREA_LABELS = { unknown: 'Área a confirmar', nonlocal: 'Outra região', outside: 'Fora da área de atendimento' }

export function approximateServiceBase(point) {
  const valid = serviceCoordinates(point)
  if (!valid) return null
  return serviceCoordinates({
    lat: Math.round(valid.lat * BASE_GRID) / BASE_GRID,
    lng: Math.round(valid.lng * BASE_GRID) / BASE_GRID,
  })
}

export function classifyServiceSearch(area, point, modes = []) {
  const remote = modes.includes('remote')
  const coverage = modes.includes('client_address') && point ? clientAddressCoverage(area, point) : 'unknown'
  const group = coverage === 'inside' ? 'in_area' : remote ? 'remote' : coverage === 'outside' ? 'outside' : 'unconfirmed'
  return { coverage, remote, group }
}

export function classifyPublicOrderArea(area, position) {
  const center = serviceCoordinates(area?.center)
  const point = serviceCoordinates(position)
  if (!area || !area.modes?.includes('client_address') || !center || !point) return 'unknown'
  // An unlimited travel policy can accept anywhere. The alert feed still uses a local range.
  const radius = area.radiusKm || NEARBY_ALERT_RADIUS_KM
  const distance = straightLineKm(center, point)
  if (distance + PUBLIC_ORDER_GRID_MARGIN_KM <= radius) return 'inside'
  if (distance - PUBLIC_ORDER_GRID_MARGIN_KM > radius) return area.radiusKm ? 'outside' : 'nonlocal'
  return 'unknown'
}

export function publicOrderPosition(order) {
  const local = order?.local
  function number(value) {
    return typeof value === 'string' && value.trim() ? Number(value) : value
  }
  return serviceCoordinates({ lat: number(local?.lat ?? local?.latitude), lng: number(local?.lng ?? local?.longitude) })
}

export function assessPublicOrderWorkArea(area, position) {
  // Older accounts without a configured policy retain the existing confirmation flow.
  if (!area) return ''
  if (!area.modes?.includes('client_address')) return 'work_mode_unavailable'
  if (!area.radiusKm) return ''
  const coverage = clientAddressCoverage(area, position)
  if (coverage === 'outside') return 'work_address_outside_radius'
  if (coverage === 'unknown') return 'work_order_location_unconfirmed'
  return ''
}
