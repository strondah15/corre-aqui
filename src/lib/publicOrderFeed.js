'use client'

import { useEffect, useState } from 'react'
import { endAt, endBefore, startAt } from 'firebase/database'
import { limitToLast, orderByChild, query, ref } from './firebaseDebug'
import { fetchAccountData } from './accountClient'
import { ATENDIMENTO_STATUS } from './atendimento'
import { normalizePublicRequest } from './publicRequests'

const PUBLIC_ORDER_PAGE_SIZE = 60

export function openOrderPageQuery(database, cursor) {
  return query(ref(database, 'publicRequests'), orderByChild('status'), startAt(ATENDIMENTO_STATUS.ABERTO),
    cursor ? endBefore(ATENDIMENTO_STATUS.ABERTO, cursor) : endAt(ATENDIMENTO_STATUS.ABERTO), limitToLast(PUBLIC_ORDER_PAGE_SIZE + 1))
}

export function readOpenOrderPage(snapshot) {
  const entries = []
  snapshot.forEach((child) => { entries.push([child.key, child.val()]) })
  const page = entries.slice(-PUBLIC_ORDER_PAGE_SIZE)
  return {
    orders: page.map(([id, value]) => normalizePublicRequest(id, value)),
    older: entries.length > PUBLIC_ORDER_PAGE_SIZE ? page[0][0] : '',
  }
}

export function useOwnOrderPolicy(uid, enabled = true) {
  const [policy, setPolicy] = useState(null)
  useEffect(() => {
    setPolicy(null)
    if (!uid || !enabled) return
    const controller = new AbortController()
    fetchAccountData(uid, '/api/account/work-preferences?use=orders', { signal: controller.signal })
      .then(({ data }) => { if (!controller.signal.aborted) setPolicy({ uid, data }) })
      .catch(() => { if (!controller.signal.aborted) setPolicy(null) })
    return () => controller.abort()
  }, [uid, enabled])
  return enabled && policy?.uid === uid ? policy.data : null
}
