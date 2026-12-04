import { isNearbyMapPoint, mapDiscoveryReference, mapDistanceFrom } from './mapDiscovery.js'
import { municipalServiceRegion, municipalServiceRegionForPublicName } from './municipalServiceRegions.js'

export function knownProfessionalMapLocation(area, city, state, reference) {
  const municipality = municipalServiceRegion(area?.municipalityId)
    || municipalServiceRegionForPublicName(city, state)
  const point = mapDiscoveryReference(municipality?.center)
  return isNearbyMapPoint(reference, point)
    ? { ...point, label: municipality.label, distanceKm: mapDistanceFrom(reference, point) }
    : null
}

export function professionalMapDiscoveryRow(row, profile, reference, modes) {
  const area = row.workAvailability?.area
  const availability = row.workAvailability
  if (row.coverage === 'outside' || (area && !(modes || area.modes)?.some((mode) => mode !== 'remote'))
    || (availability?.acceptsImmediate === false && availability.agendaOpen === false)) return null

  // Only a published region can place a listing. Private coordinates are used by
  // the existing coverage checks and never decorate a discovery result.
  const mapLocation = knownProfessionalMapLocation(area, row.cidade, profile.uf || profile.estado, reference)
  return mapLocation ? { ...row, mapLocation } : null
}
