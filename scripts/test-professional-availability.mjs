import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import {
  canStartWorkNow, clientAddressCoverage, describeProfessionalHours, nextWorkWindow, normalizeServiceArea,
  normalizeWorkSchedule, serviceCoordinates, straightLineKm, validateWorkAppointment, WORK_DAYS, workServiceModes,
} from '../src/lib/professionalAvailability.js'
import { municipalServiceRegion, searchMunicipalServiceRegions } from '../src/lib/municipalServiceRegions.js'
import { publicWorkAvailability, validateNewProfessionalWorkRequest } from '../src/lib/professionalAvailabilityServer.js'
import { formatEventSchedule } from '../src/lib/eventNotifications.js'
import { authorizeNotificationEvent } from '../src/lib/notificationPolicy.js'

const instant = Date.parse('2026-12-01T10:00:00Z')
const schedule = (days, timeZone = 'America/Manaus') => normalizeWorkSchedule({
  mode: 'weekly', timeZone, days: Object.fromEntries(WORK_DAYS.map(([id]) => [id, days[id] || { mode: 'closed' }])),
})
const hours = (start, end) => ({ mode: 'hours', start, end })
const tuesday = schedule({ tue: hours('09:00', '12:00') })
const area = { modes: ['client_address', 'remote'], radiusKm: 10, municipalityId: '3303500' }
const center = municipalServiceRegion('3303500').center

test('janelas e data do agendamento usam o fuso do profissional, incluindo limite de duração', () => {
  assert.equal(canStartWorkNow(tuesday, instant), false)
  assert.equal(canStartWorkNow(tuesday, Date.parse('2026-12-01T13:00:00Z')), true)
  assert.equal(canStartWorkNow(tuesday, Date.parse('2026-12-01T16:00:00Z')), false)
  assert.equal(nextWorkWindow(tuesday, instant).opens, Date.parse('2026-12-01T13:00:00Z'))
  assert.match(describeProfessionalHours({ acceptsImmediate: true, schedule: tuesday }, instant), /09:00/)
  assert.equal(describeProfessionalHours({ acceptsImmediate: false, agendaOpen: true, schedule: tuesday }, instant), 'Somente por agendamento')
  assert.deepEqual(validateWorkAppointment(tuesday, { data: '2026-12-01', hora: '11:00', duracao: '1h' }, instant), {
    startAt: Date.parse('2026-12-01T15:00:00Z'), endAt: Date.parse('2026-12-01T16:00:00Z'), timeZone: 'America/Manaus',
  })
  assert.throws(() => validateWorkAppointment(tuesday, { data: '2026-12-01', hora: '11:30', duracao: '1h' }, instant), { code: 'work_appointment_outside_hours' })
  assert.throws(() => validateWorkAppointment(tuesday, { data: '2026-12-02', hora: '09:00', duracao: '1h' }, instant), { code: 'work_appointment_outside_hours' })
})

test('virada de dia, dias flexíveis, inválidos e alterações de relógio', () => {
  const overnight = schedule({ tue: hours('22:00', '02:00'), fri: { mode: 'flexible' }, sat: { mode: 'flexible' } })
  assert.equal(canStartWorkNow(overnight, Date.parse('2026-12-02T05:00:00Z')), true)
  assert.equal(canStartWorkNow(overnight, Date.parse('2026-12-02T06:00:00Z')), false)
  assert.doesNotThrow(() => validateWorkAppointment(overnight, { data: '2026-12-04', hora: '20:00', duracao: '1 dia' }, instant))
  assert.equal(nextWorkWindow(schedule({}), instant), null)
  const ny = normalizeWorkSchedule({ mode: 'flexible', timeZone: 'America/New_York' })
  assert.throws(() => validateWorkAppointment(ny, { data: '2027-03-14', hora: '02:30', duracao: '30min' }, instant), { code: 'work_appointment_clock_change' })
  assert.throws(() => validateWorkAppointment(ny, { data: '2027-11-07', hora: '01:30', duracao: '30min' }, instant), { code: 'work_appointment_clock_change' })
  assert.throws(() => validateWorkAppointment(ny, { data: '2027-02-29', hora: '08:30', duracao: '30min' }, instant), { code: 'work_appointment_invalid' })
  assert.throws(() => validateWorkAppointment(ny, { data: '2026-11-30', hora: '02:30', duracao: '30min' }, instant), { code: 'work_appointment_in_past' })
  assert.throws(() => schedule({ tue: hours(['09:00'], '18:00') }), { code: 'work_schedule_day_invalid' })
  assert.throws(() => normalizeWorkSchedule({ mode: 'flexible', timeZone: 'Not/AZone' }), { code: 'work_schedule_invalid' })
})

