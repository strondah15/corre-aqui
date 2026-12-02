import {
  WorkAvailabilityError, canStartWorkNow, clientAddressCoverage, normalizeServiceArea, normalizeWorkSchedule,
  serviceCoordinates, validateWorkAppointment, workServiceModes,
} from './professionalAvailability.js'
import { municipalServiceRegion } from './municipalServiceRegions.js'

export const WORK_PROFILE_BATCH_LIMIT = 20
export const isWorkIdentity = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value)
const revisions = (value) => Number.isSafeInteger(value) && value >= 0 && value < Number.MAX_SAFE_INTEGER

function workRef(database, uid) {
  if (!isWorkIdentity(uid)) throw new WorkAvailabilityError('work_uid_invalid')
  return database.ref('professionalWorkPreferences/' + uid)
}

function projectSchedule(record) {
  return record?.schedule ? normalizeWorkSchedule(record.schedule) : null
}

function projectArea(record) {
  if (!record?.area) return null
  const area = normalizeServiceArea(record.area)
  const region = municipalServiceRegion(area.municipalityId)
  return {
    ...area,
    ...(region ? { regionLabel: region.label } : {}),
    ...(region && area.radiusKm > 0 ? { center: region.center } : {}),
  }
}

export function publicWorkAvailability(record, { agendaOpen, acceptsImmediate } = {}) {
  return { schedule: projectSchedule(record), area: projectArea(record), agendaOpen: agendaOpen !== false, acceptsImmediate: acceptsImmediate !== false }
}

export async function readProfessionalWorkPreferences(database, uid) {
  return (await workRef(database, uid).get()).val()
}

export async function updateProfessionalWorkPreferences({ database, uid, input, now = Date.now() }) {
  const destination = workRef(database, uid)
  if (!input || Array.isArray(input) || typeof input !== 'object'
    || !Object.keys(input).every((key) => ['section', 'expectedRevision', 'value'].includes(key))
    || !['schedule', 'area'].includes(input.section) || !revisions(input.expectedRevision)) {
    throw new WorkAvailabilityError('work_preferences_invalid')
  }
  const { section, expectedRevision } = input
  const value = section === 'schedule' ? normalizeWorkSchedule(input.value) : normalizeServiceArea(input.value)
  if (value.municipalityId && !municipalServiceRegion(value.municipalityId)) throw new WorkAvailabilityError('work_area_region_required')
  const profile = await database.ref('publicProfiles/' + uid).get()
  if (!profile.exists()) throw new WorkAvailabilityError('professional_profile_missing', 409)
  const result = await destination.transaction((current) => {
    // A transaction with an empty local cache can start at null before the server returns the current document.
    if (!current && expectedRevision > 0) return current
    if ((current?.revision || 0) !== expectedRevision) return undefined
    return { ...current, [section]: value, revision: expectedRevision + 1, updatedAt: now }
  })
  const saved = result.snapshot.val()
  if (!result.committed || !saved) throw new WorkAvailabilityError('work_preferences_conflict', 409)
  return saved
}

export function ownerWorkPreferences(record) {
  const area = projectArea(record)
  const { center: omitted, ...ownerArea } = area || {}
  void omitted
  return { revision: record?.revision || 0, schedule: projectSchedule(record), area: area ? ownerArea : null }
}

export function readServiceAddressCoordinates(value) {
  return value && typeof value === 'object' ? serviceCoordinates(value) : null
}

async function requestedLocation(database, clientUid, location) {
  if (!location || Array.isArray(location) || typeof location !== 'object') return null
  const keys = Object.keys(location)
  if (keys.length !== 1) return null
  if (keys[0] === 'addressId' && isWorkIdentity(location.addressId)) {
    const address = await database.ref('enderecos/' + clientUid + '/' + location.addressId).get()
    return readServiceAddressCoordinates(address.val())
  }
  return keys[0] === 'point' ? serviceCoordinates(location.point) : null
}

export async function validateNewProfessionalWorkRequest({ database, clientUid, profile, providerUid, type, service, mode, serviceLocation, appointment, now = Date.now() }) {
  const record = await readProfessionalWorkPreferences(database, providerUid)
  const policy = publicWorkAvailability(record, {
    agendaOpen: profile?.agendaAberta ?? profile?.profissional?.agendaAberta,
  })
  if (type === 'agendamento' && !policy.agendaOpen) throw new WorkAvailabilityError('professional_agenda_closed', 409)
  if (type === 'pedido_direto' && !canStartWorkNow(policy.schedule, now)) throw new WorkAvailabilityError('work_hours_closed', 409)
  const slot = type === 'agendamento' && policy.schedule ? validateWorkAppointment(policy.schedule, appointment, now) : null
  if (policy.area) {
    const allowed = workServiceModes(policy.area, service)
    if (!allowed.length || (mode && !allowed.includes(mode))) throw new WorkAvailabilityError('work_mode_unavailable', 409)
    if (!mode) throw new WorkAvailabilityError('work_mode_required')
    if (mode === 'client_address' && policy.area.radiusKm > 0) {
      if (!policy.area.center) throw new WorkAvailabilityError('work_area_region_unavailable', 409)
      const location = await requestedLocation(database, clientUid, serviceLocation)
      const coverage = clientAddressCoverage(policy.area, location)
      if (coverage === 'unknown') throw new WorkAvailabilityError('work_address_required')
      if (coverage === 'outside') throw new WorkAvailabilityError('work_address_outside_radius', 409)
    }
  } else if (mode) {
    throw new WorkAvailabilityError('work_mode_unavailable', 409)
  }
  if (!mode && !slot) return undefined
  return { ...(mode ? { mode } : {}), ...(slot || {}) }
}
