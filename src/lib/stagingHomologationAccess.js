import { assessFirebaseEnvironment } from './commercialRuntimeConfig.js'

export const STAGING_HOMOLOGATION_SOURCE = 'staging_homologation'
const STAGING_DATABASE = 'https://corre-aqui-staging-default-rtdb.firebaseio.com'
const UID = /^[A-Za-z0-9_-]{1,128}$/

function isStagingHomologationRuntime(env) {
  if (
    env.CORRE_AQUI_ENV !== 'staging'
    || env.VERCEL_ENV !== 'preview'
    || (env.VERCEL_TARGET_ENV && env.VERCEL_TARGET_ENV !== 'preview')
    || env.VERCEL_GIT_COMMIT_REF !== 'codex/staging/consolidated-2026-09-07'
    || env.VERCEL_PROJECT_ID !== 'prj_M3gKqNx4UkEzAEgL4pcyoYG5kTUB'
    || env.FIREBASE_AUTH_EMULATOR_HOST
    || env.FIREBASE_DATABASE_EMULATOR_HOST
  ) return false

  const firebase = assessFirebaseEnvironment(env, { requireExplicitAdminDatabase: true })
  return firebase.valid
    && firebase.adminProjectId === 'corre-aqui-staging'
    && firebase.clientProjectId === 'corre-aqui-staging'
    && firebase.adminDatabaseOrigin === STAGING_DATABASE
    && firebase.clientDatabaseOrigin === STAGING_DATABASE
}

export async function getStagingHomologationAccess(database, uid, env = process.env) {
  const staging = isStagingHomologationRuntime(env)
  if (!staging || typeof uid !== 'string' || !UID.test(uid)) {
    return { staging, allowed: false }
  }
  const snapshot = await database.ref(`stagingHomologationAccounts/${uid}`).get()
  return { staging, allowed: snapshot.val() === true }
}
