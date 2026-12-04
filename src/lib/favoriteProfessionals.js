export const FAVORITE_LIMIT = 40
export const isFavoriteId = (id) => typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id)

export function canFavorite(uid, target) {
  return isFavoriteId(uid) && isFavoriteId(target) && uid !== target
}

export function favoriteProfessionalIds(value, uid) {
  return Object.keys(value || {}).filter((id) => canFavorite(uid, id) && value[id] === true)
}

export function favoriteErrorMessage(error, fallback) {
  const code = String(error?.code || error?.message || '').toLowerCase().replaceAll(' ', '_')
  if (code === 'permission_denied' || code === 'database/permission-denied') return 'Sua conta não tem permissão para acessar os favoritos.'
  if (['offline', 'disconnected', 'network_error', 'network-error', 'auth/network-request-failed'].includes(code)) {
    return 'Você está sem conexão. Reconecte-se e tente novamente.'
  }
  return fallback
}

export const emptyFavorites = { ids: [], loading: true, readError: '', pending: null, mutationError: null }

export function createFavoriteSession({ uid, isCurrent, listen, transact, isOnline = () => true }) {
  const listeners = new Set()
  let state = emptyFavorites
  let stop
  let subscription = 0
  let snapshots = 0

  function publish(changes) {
    state = { ...state, ...changes }
    listeners.forEach((notify) => notify())
  }

  function subscribe(notify) {
    listeners.add(notify)
    if (listeners.size === 1 && isCurrent()) {
      const generation = ++subscription
      stop = listen((value) => {
        if (generation !== subscription || !isCurrent()) return
        snapshots += 1
        publish({ ids: favoriteProfessionalIds(value, uid), loading: false, readError: '' })
      }, (error) => {
        if (generation !== subscription || !isCurrent()) return
        publish({ loading: false, readError: favoriteErrorMessage(error, 'Não foi possível carregar os favoritos.') })
      })
    }
    return () => {
      listeners.delete(notify)
      if (listeners.size) return
      subscription += 1
      stop?.()
      stop = null
      state = { ...state, loading: true, readError: '', mutationError: null }
    }
  }

  async function change(target, saved) {
    if (!isCurrent() || !canFavorite(uid, target) || state.loading || state.readError || state.pending) return
    const pending = { target, saved }
    publish({ pending, mutationError: null })
    const snapshotsAtStart = snapshots
    let limitReached = false

    try {
      if (!isOnline()) throw new Error('offline')
      const result = await transact((value) => {
        if (!isCurrent()) return undefined
        const next = { ...value }
        limitReached = saved && next[target] !== true && favoriteProfessionalIds(next, uid).length >= FAVORITE_LIMIT
        if (limitReached) return undefined
        if (saved) return { ...next, [target]: true }
        delete next[target]
        return next
      })
      if (!isCurrent()) return
      if (!result.committed) {
        const message = limitReached
          ? `Você chegou ao limite de ${FAVORITE_LIMIT} favoritos. Remova um perfil antes de adicionar outro.`
          : 'Não foi possível atualizar este favorito. Tente novamente.'
        publish({ pending: null, mutationError: { target, message } })
        return
      }
      const ids = snapshots === snapshotsAtStart ? favoriteProfessionalIds(result.snapshot.val(), uid) : state.ids
      publish({ ids, pending: null })
    } catch (error) {
      if (!isCurrent()) return
      const message = favoriteErrorMessage(error, 'Não foi possível atualizar este favorito. Tente novamente.')
      publish({ pending: null, mutationError: { target, message } })
    }
  }

  return { subscribe, getSnapshot: () => isCurrent() ? state : emptyFavorites, change }
}
