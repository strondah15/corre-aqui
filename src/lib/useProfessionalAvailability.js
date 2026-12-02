'use client'

import { useEffect, useRef, useState } from 'react'
import { fetchAccountData } from './accountClient'

export function useProfessionalAvailability(uid, ids) {
  const key = [...new Set(ids.filter((id) => typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id)))].join(',')
  const cache = useRef({ uid: '', entries: new Map() })
  const [state, setState] = useState(null)
  const [retry, setRetry] = useState(0)

  useEffect(() => {
    if (!uid || !key) return
    const controller = new AbortController()
    if (cache.current.uid !== uid) cache.current = { uid, entries: new Map() }
    const entries = cache.current.entries
    const ids = key.split(',')
    const now = Date.now()
    const missing = ids.filter((id) => (entries.get(id)?.expires || 0) <= now)
    const batches = []
    for (let index = 0; index < missing.length; index += 20) batches.push(missing.slice(index, index + 20))
    Promise.all(batches.map((batch) => fetchAccountData(uid, '/api/professional-availability?ids=' + encodeURIComponent(batch.join(',')), {
      signal: controller.signal,
    }))).then((results) => {
      if (controller.signal.aborted) return
      const expires = Date.now() + 60_000
      for (const { data } of results) {
        for (const [id, value] of Object.entries(data)) entries.set(id, { value, expires })
      }
      setState({ uid, key, data: Object.fromEntries(ids.map((id) => [id, entries.get(id)?.value ?? null])) })
    }).catch(() => {
      if (!controller.signal.aborted) setState({ uid, key, error: true })
    })
    return () => controller.abort()
  }, [uid, key, retry])

  const current = state?.uid === uid && state?.key === key ? state : null
  return {
    data: current?.data || {},
    error: current?.error === true,
    loading: Boolean(uid && key && !current),
    reload: () => { setState(null); cache.current.entries.clear(); setRetry((previous) => previous + 1) },
  }
}
