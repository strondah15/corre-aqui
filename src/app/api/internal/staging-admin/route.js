import { OAuth2Client } from 'google-auth-library'
import { getFirebaseAdminAuth, getFirebaseAdminConfigurationStatus, getFirebaseAdminDatabase } from '@/lib/firebaseAdmin'
import {
  applyStagingAccountAuth,
  createStagingRtdbToken,
  isApprovedStagingAdminIdentity,
  isStagingAdminBrokerRuntime,
  STAGING_ADMIN_BROKER_URL,
  StagingAdminBrokerError,
} from '@/lib/stagingAdminBroker'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 20

const identity = new OAuth2Client()
const headers = { 'Cache-Control': 'no-store' }

export async function POST(request) {
  if (!isStagingAdminBrokerRuntime(process.env, getFirebaseAdminConfigurationStatus(), request.url)) {
    return Response.json({ error: 'admin_staging_unavailable' }, { status: 404, headers })
  }
  const bearer = request.headers.get('authorization') || ''
  const workload = bearer.startsWith('Bearer ') ? bearer.slice(7) : ''
  if (workload.length > 4500 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/u.test(workload)) {
    return Response.json({ error: 'admin_workload_identity_required' }, { status: 401, headers })
  }
  let jwt
  try {
    jwt = (await identity.verifyIdToken({ idToken: workload, audience: STAGING_ADMIN_BROKER_URL })).getPayload()
  } catch {
    return Response.json({ error: 'admin_workload_identity_invalid' }, { status: 401, headers })
  }
  if (!isApprovedStagingAdminIdentity(jwt)) return Response.json({ error: 'admin_workload_identity_invalid' }, { status: 401, headers })
  try {
    const raw = await request.text()
    const input = raw.length <= 18_000 ? JSON.parse(raw) : null
    const auth = getFirebaseAdminAuth()
    if (input?.operation === 'rtdb-token' && Object.keys(input).length === 1) {
      return Response.json(await createStagingRtdbToken(auth, jwt), { headers })
    }
    if (input?.operation === 'account-auth' && ['suspend', 'reactivate'].includes(input.action)
      && typeof input.uid === 'string' && /^[A-Za-z0-9_-]{1,128}$/u.test(input.uid)
      && typeof input.operationId === 'string' && /^[0-9a-f-]{36}$/u.test(input.operationId)
      && Number.isSafeInteger(input.revision) && input.revision >= 0
      && typeof input.sessionCookie === 'string' && input.sessionCookie.length >= 100 && input.sessionCookie.length <= 16_000
      && Object.keys(input).length === 6) {
      const data = await applyStagingAccountAuth({ ...input, auth, database: getFirebaseAdminDatabase() })
      return Response.json(data, { headers })
    }
    return Response.json({ error: 'admin_broker_input_invalid' }, { status: 400, headers })
  } catch (error) {
    if (error instanceof StagingAdminBrokerError) return Response.json({ error: error.code }, { status: error.status, headers })
    if (error instanceof SyntaxError) return Response.json({ error: 'admin_broker_input_invalid' }, { status: 400, headers })
    console.warn('[admin-staging-broker]', 'provider_operation_failed')
    return Response.json({ error: 'admin_broker_unavailable' }, { status: 503, headers })
  }
}
