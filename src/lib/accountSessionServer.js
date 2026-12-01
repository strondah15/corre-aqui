import { getFirebaseAdminAuth, getFirebaseAdminDatabase, isFirebaseAdminConfigured } from '@/lib/firebaseAdmin'
import { AccountRequestError } from './accountSupportServer'

export async function accountSession(request) {
  if (!isFirebaseAdminConfigured()) throw new AccountRequestError(503, 'account_service_unavailable')
  const header = request.headers.get('authorization') || ''
  if (!header.startsWith('Bearer ')) throw new AccountRequestError(401, 'account_auth_required')
  let identity
  try { identity = await getFirebaseAdminAuth().verifyIdToken(header.slice(7).trim(), true) } catch {
    throw new AccountRequestError(401, 'account_auth_required')
  }
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(identity?.uid || '')) throw new AccountRequestError(401, 'account_auth_required')
  return { database: getFirebaseAdminDatabase(), uid: identity.uid, authTime: Number(identity.auth_time || 0) * 1_000 }
}
