export const DEFAULT_WORK_TIME_ZONE = 'America/Sao_Paulo'
export const WORK_DAYS = [
  ['sun', 'Domingo'], ['mon', 'Segunda'], ['tue', 'Terça'], ['wed', 'Quarta'],
  ['thu', 'Quinta'], ['fri', 'Sexta'], ['sat', 'Sábado'],
]
export const SERVICE_MODES = {
  client_address: 'No endereço do cliente',
  own_location: 'Em local próprio',
  remote: 'Remoto',
}

const HOUR = 3_600_000
const DAY = 24 * HOUR
const timePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/
const datePattern = /^\d{4}-\d{2}-\d{2}$/
const formatters = new Map()

export class WorkAvailabilityError extends Error {
  constructor(code, status = 400) {
    super(code)
    this.code = code
    this.status = status
  }
}

function onlyKeys(value, keys) {
  return value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).every((key) => keys.includes(key))
}

function dateFormatter(timeZone) {
  if (!formatters.has(timeZone)) {
    formatters.set(timeZone, new Intl.DateTimeFormat('en-CA', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }))
  }
  return formatters.get(timeZone)
}

export function validWorkTimeZone(value) {
  if (typeof value !== 'string' || value.length > 64 || !/^(?:UTC|[A-Za-z]+(?:\/[A-Za-z0-9_+-]+)+)$/.test(value)) return false
  try { dateFormatter(value); return true } catch { return false }
}

export function normalizeWorkSchedule(input) {
  if (!onlyKeys(input, ['mode', 'timeZone', 'days']) || !validWorkTimeZone(input.timeZone)) {
    throw new WorkAvailabilityError('work_schedule_invalid')
  }
  const { mode, timeZone } = input
  if (mode === 'flexible' && input.days === undefined) return { mode, timeZone }
  const dayKeys = WORK_DAYS.map(([key]) => key)
  if (mode !== 'weekly' || !onlyKeys(input.days, dayKeys)) throw new WorkAvailabilityError('work_schedule_invalid')
  const days = Object.fromEntries(dayKeys.map((key) => {
    const day = input.days[key]
    if (onlyKeys(day, ['mode']) && ['closed', 'flexible'].includes(day.mode)) return [key, { mode: day.mode }]
    if (!onlyKeys(day, ['mode', 'start', 'end']) || day.mode !== 'hours' || typeof day.start !== 'string' || typeof day.end !== 'string'
      || !timePattern.test(day.start) || !timePattern.test(day.end) || day.start === day.end) {
      throw new WorkAvailabilityError('work_schedule_day_invalid')
    }
    return [key, { mode: 'hours', start: day.start, end: day.end }]
  }))
  return { mode, timeZone, days }
}

export function normalizeServiceArea(input) {
  if (!onlyKeys(input, ['modes', 'radiusKm', 'municipalityId']) || !Array.isArray(input.modes)
    || input.modes.length < 1 || input.modes.length > 3 || new Set(input.modes).size !== input.modes.length
    || !input.modes.every((mode) => typeof mode === 'string' && Object.hasOwn(SERVICE_MODES, mode))) {
    throw new WorkAvailabilityError('work_area_modes_invalid')
  }
  const modes = Object.keys(SERVICE_MODES).filter((mode) => input.modes.includes(mode))
  if (!modes.includes('client_address')) {
    if (input.radiusKm !== undefined || input.municipalityId !== undefined) throw new WorkAvailabilityError('work_area_invalid')
    return { modes }
  }
  const { radiusKm, municipalityId } = input
  if (!Number.isInteger(radiusKm) || radiusKm < 0 || radiusKm > 50) throw new WorkAvailabilityError('work_area_radius_invalid')
  if (municipalityId === undefined) return { modes, radiusKm }
  if (typeof municipalityId !== 'string' || !/^\d{7}$/.test(municipalityId)) throw new WorkAvailabilityError('work_area_region_required')
  return { modes, radiusKm, municipalityId }
}

