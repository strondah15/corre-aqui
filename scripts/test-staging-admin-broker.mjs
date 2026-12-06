import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  createStagingRtdbToken, isApprovedStagingAdminIdentity, isStagingAdminBrokerRuntime,
  STAGING_ADMIN_BROKER_URL, STAGING_ADMIN_RTD_WORKER_UID, STAGING_ADMIN_PROJECT,
} from '../src/lib/stagingAdminBroker.js'

const now = Date.now()
const epoch = Math.floor(now / 1000)
const token = {
  iss: 'https://accounts.google.com', aud: STAGING_ADMIN_BROKER_URL,
  sub: '102431741567986608758', email: 'corre-aqui-admin-staging@corre-aqui-staging.iam.gserviceaccount.com',
  email_verified: true, iat: epoch, exp: epoch + 3600,
}

describe('Mediador administrativo de Staging', () => {
  it('aceita apenas o runtime e o endereço do aplicativo de homologação', () => {
    const env = {
      VERCEL_ENV: 'preview', VERCEL_TARGET_ENV: 'preview', VERCEL_PROJECT_ID: 'prj_M3gKqNx4UkEzAEgL4pcyoYG5kTUB',
      VERCEL_GIT_COMMIT_REF: 'codex/staging/consolidated-2026-09-07', CORRE_AQUI_ENV: 'staging',
    }
    const stage = { configured: true, projectId: STAGING_ADMIN_PROJECT, databaseOrigin: 'https://corre-aqui-staging-default-rtdb.firebaseio.com' }
    assert.equal(isStagingAdminBrokerRuntime(env, stage, STAGING_ADMIN_BROKER_URL), true)
    assert.equal(isStagingAdminBrokerRuntime({ ...env, VERCEL_ENV: 'production' }, stage, STAGING_ADMIN_BROKER_URL), false)
    assert.equal(isStagingAdminBrokerRuntime({ ...env, VERCEL_GIT_COMMIT_REF: 'outra-branch' }, stage, STAGING_ADMIN_BROKER_URL), false)
    assert.equal(isStagingAdminBrokerRuntime(env, { ...stage, projectId: 'corre-aqui-3f9ec' }, STAGING_ADMIN_BROKER_URL), false)
    assert.equal(isStagingAdminBrokerRuntime(env, stage, 'https://example.invalid/api/internal/staging-admin'), false)
  })

  it('rejeita outro principal, outra audiência e credenciais antigas', () => {
    assert.equal(isApprovedStagingAdminIdentity(token, now), true)
    for (const changed of [
      { sub: '102431741567986608759' }, { aud: 'https://example.invalid' }, { email_verified: false },
      { iat: epoch - 301 }, { exp: epoch }, { email: 'other@example.invalid' },
    ]) assert.equal(isApprovedStagingAdminIdentity({ ...token, ...changed }, now), false)
  })

  it('emite apenas o UID e a permissão limitada do RTDB, com vencimento curto', async () => {
    let recorded
    const auth = { createCustomToken: async (uid, claims) => { recorded = { uid, claims }; return 'test-synthetic' } }
    const granted = await createStagingRtdbToken(auth, token, now)
    assert.equal(recorded.uid, STAGING_ADMIN_RTD_WORKER_UID)
    assert.deepEqual(recorded.claims, { adminStagingRtdb: true, adminStagingUntil: granted.expiresAt })
    assert.equal(granted.expiresAt, now + 4 * 60_000)
    await assert.rejects(createStagingRtdbToken(auth, { ...token, iat: epoch - 295 }, now), { code: 'admin_workload_token_expires' })
  })
})
