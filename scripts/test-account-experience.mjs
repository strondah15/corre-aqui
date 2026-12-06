import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import {
  acceptsImmediateWork,
  allowsAccountNotifications,
  allowsNotificationPreference,
  buildAccountPreferenceUpdates,
  readAccountPrivacy,
  readNotificationPreferences,
} from '../src/lib/accountPreferences.js'
import { parseSupportRequest, readAccountRequest } from '../src/lib/accountSupportServer.js'

const uid = 'worker-example'
const timestamp = 2_000_000_000_000
const publicProfile = { uid, profileVisible: true, agendaAberta: true }

function updates(setting, value, account = {}, profile = publicProfile) {
  return buildAccountPreferenceUpdates({ uid, account, publicProfile: profile, setting, value, timestamp })
}

test('pausa e agenda escrevem apenas suas próprias opções, sem alterar presença ou pedidos', async () => {
  assert.equal(acceptsImmediateWork({ online: true, settings: { work: { acceptNewServices: false } } }), false)
  assert.equal(acceptsImmediateWork({ online: false }), true)
  assert.deepEqual(updates('acceptNewServices', false), { [`users/${uid}/settings/work/acceptNewServices`]: false })
  assert.deepEqual(updates('agendaAberta', false), {
    [`users/${uid}/settings/work/agendaOpen`]: false, [`publicProfiles/${uid}/agendaAberta`]: false,
    [`publicProfiles/${uid}/updatedAt`]: timestamp, [`publicProfiles/${uid}/atualizadoEm`]: timestamp,
  })
  assert.throws(() => updates('agendaAberta', false, {}, null), /professional_profile_missing/)
  const claim = await readFile(new URL('../src/app/api/pedidos/claim/route.js', import.meta.url), 'utf8')
  const create = await readFile(new URL('../src/app/api/private-requests/create/route.js', import.meta.url), 'utf8')
  assert.match(claim, /const account = accountSnapshot\.val\(\) \|\| \{\}[\s\S]*!acceptsImmediateWork\(account\)/)
  assert.match(create, /tipo === 'agendamento' \? null : database.ref\(`users\/\$\{profissionalId\}\/settings\/work\/acceptNewServices`\)/)
})

test('categorias editam uma preferência por vez e preservam escolhas legadas', () => {
  const account = {
    notificationPreferences: { orders: false },
    profile: { notificationPreferences: { messages: false, attendances: false } },
    settings: { ui: { notificationPreferences: { orders: true, schedules: false } } },
  }
  assert.deepEqual(readNotificationPreferences(account), {
    orders: true, messages: false, schedules: false, attendances: false, reviews: true,
    professionalRequests: true, proposals: false,
  })
  assert.equal(allowsNotificationPreference(account, 'mensagem_chat'), false)
  assert.equal(allowsNotificationPreference(account, 'proposta_aceita'), false)
  assert.equal(allowsNotificationPreference(account, 'novo_pedido'), true)
  assert.deepEqual(updates('notification:proposals', true, account), { [`users/${uid}/settings/ui/notificationPreferences/proposals`]: true })
  assert.throws(() => updates('notification:__proto__', true, account), /invalid_account_preference/)
  assert.equal(allowsAccountNotifications({ profile: { notificacoes: false } }), false)
  assert.deepEqual(updates('resumeNotifications', true), { [`users/${uid}/notificacoes`]: true, [`users/${uid}/profile/notificacoes`]: true })
})

test('privacidade preserva contas legadas e publica apenas o contato consentido', () => {
  assert.equal(readAccountPrivacy({ privacy: { profileVisible: false } }).profileVisible, true)
  assert.equal(readAccountPrivacy({ privacy: { profileVisible: false, profileVisibilityExplicit: true } }).profileVisible, false)
  const profile = { ...publicProfile, profissional: { regiao: 'Região de exemplo' } }
  const account = { latitude: 10, longitude: 20, email: 'fake@example.test', profile: { profissional: { whatsapp: '21900000000' } } }
  const allowed = updates('allowPublicContact', true, account, profile)
  assert.equal(allowed[`publicProfiles/${uid}/profissional/whatsapp`], '21900000000')
  assert.equal(allowed[`publicProfiles/${uid}/profWhats`], '21900000000')
  assert.doesNotMatch(JSON.stringify(allowed), /latitude|longitude|fake@example/)
  assert.equal(updates('allowPublicContact', false, account, profile)[`publicProfiles/${uid}/profWhats`], null)
  assert.equal(Object.keys(updates('sharePhoneDuringActiveJob', true, account, profile)).every((path) => path.startsWith(`users/${uid}/`)), true)
  assert.equal(updates('profileVisible', true, {}, { ...profile, profileVisible: false, profileStatus: 'paused' })[`publicProfiles/${uid}/profileStatus`], 'active')
  assert.equal(updates('profileVisible', true, {}, { ...profile, profileVisible: false, profileStatus: 'suspended' })[`publicProfiles/${uid}/profileStatus`], undefined)
})

test('solicitações de suporte validam conteúdo, tamanho e autenticação recente', async () => {
  const body = { type: 'problem', requestId: 'test-request-id-001', message: '  Um relato de exemplo.  ' }
  assert.equal(parseSupportRequest(body, 0, timestamp).message, 'Um relato de exemplo.')
  assert.throws(() => parseSupportRequest({ ...body, uid: 'another-user' }, 0, timestamp), { code: 'support_invalid_request' })
  assert.throws(() => parseSupportRequest({ ...body, message: 'curta' }, 0, timestamp), { code: 'support_invalid_message' })
  const deletion = { type: 'account_deletion', requestId: body.requestId }
  assert.throws(() => parseSupportRequest(deletion, timestamp - 301_000, timestamp), { code: 'support_reauth_required' })
  assert.throws(() => parseSupportRequest(deletion, NaN, timestamp), { code: 'support_reauth_required' })
  assert.equal(parseSupportRequest(deletion, timestamp, timestamp).message, '')
  const request = (data) => new Request('https://example.test/api/account/support', { method: 'POST', body: data })
  assert.deepEqual(await readAccountRequest(request(JSON.stringify(body))), body)
  await assert.rejects(readAccountRequest(request('x'.repeat(12_001))), { code: 'support_request_too_large' })
  await assert.rejects(readAccountRequest(request('invalido')), { code: 'support_invalid_request' })
})
