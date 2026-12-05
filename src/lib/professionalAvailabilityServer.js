import {
  WorkAvailabilityError, canStartWorkNow, clientAddressCoverage, normalizeServiceArea, normalizeWorkSchedule,
  serviceCoordinates, validateWorkAppointment, workServiceModes,
} from './professionalAvailability.js'
import { municipalServiceRegion } from './municipalServiceRegions.js'
import { approximateServiceBase } from './serviceGeography.js'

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

export function professionalCoverageArea(record) {
  if (!record?.area) return null
  const area = normalizeServiceArea(record.area)
  const region = municipalServiceRegion(area.municipalityId)
  const center = serviceCoordinates(record.base) || region?.center
  return {
    ...area,
    ...(region ? { regionLabel: region.label } : {}),
    ...(center ? { center } : {}),
  }
}

export function publicWorkAvailability(record, { agendaOpen, acceptsImmediate } = {}) {
  const area = professionalCoverageArea(record)
  const { center, ...visibleArea } = area || {}
  return {
    schedule: projectSchedule(record),
    area: area ? { ...visibleArea, hasReference: Boolean(center) } : null,
    agendaOpen: agendaOpen !== false,
    acceptsImmediate: acceptsImmediate !== false,
  }
}

export async function readProfessionalWorkPreferences(database, uid) {
  return (await workRef(database, uid).get()).val()
}

export async function updateProfessionalWorkPreferences({ database, uid, input, now = Date.now() }) {
  const destination = workRef(database, uid)
  if (!input || Array.isArray(input) || typeof input !== 'object'
    || !Object.keys(input).every((key) => ['section', 'expectedRevision', 'value', 'base'].includes(key))
    || (input.section !== 'area' && Object.hasOwn(input, 'base'))
    || !['schedule', 'area'].includes(input.section) || !revisions(input.expectedRevision)) {
    throw new WorkAvailabilityError('work_preferences_invalid')
  }
  const { section, expectedRevision } = input
  const value = section === 'schedule' ? normalizeWorkSchedule(input.value) : normalizeServiceArea(input.value)
  if (value.municipalityId && !municipalServiceRegion(value.municipalityId)) throw new WorkAvailabilityError('work_area_region_required')
  const profile = await database.ref('publicProfiles/' + uid).get()
  if (!profile.exists()) throw new WorkAvailabilityError('professional_profile_missing', 409)
  let base
  if (section === 'area') {
    const previous = (await destination.get()).val()
    if ((previous?.revision || 0) !== expectedRevision) throw new WorkAvailabilityError('work_preferences_conflict', 409)
    base = Object.hasOwn(input, 'base') ? await resolveProfessionalBase(database, uid, input.base) : previous?.base || null
    if (value.radiusKm > 0 && !base && !value.municipalityId) throw new WorkAvailabilityError('work_area_region_required')
  }
  const result = await destination.transaction((current) => {
    // A transaction with an empty local cache can start at null before the server returns the current document.
    if (!current && expectedRevision > 0) return current
    if ((current?.revision || 0) !== expectedRevision) return undefined
    return { ...current, [section]: value, ...(section === 'area' ? { base } : {}), revision: expectedRevision + 1, updatedAt: now }
  })
  const saved = result.snapshot.val()
  if (!result.committed || !saved) throw new WorkAvailabilityError('work_preferences_conflict', 409)
  return saved
}

export function ownerWorkPreferences(record) {
  const policy = publicWorkAvailability(record)
  return {
    revision: record?.revision || 0,
    schedule: policy.schedule,
    area: policy.area,
    baseSource: ['gps', 'map', 'address'].includes(record?.base?.source) ? record.base.source : 'municipality',
  }
}

export function readServiceAddressCoordinates(value) {
  return value && typeof value === 'object' ? serviceCoordinates(value) : null
}

export async function resolveServiceLocation(database, clientUid, location) {
  if (!isWorkIdentity(clientUid)) return null
  if (!location || Array.isArray(location) || typeof location !== 'object') return null
  const keys = Object.keys(location)
  if (keys.length !== 1) return null
  if (keys[0] === 'addressId' && isWorkIdentity(location.addressId)) {
    const address = await database.ref('enderecos/' + clientUid + '/' + location.addressId).get()
    return readServiceAddressCoordinates(address.val())
  }
  return keys[0] === 'point' ? serviceCoordinates(location.point) : null
}

async function resolveProfessionalBase(database, uid, value) {
  if (value === null) return null
  if (!value || Array.isArray(value) || typeof value !== 'object'
    || !['gps', 'map', 'address'].includes(value.source)
    || !Object.keys(value).every((key) => ['source', value.source === 'address' ? 'addressId' : 'point'].includes(key))) {
    throw new WorkAvailabilityError('work_base_invalid')
  }
  const point = await resolveServiceLocation(database, uid, value.source === 'address' ? { addressId: value.addressId } : { point: value.point })
  const base = approximateServiceBase(point)
  if (!base) throw new WorkAvailabilityError('work_base_invalid')
  return { ...base, source: value.source }
}

export async function validateNewProfessionalWorkRequest({ database, clientUid, profile, providerUid, type, service, mode, serviceLocation, appointment, now = Date.now() }) {
  const profileStatus = String(profile?.profileStatus || profile?.publicStatus || profile?.status || '').trim().toLowerCase()
  if (['suspended', 'suspenso', 'blocked', 'bloqueado', 'deleted', 'deletado'].includes(profileStatus) || profile?.accountSuspended === true) {
    throw new WorkAvailabilityError('professional_account_unavailable', 409)
  }
  const record = await readProfessionalWorkPreferences(database, providerUid)
  const agendaOpen = (profile?.agendaAberta ?? profile?.profissional?.agendaAberta) !== false
  const schedule = projectSchedule(record)
  const area = professionalCoverageArea(record)
  if (type === 'agendamento' && !agendaOpen) throw new WorkAvailabilityError('professional_agenda_closed', 409)
  if (type === 'pedido_direto' && !canStartWorkNow(schedule, now)) throw new WorkAvailabilityError('work_hours_closed', 409)
  const slot = type === 'agendamento' && schedule ? validateWorkAppointment(schedule, appointment, now) : null
  if (area) {
    const allowed = workServiceModes(area, service)
    if (!allowed.length || (mode && !allowed.includes(mode))) throw new WorkAvailabilityError('work_mode_unavailable', 409)
    if (!mode) throw new WorkAvailabilityError('work_mode_required')
    if (mode === 'client_address' && area.radiusKm > 0) {
      if (!area.center) throw new WorkAvailabilityError('work_area_region_unavailable', 409)
      const location = await resolveServiceLocation(database, clientUid, serviceLocation)
      const coverage = clientAddressCoverage(area, location)
      if (coverage === 'unknown') throw new WorkAvailabilityError('work_address_required')
      if (coverage === 'outside') throw new WorkAvailabilityError('work_address_outside_radius', 409)
    }
  } else if (mode) {
    throw new WorkAvailabilityError('work_mode_unavailable', 409)
  }
  if (!mode && !slot) return undefined
  return {
    ...(mode ? { mode } : {}),
    ...(slot || {}),
  }
}
