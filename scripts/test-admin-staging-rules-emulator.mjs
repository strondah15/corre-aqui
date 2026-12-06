import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { get, limitToFirst, orderByKey, query, ref, remove, set, update } from 'firebase/database'
import { deleteApp, initializeApp } from 'firebase-admin/app'
import { getAuth } from 'firebase-admin/auth'
import { getDatabase } from 'firebase-admin/database'
import { ADMIN_STAGING_WORKER_UID } from './lib/admin-staging-rules.mjs'
import { applyStagingAccountAuth, createStagingRtdbToken } from '../src/lib/stagingAdminBroker.js'

const PROJECT = 'demo-corre-aqui-security'
const databaseHost = process.env.FIREBASE_DATABASE_EMULATOR_HOST || ''
const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST || ''
assert.match(databaseHost, /^127\.0\.0\.1:\d+$/u)
assert.match(authHost, /^127\.0\.0\.1:\d+$/u)
assert.equal(process.env.GCLOUD_PROJECT, PROJECT)
assert.ok(process.env.CORRE_AQUI_EMULATOR_RULES_FILE, 'A matriz precisa da Rules candidata')

const rules = await readFile(process.env.CORRE_AQUI_EMULATOR_RULES_FILE, 'utf8')
const [host, port] = databaseHost.split(':')
const env = await initializeTestEnvironment({ projectId: PROJECT, database: { host, port: Number(port), rules } })
const app = initializeApp({ projectId: PROJECT, databaseURL: `http://${databaseHost}/?ns=${PROJECT}` }, 'staging-session-tests')
const auth = getAuth(app)
const serverDb = getDatabase(app)
const uid = 'staging-rules-account-a'
const otherUid = 'staging-rules-account-b'
const operatorUid = 'staging-rules-operator'
const favorite = `users/${uid}/settings/favoriteProfessionals/pro-example`
const guard = `adminUserModeration/${uid}/sessionGuard`
const workerClaims = {
  adminStagingRtdb: true,
  adminStagingUntil: Date.now() + 300_000,
  firebase: { sign_in_provider: 'custom' },
}

function workerDb(claims = workerClaims, identity = ADMIN_STAGING_WORKER_UID) {
  return env.authenticatedContext(identity, claims).database()
}