test('distâncias inclusivas entre 1 e 50 km partem do ponto municipal, com cobertura opcional', () => {
  assert.equal(searchMunicipalServiceRegions('Nova Iguacu RJ')[0].id, '3303500')
  assert.ok(searchMunicipalServiceRegions('São').length <= 12)
  const north = (km) => ({ lat: center.lat + (km / 6371.0088) * (180 / Math.PI), lng: center.lng })
  for (const radiusKm of [1, 50]) {
    const policy = { ...normalizeServiceArea({ ...area, radiusKm }), center }
    assert.ok(Math.abs(straightLineKm(center, north(radiusKm)) - radiusKm) < 0.000_001)
    assert.equal(clientAddressCoverage(policy, north(radiusKm)), 'inside')
    assert.equal(clientAddressCoverage(policy, north(radiusKm + .1)), 'outside')
    assert.equal(clientAddressCoverage(policy, null), 'unknown')
  }
  assert.equal(clientAddressCoverage({ ...area, radiusKm: 0 }, null), 'inside')
  assert.equal(clientAddressCoverage({ modes: ['remote'] }, center), 'unavailable')
  for (const value of [{ lat: 0, lng: 0 }, { lat: null, lng: null }, { lat: 91, lng: 45 }, { lat: '10', lng: 45 }]) {
    assert.equal(serviceCoordinates(value), null)
  }
  assert.throws(() => normalizeServiceArea({ ...area, radiusKm: 51 }), { code: 'work_area_radius_invalid' })
  assert.throws(() => normalizeServiceArea({ ...area, center }), { code: 'work_area_modes_invalid' })
  assert.deepEqual(workServiceModes(area, { sourceSchemaVersion: 2, atendeDomicilio: false }), ['remote'])
  assert.deepEqual(workServiceModes(area, { sourceSchemaVersion: 1, atendeDomicilio: false }), area.modes)
})

