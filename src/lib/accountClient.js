'use client'

import { auth, database } from '@/lib/firebase'
import { get, ref, serverTimestamp, update } from '@/lib/firebaseDebug'
import { buildAccountPreferenceUpdates } from './accountPreferences'

function ownedSession(uid) {
  const user = auth.currentUser
  if (!user || user.uid !== uid) throw new Error('account_auth_required')
  return user
}

export async function fetchAccountData(uid, path, { method = 'GET', body, signal, refresh = false } = {}) {
  const user = ownedSession(uid)
  const token = await user.getIdToken(refresh)
  if (auth.currentUser !== user) throw new Error('account_auth_required')
  const result = await fetch(path, {
    method, signal, cache: 'no-store',
    headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  })
  const data = await result.json().catch(() => null)
  if (auth.currentUser !== user) throw new Error('account_auth_required')
  if (!result.ok || !data) throw new Error(data?.code || 'account_service_unavailable')
  return data
}

export async function saveAccountPreference(uid, setting, value) {
  const user = ownedSession(uid)
  const hasPublicEffect = ['agendaAberta', 'profileVisible', 'showOnlineStatus', 'allowPublicContact'].includes(setting)
  const needsAccount = ['profileVisible', 'showOnlineStatus', 'allowPublicContact', 'sharePhoneDuringActiveJob'].includes(setting)
  const [account, publicProfile] = await Promise.all([
    needsAccount ? get(ref(database, `users/${uid}`)).then((snap) => snap.val() || {}) : {},
    hasPublicEffect ? get(ref(database, `publicProfiles/${uid}`)).then((snap) => snap.val()) : null,
  ])
  if (auth.currentUser !== user) throw new Error('account_auth_required')
  const updates = buildAccountPreferenceUpdates({ uid, account, publicProfile, setting, value, timestamp: serverTimestamp() })
  await update(ref(database), updates)
  if (auth.currentUser !== user) throw new Error('account_auth_required')
}
