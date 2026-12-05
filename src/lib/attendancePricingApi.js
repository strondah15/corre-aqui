import { NextResponse } from 'next/server'
import { getFirebaseAdminAuth, getFirebaseAdminDatabase, isFirebaseAdminConfigured } from '@/lib/firebaseAdmin'
import { AttendanceNegotiationError } from '@/lib/attendanceNegotiationServer'

export async function authenticateAttendancePricing(request) {
  const token = /^Bearer (\S+)$/.exec(request.headers.get('authorization') || '')?.[1]
  if (!token) throw new AttendanceNegotiationError('missing_auth_token', 401)
  if (!isFirebaseAdminConfigured()) throw new AttendanceNegotiationError('firebase_admin_not_configured', 503)

  const identity = await getFirebaseAdminAuth().verifyIdToken(token, true).catch(() => null)
  if (!identity?.uid) throw new AttendanceNegotiationError('invalid_auth_token', 401)
  return { uid: identity.uid, database: getFirebaseAdminDatabase() }
}

export function attendancePricingResponse(body, status = 200) {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } })
}

export function attendancePricingError(responseError) {
  if (responseError instanceof AttendanceNegotiationError) {
    return attendancePricingResponse({ ok: false, error: responseError.code }, responseError.status)
  }
  console.error('[attendance-pricing] storage_unavailable')
  return attendancePricingResponse({ ok: false, error: 'attendance_pricing_unavailable' }, 503)
}
