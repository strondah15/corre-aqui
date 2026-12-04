import { isWorkIdentity } from './professionalAvailabilityServer.js'
import { syncProfessionalSearchSourceWrite } from './professionalSearchIndexPublisher.js'

const STAGING_PROJECT = 'corre-aqui-staging'
const STAGING_INSTANCE = 'corre-aqui-staging-default-rtdb'
const STAGING_REGION = 'us-central1'
const DEMO_PROJECT = 'demo-corre-aqui-search'
const sources = {
  searchProfileWritten: '/publicProfiles/{uid}',
  searchServiceWritten: '/professionalServices/{uid}',
  searchLegacyPortfolioWritten: '/publicPortfolio/{uid}',
  searchAreaWritten: '/professionalWorkPreferences/{uid}',
  searchPortfolioVersionWritten: '/users/{uid}/portfolioSchemaVersion',
}

function scopeOf(database) {
  const { projectId, databaseURL } = database.app.options
  const url = new URL(databaseURL)
  const emulatorHost = process.env.FIREBASE_DATABASE_EMULATOR_HOST || ''
  if (projectId === DEMO_PROJECT && /^(?:localhost|127\.0\.0\.1):\d+$/.test(emulatorHost) && url.protocol === 'http:'
    && url.host === emulatorHost && url.searchParams.get('ns') === DEMO_PROJECT) {
    return { instance: DEMO_PROJECT, host: url.host }
  }
  if (projectId === STAGING_PROJECT && !emulatorHost && url.origin === 'https://' + STAGING_INSTANCE + '.firebaseio.com'
    && url.pathname === '/' && !url.search && !url.hash && !url.username && !url.password) {
    return { instance: STAGING_INSTANCE, host: url.host }
  }
  throw new Error('professional_search_worker_scope_invalid')
}

// Pass the official Cloud Functions for Firebase onValueWritten registrar when provisioning the worker.
export function createProfessionalSearchIndexWorker({ database, onValueWritten, region }) {
  const { instance, host } = scopeOf(database)
  if (typeof onValueWritten !== 'function' || region !== STAGING_REGION) throw new Error('professional_search_worker_invalid')
  return Object.fromEntries(Object.entries(sources).map(([name, ref]) => [name, onValueWritten({ ref, instance, region, retry: true }, async (event) => {
    const uid = event.params?.uid
    if (event.instance !== instance || event.firebaseDatabaseHost !== host || !isWorkIdentity(uid) || typeof event.ref !== 'string'
      || '/' + event.ref.replace(/^\//, '') !== ref.replace('{uid}', uid)) return { ignored: true, reason: 'event_scope_invalid' }
    return syncProfessionalSearchSourceWrite({ database, path: event.ref })
  })]))
}
