'use client'

import { auth } from '@/lib/firebase'

export async function requestAttendancePricing(path, uid, { command, signal } = {}) {
  const user = auth.currentUser
  function checkSession() {
    if (!uid || user?.uid !== uid || auth.currentUser !== user) throw new Error('invalid_auth_token')
  }

  checkSession()
  const token = await user.getIdToken().catch(() => { throw new Error('invalid_auth_token') })
  checkSession()
  const response = await fetch(path, {
    method: command ? 'POST' : 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      ...(command ? { 'Content-Type': 'application/json' } : {}),
    },
    body: command ? JSON.stringify(command) : undefined,
    cache: 'no-store',
    signal,
  })
  const result = await response.json().catch(() => null)
  checkSession()
  if (!response.ok || result?.ok !== true) throw new Error(result?.error || 'attendance_pricing_unavailable')
  return result
}