async function login(email, password) {
  const response = await fetch(`http://${authHost}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(10_000),
    body: JSON.stringify({ email, password, returnSecureToken: true }),
  })
  assert.equal(response.status, 200)
  return (await response.json()).idToken
}

function direct(token, path, method = 'GET', value) {
  const url = new URL(`http://${databaseHost}/${path}.json`)
  url.searchParams.set('ns', PROJECT)
  url.searchParams.set('auth', token)
  return fetch(url, {
    method, signal: AbortSignal.timeout(10_000), headers: { 'Content-Type': 'application/json' },
    body: value === undefined ? undefined : JSON.stringify(value),
  })
}

try {
  const email = uid + '@example.invalid'
  const password = randomUUID()
  await auth.createUser({ uid, email, password })
  const operatorEmail = operatorUid + '@example.invalid'
  const operatorPassword = randomUUID()
  await auth.createUser({ uid: operatorUid, email: operatorEmail, password: operatorPassword })
  await auth.setCustomUserClaims(operatorUid, { admin: true, role: 'super_admin' })
  const sessionCookie = await auth.createSessionCookie(await login(operatorEmail, operatorPassword), { expiresIn: 60 * 60_000 })
  await serverDb.ref().update({
    [`users/${uid}`]: { uid, nome: 'Conta sintética', subscriptions: { client: { status: 'trial' } } },
    [`users/${otherUid}`]: { uid: otherUid, nome: 'Outra conta' },
    [`presence/${uid}`]: { online: true, lastSeen: Date.now() },
    [`publicAvailability/${uid}`]: { uid, online: true },
    [`publicProfiles/${uid}`]: { uid, id: uid, nome: 'Perfil antigo' },
    [`supportRequests/qa-protocol`]: { uid, type: 'problem', message: 'Teste', reference: 'QA000001', createdAt: 1, status: 'received' },
    [`userPrivate/${uid}/pushTokens/synthetic`]: { active: true },
  })
  const before = await login(email, password)
  const decoded = await auth.verifyIdToken(before, true)
  assert.equal((await direct(before, favorite, 'PUT', true)).status, 200)
  assert.ok([401, 403].includes((await direct(before, `users/${otherUid}`)).status))
  async function prepare(action, revision) {
    const operationId = randomUUID()
    const lock = serverDb.ref(`adminStagingOperations/moderation/${uid}`)
    await lock.set({ id: operationId, externalWrite: true, leaseUntil: Date.now() + 120_000,
      plan: { actorUid: operatorUid, request: { action, revision, operationId, confirmed: true } } })
    return { auth, database: serverDb, uid, action, revision, operationId, sessionCookie }
  }
  const suspension = await prepare('suspend', 0)
  await assert.rejects(applyStagingAccountAuth({ ...suspension, operationId: randomUUID() }), { code: 'admin_moderation_plan_required' })
  const regularCookie = await auth.createSessionCookie(before, { expiresIn: 60 * 60_000 })
  await assert.rejects(applyStagingAccountAuth({ ...suspension, sessionCookie: regularCookie }), { code: 'admin_operator_not_authorized' })
  assert.deepEqual(await applyStagingAccountAuth(suspension), { disabled: true })
  assert.deepEqual(await applyStagingAccountAuth(suspension), { disabled: true })
  await assert.rejects(auth.verifyIdToken(before, true), { code: 'auth/user-disabled' })
  assert.ok([401, 403].includes((await direct(before, favorite, 'PUT', true)).status))
  assert.ok([401, 403].includes((await direct(before, `users/${uid}`)).status))
  assert.ok([401, 403].includes((await direct(before, `presence/${uid}/online`, 'PUT', true)).status))
  assert.equal((await direct(before, `presence/${uid}`, 'PATCH', {
    online: false, lastSeen: Date.now(), updatedAt: Date.now(), local: null, latitude: null, longitude: null,
  })).status, 200)
  assert.equal((await direct(before, `publicAvailability/${uid}`, 'DELETE')).status, 200)
  assert.equal((await direct(before, `presence/${uid}`, 'DELETE')).status, 200)

  await serverDb.ref(`adminUserModeration/${uid}`).update({ status: 'suspended', suspensionSource: 'admin_staging', revision: 1 })
  const reactivation = await prepare('reactivate', 1)
  assert.deepEqual(await applyStagingAccountAuth(reactivation), { disabled: false })
  assert.deepEqual(await applyStagingAccountAuth(reactivation), { disabled: false })
  assert.ok([401, 403].includes((await direct(before, favorite, 'PUT', true)).status))
  const cutoff = (await serverDb.ref(guard).get()).val().validAfter
  assert.ok(cutoff > decoded.auth_time)
  await delay(Math.max(0, (cutoff + 1) * 1000 - Date.now()))
  assert.equal((await direct(await login(email, password), favorite, 'PUT', true)).status, 200)
  const newer = env.authenticatedContext(uid, { auth_time: cutoff }).database()
  await assertSucceeds(set(ref(newer, favorite), true))
  await assertFails(set(ref(newer, guard), { blocked: false, validAfter: 0 }))

  const restricted = workerDb()
  const spoof = workerDb(workerClaims, otherUid)
  const expired = workerDb({ ...workerClaims, adminStagingUntil: Date.now() - 1000 })
  const wrongProvider = workerDb({ ...workerClaims, firebase: { sign_in_provider: 'password' } })
  const audit = { adminUid: otherUid, adminRole: 'super_admin', action: 'user.suspend', targetType: 'moderation',
    targetId: uid, reason: 'Teste sintético', createdAt: Date.now(), fingerprint: 'test-digest', metadata: { state: 'pending' } }
  const auditPath = 'adminAuditLogs/staging-rule-test'
  for (const client of [spoof, expired, wrongProvider, newer]) await assertFails(set(ref(client, auditPath), audit))
  await assertSucceeds(set(ref(restricted, auditPath), audit))
  await assertSucceeds(set(ref(restricted, auditPath), { ...audit, metadata: { state: 'completed' } }))
  await assertFails(set(ref(restricted, auditPath), { ...audit, reason: 'Troca de auditoria' }))
  await assertFails(remove(ref(restricted, auditPath)))
  for (const path of [`users/${uid}`, 'users', `userPrivate/${uid}`, 'chats', 'usersChats', 'mensagens', 'commercialCheckoutAttempts']) {
    await assertFails(get(ref(restricted, path)))
  }
  await assertSucceeds(get(ref(restricted, `users/${uid}/nome`)))
  await assertSucceeds(get(ref(restricted, `users/${uid}/subscriptions/client`)))
  await assertFails(set(ref(restricted, `users/${uid}/subscriptions/client/status`), 'active'))
  await assertFails(set(ref(restricted, `admins/${otherUid}`), true))
  await assertFails(set(ref(restricted, guard), { blocked: false, validAfter: 0 }))
  await assertSucceeds(set(ref(restricted, `adminUserModeration/${uid}/revision`), 2))
  await assertSucceeds(set(ref(restricted, `publicProfiles/${uid}/perfilVerificado`), true))
  await assertFails(set(ref(restricted, `publicProfiles/${uid}/nome`), 'Nome indevido'))

  await assertSucceeds(set(ref(restricted, `stagingHomologationAccounts/${otherUid}`), true))
  await assertFails(remove(ref(restricted, `stagingHomologationAccounts/${otherUid}`)))
  await assertSucceeds(get(query(ref(restricted, 'stagingHomologationAccounts'), orderByKey(), limitToFirst(51))))
  await assertFails(get(ref(restricted, 'stagingHomologationAccounts')))
  await assertSucceeds(update(ref(restricted, 'supportRequests/qa-protocol'), { status: 'reviewed', triageStatus: 'answered' }))
  await assertFails(set(ref(restricted, 'supportRequests/qa-protocol/message'), 'Reescrita indevida'))
  await assertFails(remove(ref(restricted, 'supportRequests/qa-protocol')))
  const notice = { toUid: uid, tipo: 'support_reply', titulo: 'Resposta', mensagem: 'Teste', criadoEm: Date.now(), read: false }
  await assertSucceeds(set(ref(restricted, `notifications/${uid}/support_${'a'.repeat(64)}`), notice))
  await assertFails(set(ref(restricted, `notifications/${otherUid}/support_${'b'.repeat(64)}`), notice))
  await assertFails(get(ref(restricted, `notifications/${uid}`)))

  const epoch = Math.floor(Date.now() / 1000)
  const { token, expiresAt } = await createStagingRtdbToken(auth, { iat: epoch, exp: epoch + 3600 })
  const exchange = await fetch(`http://${authHost}/identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=fake`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(10_000),
    body: JSON.stringify({ token, returnSecureToken: true }),
  })
  assert.equal(exchange.status, 200)
  const actualToken = (await exchange.json()).idToken
  const actual = await auth.verifyIdToken(actualToken)
  assert.equal(actual.uid, ADMIN_STAGING_WORKER_UID)
  assert.equal(actual.adminStagingUntil, expiresAt)
  const workerRead = await direct(actualToken, 'supportRequests/qa-protocol/triageStatus')
  assert.equal(workerRead.status, 200)
  assert.equal(await workerRead.json(), 'answered')
  assert.ok([401, 403].includes((await direct(actualToken, `users/${uid}`)).status))

  console.log('Rules Staging: suspensão e reativação, token antigo, limpeza de presença, isolamento, auditoria, suporte, homologação e financeiro somente leitura aprovados.')
} finally {
  await env.cleanup()
  await deleteApp(app)
}
