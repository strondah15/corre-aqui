import { randomUUID } from 'node:crypto'

export const STAGING_ADMIN_PROJECT = 'corre-aqui-staging'
export const STAGING_ADMIN_RTD_WORKER_UID = 'corre-aqui-admin-staging-rtdb'
export const STAGING_ADMIN_BROKER_URL = 'https://corre-aqui-git-codex-stagingc-155cef-rgstrondahh-2784s-projects.vercel.app/api/internal/staging-admin'
const SERVICE_ACCOUNT_EMAIL = 'corre-aqui-admin-staging@corre-aqui-staging.iam.gserviceaccount.com'
const SERVICE_ACCOUNT_SUBJECT = '102431741567986608758'
const STAGING_APP_PROJECT = 'prj_M3gKqNx4UkEzAEgL4pcyoYG5kTUB'
const STAGING_APP_BRANCH = 'codex/staging/consolidated-2026-09-07'
const STAGING_DATABASE = 'https://corre-aqui-staging-default-rtdb.firebaseio.com'
const MAX_ISSUER_AGE_MS = 5 * 60_000
const PROTECTED_ROLES = new Set(['super_admin', 'admin', 'moderator', 'support', 'viewer'])

export class StagingAdminBrokerError extends Error {
  constructor(status, code) {
    super(code)
    this.status = status
    this.code = code
  }
}

export function isStagingAdminBrokerRuntime(env, status, url) {
  return url === STAGING_ADMIN_BROKER_URL
    && env.VERCEL_ENV === 'preview' && (!env.VERCEL_TARGET_ENV || env.VERCEL_TARGET_ENV === 'preview')
    && env.VERCEL_PROJECT_ID === STAGING_APP_PROJECT && env.VERCEL_GIT_COMMIT_REF === STAGING_APP_BRANCH
    && env.CORRE_AQUI_ENV === 'staging' && !env.FIREBASE_AUTH_EMULATOR_HOST && !env.FIREBASE_DATABASE_EMULATOR_HOST
    && status.configured === true && status.projectId === STAGING_ADMIN_PROJECT && status.databaseOrigin === STAGING_DATABASE
}

export function isApprovedStagingAdminIdentity(payload, now = Date.now()) {
  return !!payload && ['accounts.google.com', 'https://accounts.google.com'].includes(payload.iss)
    && payload.aud === STAGING_ADMIN_BROKER_URL && payload.sub === SERVICE_ACCOUNT_SUBJECT
    && payload.email === SERVICE_ACCOUNT_EMAIL && payload.email_verified === true
    && Number.isInteger(payload.iat) && Number.isInteger(payload.exp)
    && payload.iat * 1000 > now - MAX_ISSUER_AGE_MS && payload.iat * 1000 <= now + 10_000
    && payload.exp * 1000 > now
}

export async function createStagingRtdbToken(auth, payload, now = Date.now()) {
  const expiresAt = Math.min(payload.exp * 1000, payload.iat * 1000 + MAX_ISSUER_AGE_MS, now + 4 * 60_000)
  if (expiresAt <= now + 30_000) throw new StagingAdminBrokerError(401, 'admin_workload_token_expires')
  const token = await auth.createCustomToken(STAGING_ADMIN_RTD_WORKER_UID, {
    adminStagingRtdb: true,
    adminStagingUntil: expiresAt,
  })
  return { token, expiresAt }
}

export async function applyStagingAccountAuth({ auth, database, uid, operationId, revision, action, sessionCookie, now = Date.now }) {
  let actor
  try { actor = await auth.verifySessionCookie(sessionCookie, true) }
  catch { throw new StagingAdminBrokerError(401, 'admin_operator_session_required') }
  if (actor.admin !== true || actor.role !== 'super_admin' || actor.uid === uid || uid === STAGING_ADMIN_RTD_WORKER_UID) {
    throw new StagingAdminBrokerError(403, 'admin_operator_not_authorized')
  }
  const moderation = database.ref(`adminUserModeration/${uid}`)
  const guard = moderation.child('sessionGuard')
  const [operator, target, lock, record, staff] = await Promise.all([
    auth.getUser(actor.uid), auth.getUser(uid),
    database.ref(`adminStagingOperations/moderation/${uid}`).get(),
    moderation.get(), database.ref(`admins/${uid}`).get(),
  ])
  if (operator.disabled || operator.customClaims?.admin !== true || operator.customClaims?.role !== 'super_admin'
    || target.customClaims?.admin === true || PROTECTED_ROLES.has(target.customClaims?.role) || staff.val() === true) {
    throw new StagingAdminBrokerError(403, 'admin_target_protected')
  }
  const lease = lock.val()
  const profile = record.val() || {}
  const plan = lease?.plan
  if (lease?.externalWrite !== true || lease.id !== operationId || lease.leaseUntil < now() + 20_000
    || plan?.actorUid !== actor.uid || plan.request?.action !== action || plan.request?.operationId !== operationId
    || plan.request?.revision !== revision || plan.request?.confirmed !== true || Number(profile.revision || 0) !== revision) {
    throw new StagingAdminBrokerError(409, 'admin_moderation_plan_required')
  }
  const shouldDisable = action === 'suspend'
  const currentGuard = profile.sessionGuard
  if (!shouldDisable && profile.suspensionSource !== 'admin_staging') {
    throw new StagingAdminBrokerError(409, 'admin_suspension_not_managed')
  }
  if (currentGuard?.operationId === operationId && currentGuard.blocked === shouldDisable && target.disabled === shouldDisable
    && currentGuard.authConfirmed === true) return { disabled: shouldDisable }
  if (shouldDisable && target.disabled && currentGuard?.operationId !== operationId) {
    throw new StagingAdminBrokerError(409, 'admin_account_already_disabled')
  }

  // Keep client access closed before touching Auth and while reactivation is pending.
  const attemptId = randomUUID()
  const startedAt = now()
  const reservation = await guard.transaction((current) => {
    if (current?.authLeaseUntil > startedAt) return undefined
    const validAfter = Math.max(Number(current?.validAfter) || 0, Math.floor(startedAt / 1000) + 1)
    return { operationId, blocked: true, validAfter, authConfirmed: false, attemptId, authLeaseUntil: startedAt + 25_000 }
  })
  if (!reservation.committed) throw new StagingAdminBrokerError(409, 'admin_auth_operation_pending')
  const validAfter = reservation.snapshot.val().validAfter
  if (shouldDisable && !target.disabled) await auth.updateUser(uid, { disabled: true })
  await auth.revokeRefreshTokens(uid)
  if (!shouldDisable && target.disabled) await auth.updateUser(uid, { disabled: false })
  const saved = await auth.getUser(uid)
  if (saved.disabled !== shouldDisable) throw new StagingAdminBrokerError(503, 'admin_auth_state_unconfirmed')
  const revokedAt = Date.parse(saved.tokensValidAfterTime || '')
  const cutoff = Math.max(validAfter, Number.isFinite(revokedAt) ? Math.ceil(revokedAt / 1000) : 0)
  const completed = await guard.transaction((current) => {
    if (current === null) return null
    if (current.attemptId !== attemptId) return undefined
    return { operationId, blocked: shouldDisable, validAfter: cutoff, authConfirmed: true }
  })
  if (!completed.committed || completed.snapshot.val()?.authConfirmed !== true) {
    throw new StagingAdminBrokerError(503, 'admin_guard_state_unconfirmed')
  }
  return { disabled: shouldDisable }
}