test('somente dados de atendimento autorizados entram no contrato, com legado compatível', async () => {
  const values = new Map([
    ['professionalWorkPreferences/provider', { area, schedule: tuesday, uid: 'sensitive-provider', privateAddress: center }],
    ['enderecos/client/home', center],
    ['enderecos/client/far', { lat: -23.55, lng: -46.62 }],
    ['enderecos/other/another-home', center],
  ])
  const reads = []
  const database = { ref: (path) => ({ get: async () => { reads.push(path); return { val: () => values.get(path) || null } } }) }
  const input = { database, clientUid: 'client', providerUid: 'provider', type: 'agendamento',
    service: { sourceSchemaVersion: 2, atendeDomicilio: true }, now: instant, mode: 'client_address',
    appointment: { data: '2026-12-01', hora: '09:30', duracao: '1h' } }
  const terms = await validateNewProfessionalWorkRequest({ ...input, serviceLocation: { addressId: 'home' } })
  assert.deepEqual(terms, { mode: 'client_address', startAt: Date.parse('2026-12-01T13:30:00Z'), endAt: Date.parse('2026-12-01T14:30:00Z'), timeZone: 'America/Manaus' })
  await assert.rejects(() => validateNewProfessionalWorkRequest({ ...input, serviceLocation: { addressId: 'far' } }), { code: 'work_address_outside_radius' })
  await assert.rejects(() => validateNewProfessionalWorkRequest({ ...input, serviceLocation: { addressId: 'another-home' } }), { code: 'work_address_required' })
  await assert.rejects(() => validateNewProfessionalWorkRequest({ ...input, serviceLocation: { addressId: '../other/another-home' } }), { code: 'work_address_required' })
  assert.ok(reads.every((path) => !path.startsWith('enderecos/other')))
  await assert.rejects(() => validateNewProfessionalWorkRequest({ ...input, mode: 'own_location' }), { code: 'work_mode_unavailable' })
  await assert.rejects(() => validateNewProfessionalWorkRequest({ ...input, mode: undefined }), { code: 'work_mode_required' })
  await assert.rejects(() => validateNewProfessionalWorkRequest({ ...input, mode: 'remote', type: 'pedido_direto' }), { code: 'work_hours_closed' })
  await assert.rejects(() => validateNewProfessionalWorkRequest({ ...input, profile: { profissional: { agendaAberta: false } }, mode: 'remote' }), { code: 'professional_agenda_closed' })
  assert.equal(await validateNewProfessionalWorkRequest({ ...input, providerUid: 'legacy', mode: undefined, appointment: {} }), undefined)
  for (const type of ['agendamento', 'pedido_direto']) {
    const readCount = reads.length
    await assert.rejects(() => validateNewProfessionalWorkRequest({ ...input, type, profile: { profileStatus: 'suspended' } }), {
      code: 'professional_account_unavailable',
    })
    assert.equal(reads.length, readCount, 'perfil suspenso é recusado antes das consultas de agenda e endereço')
  }
  const projection = publicWorkAvailability(values.get('professionalWorkPreferences/provider'))
  assert.equal(projection.area.regionLabel, 'Nova Iguaçu · RJ')
  assert.equal(projection.area.hasReference, true)
  assert.doesNotMatch(JSON.stringify(projection), /center|privateAddress|sensitive-provider/)
})

test('notificação confiável mantém o fuso do agendamento e preserva avisos legados', () => {
  const event = {
    kind: 'privateRequest', sourceId: 'appt', actorUid: 'client', toUid: 'provider', requestedType: 'agendamento_solicitado',
    record: { tipo: 'agendamento', status: 'pendente', clienteId: 'client', profissionalId: 'provider', servicoTitulo: 'Reparo',
      data: '2026-12-01', hora: '09:30', workTerms: { timeZone: 'America/Manaus', mode: 'remote' } },
  }
  assert.match(authorizeNotificationEvent(event).body, /09:30 \(fuso America\/Manaus\)/)
  assert.doesNotMatch(formatEventSchedule('2026-12-01', '09:30'), /fuso/)
  assert.equal(authorizeNotificationEvent({ ...event, toUid: 'outside' }).ok, false)
})

test('criação avalia preferências antes da escrita e edição usa a identidade autenticada', async () => {
  const load = (relative) => readFile(new URL('../src/' + relative, import.meta.url), 'utf8')
  const [create, owner, publicProfile] = await Promise.all([
    load('app/api/private-requests/create/route.js'), load('app/api/account/work-preferences/route.js'), load('app/api/professional-availability/route.js'),
  ])
  assert.ok(create.indexOf('await validateNewProfessionalWorkRequest') < create.indexOf('await database.ref().update('))
  assert.match(create, /clientUid:\s*uid/)
  assert.match(owner, /\{ database, uid \} = await accountSession\(request\)/)
  assert.match(publicProfile, /ids\.length > WORK_PROFILE_BATCH_LIMIT/)
  assert.match(publicProfile, /if \(!canAppearInPublicDirectory\(profile\)\) return \[id, null\]/)
})