export function workLocalDateTime(timestamp, timeZone = DEFAULT_WORK_TIME_ZONE) {
  const parts = Object.fromEntries(dateFormatter(timeZone).formatToParts(timestamp).map(({ type, value }) => [type, value]))
  return { date: [parts.year, parts.month, parts.day].join('-'), time: [parts.hour, parts.minute].join(':') }
}

function wallTimestamp(date, time) {
  if (typeof date !== 'string' || typeof time !== 'string' || !datePattern.test(date) || !timePattern.test(time)) return NaN
  const timestamp = Date.parse(date + 'T' + time + ':00Z')
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === date ? timestamp : NaN
}

function shiftDate(date, days) {
  return new Date(wallTimestamp(date, '00:00') + days * DAY).toISOString().slice(0, 10)
}

function possibleInstants(date, time, timeZone) {
  const wall = wallTimestamp(date, time)
  if (!Number.isFinite(wall)) return []
  // Compare offsets on both sides of the day to detect DST gaps and repeated times.
  const candidates = [-DAY, 0, DAY].map((delta) => {
    const probe = wall + delta
    const localProbe = workLocalDateTime(probe, timeZone)
    return wall - (wallTimestamp(localProbe.date, localProbe.time) - probe)
  })
  return [...new Set(candidates)].filter((instant) => {
    const local = workLocalDateTime(instant, timeZone)
    return local.date === date && local.time === time
  }).sort((a, b) => a - b)
}

function weeklyWindows(schedule, date, rangeStart, rangeEnd) {
  const windows = []
  for (let delta = rangeStart; delta <= rangeEnd; delta++) {
    const dayDate = shiftDate(date, delta)
    const dayKey = WORK_DAYS[new Date(dayDate + 'T00:00Z').getUTCDay()][0]
    const day = schedule.days[dayKey]
    if (!day || day.mode === 'closed') continue
    const endDate = day.mode === 'flexible' || day.end < day.start ? shiftDate(dayDate, 1) : dayDate
    const opens = possibleInstants(dayDate, day.start || '00:00', schedule.timeZone)[0]
    const closes = possibleInstants(endDate, day.end || '00:00', schedule.timeZone).at(-1)
    if (closes > opens) windows.push({ opens, closes })
  }
  return windows.reduce((merged, range) => {
    const last = merged.at(-1)
    if (last && range.opens <= last.closes) last.closes = Math.max(last.closes, range.closes)
    else merged.push(range)
    return merged
  }, [])
}

export function canStartWorkNow(schedule, now = Date.now()) {
  if (schedule?.mode !== 'weekly') return true
  const { date } = workLocalDateTime(now, schedule.timeZone)
  return weeklyWindows(schedule, date, -1, 0).some(({ opens, closes }) => opens <= now && now < closes)
}

export function nextWorkWindow(schedule, now = Date.now()) {
  if (schedule?.mode !== 'weekly') return null
  const { date } = workLocalDateTime(now, schedule.timeZone)
  return weeklyWindows(schedule, date, -1, 7).find(({ closes }) => closes > now) || null
}

export function isScheduledDurationValid(value) {
  return ['30min', '1h', '2h', '4h', '1 dia'].includes(value)
}

export function validateWorkAppointment(schedule, appointment, now = Date.now()) {
  const { data, hora, duracao } = appointment || {}
  if (!isScheduledDurationValid(duracao) || !Number.isFinite(wallTimestamp(data, hora))) {
    throw new WorkAvailabilityError('work_appointment_invalid')
  }
  const timeZone = schedule?.timeZone || DEFAULT_WORK_TIME_ZONE
  const instants = possibleInstants(data, hora, timeZone)
  if (instants.length !== 1) throw new WorkAvailabilityError('work_appointment_clock_change')
  const [startAt] = instants
  if (startAt <= now) throw new WorkAvailabilityError('work_appointment_in_past')
  const duration = { '30min': HOUR / 2, '1h': HOUR, '2h': 2 * HOUR, '4h': 4 * HOUR, '1 dia': DAY }[duracao]
  const endAt = startAt + duration
  if (schedule?.mode === 'weekly' && !weeklyWindows(schedule, data, -1, 1).some(({ opens, closes }) => opens <= startAt && endAt <= closes)) {
    throw new WorkAvailabilityError('work_appointment_outside_hours', 409)
  }
  return { startAt, endAt, timeZone }
}

