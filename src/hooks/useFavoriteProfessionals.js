'use client'

import { useSyncExternalStore } from 'react'
import { onValue, ref, runTransaction } from 'firebase/database'
import { auth, database } from '@/lib/firebase'
import { canFavorite, createFavoriteSession, emptyFavorites, isFavoriteId } from '@/lib/favoriteProfessionals'

const sessions = new WeakMap()
const getEmptySnapshot = () => emptyFavorites
const inactiveSession = {
  subscribe: () => () => {},
  getSnapshot: getEmptySnapshot,
  change: async () => {},
}

function favoriteSession(user) {
  if (!user) return inactiveSession
  if (sessions.has(user)) return sessions.get(user)

  const favorites = ref(database, `users/${user.uid}/settings/favoriteProfessionals`)
  const session = createFavoriteSession({
    uid: user.uid,
    isCurrent: () => auth.currentUser === user,
    listen: (onData, onError) => onValue(favorites, (snapshot) => onData(snapshot.val()), onError),
    transact: (update) => runTransaction(favorites, update, { applyLocally: false }),
    isOnline: () => typeof navigator === 'undefined' || navigator.onLine !== false,
  })
  sessions.set(user, session)
  return session
}

export function useFavoriteProfessionals(uid) {
  const current = auth.currentUser
  const user = isFavoriteId(uid) && current?.uid === uid ? current : null
  const session = favoriteSession(user)
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot, getEmptySnapshot)
  return { ...state, user, change: session.change }
}

export function useFavoriteProfile(uid, target) {
  const eligible = canFavorite(uid, target)
  const state = useFavoriteProfessionals(eligible ? uid : '')
  const busy = Boolean(state.pending && state.pending.target === target)
  const saved = busy ? state.pending.saved : state.ids.includes(target)
  return {
    saved,
    busy,
    disabled: !state.user || state.loading || Boolean(state.readError || state.pending),
    error: state.readError || (state.mutationError?.target === target ? state.mutationError?.message : '') || '',
    toggle: () => state.change(target, !saved),
  }
}