export function serviceCoordinates(value) {
  const { lat, lng } = value || {}
  return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180
    && (lat !== 0 || lng !== 0) ? { lat, lng } : null
}

export function straightLineKm(origin, destination) {
  const radians = Math.PI / 180
  const latDelta = (destination.lat - origin.lat) * radians
  const lngDelta = (destination.lng - origin.lng) * radians
  const a = Math.sin(latDelta / 2) ** 2 + Math.cos(origin.lat * radians) * Math.cos(destination.lat * radians) * Math.sin(lngDelta / 2) ** 2
  return 2 * 6371.0088 * Math.asin(Math.sqrt(Math.min(1, a)))
}

export function workServiceModes(area, service) {
  const excludesHome = Number(service?.sourceSchemaVersion ?? service?.schemaVersion) === 2 && service?.atendeDomicilio === false
  return (area?.modes || []).filter((mode) => mode !== 'client_address' || !excludesHome)
}

export function clientAddressCoverage(area, location) {
  if (!area) return 'legacy'
  if (!area.modes.includes('client_address')) return 'unavailable'
  if (area.radiusKm === 0) return 'inside'
  const center = serviceCoordinates(area.center)
  const point = serviceCoordinates(location)
  if (!center || !point) return 'unknown'
  return straightLineKm(center, point) <= area.radiusKm + 0.000001 ? 'inside' : 'outside'
}

export function describeProfessionalHours(policy, now = Date.now()) {
  if (!policy) return ''
  if (!policy.acceptsImmediate) return policy.agendaOpen ? 'Somente por agendamento' : 'Novas solicitações pausadas'
  if (!policy.schedule) return ''
  if (policy.schedule.mode === 'flexible') return 'Sem horário fixo'
  if (canStartWorkNow(policy.schedule, now)) return 'Dentro do horário de atendimento'
  const next = nextWorkWindow(policy.schedule, now)
  if (!next) return 'Sem horários de atendimento na semana'
  const display = new Intl.DateTimeFormat('pt-BR', {
    timeZone: policy.schedule.timeZone, weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit',
    timeZoneName: 'short',
  }).format(next.opens)
  return 'Próximo atendimento ' + display
}

export const WORK_REQUEST_MESSAGES = {
  work_mode_required: 'Escolha uma modalidade disponível para este serviço.',
  work_mode_unavailable: 'A modalidade selecionada não está disponível para este serviço. Confira o portfólio.',
  work_address_required: 'Selecione um endereço com localização, marque o mapa ou use sua posição atual.',
  work_address_outside_radius: 'O endereço está fora da área de atendimento. Escolha outro endereço ou uma modalidade disponível.',
  work_order_location_unconfirmed: 'O local do pedido ainda não confirmou a cobertura. Peça ao cliente que confira o endereço.',
  work_area_region_unavailable: 'A referência regional está indisponível. Consulte o profissional antes de enviar a solicitação.',
  work_appointment_invalid: 'Informe uma data, um horário e uma duração válidos.',
  work_appointment_clock_change: 'Este horário não é único no fuso do profissional. Escolha outro horário.',
  work_appointment_in_past: 'Escolha um horário futuro no fuso do profissional.',
  work_appointment_outside_hours: 'A data, o horário ou a duração está fora do horário de atendimento. Escolha outra opção.',
  work_hours_closed: 'O profissional está fora do horário de atendimento. Consulte a agenda para solicitar outro horário.',
  professional_agenda_closed: 'A agenda está fechada para novas solicitações.',
  professional_work_paused: 'Este profissional pausou os atendimentos imediatos. Confira a agenda para solicitar outro horário.',
  professional_account_unavailable: 'Este perfil está indisponível para novas solicitações.',
}
