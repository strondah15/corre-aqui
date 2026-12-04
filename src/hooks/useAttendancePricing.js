'use client'

import { useEffect, useMemo, useState } from 'react'
import { auth, database } from '@/lib/firebase'
import { onValue, ref } from '@/lib/firebaseDebug'
import { isNegotiableAttendance } from '@/lib/attendancePricing'
import { requestAttendancePricing } from '@/lib/attendancePricingClient'

const EMPTY = Object.freeze([])
const EMPTY_FEED = Object.freeze({})
const ATTENDANCE_ID = /^[A-Za-z0-9_-]{1,128}$/

export function useActiveAttendancePricing(uid, orders, requests) {
  const [feed, setFeed] = useState(null)
  const ownedOrders = useMemo(() => uid ? orders.filter((order) =>
    [order.criador?.id, order.criador?.uid, order.aceite?.id, order.aceite?.uid].includes(uid)) : EMPTY, [orders, uid])
  const ownedRequests = useMemo(() => uid ? requests.filter((request) =>
    request.clienteId === uid || request.profissionalId === uid) : EMPTY, [requests, uid])
  const activeKeys = useMemo(() => {
    const paths = new Set()
    for (const [records, kind, root] of [[ownedOrders, 'pedido', 'pedidos'], [ownedRequests, 'privateRequest', 'privateRequests']]) {
      for (const record of records) {
        if (typeof record.id === 'string' && ATTENDANCE_ID.test(record.id) && isNegotiableAttendance(record, kind)) {
          paths.add(`${root}/${record.id}`)
        }
      }
    }
    return [...paths].sort().join(',')
  }, [ownedOrders, ownedRequests])
  const scope = `${uid}:${activeKeys}`

  useEffect(() => {
    if (!uid || !activeKeys) return undefined
    let active = true
    const subscriptions = activeKeys.split(',').map((path) => onValue(
      ref(database, `${path}/atendimento/negociacao`),
      (snapshot) => {
        if (!active || auth.currentUser?.uid !== uid) return
        setFeed((current) => ({
          scope,
          records: { ...(current?.scope === scope ? current.records : {}), [path]: snapshot.val() },
        }))
      },
      () => {},
    ))
    return () => {
      active = false
      subscriptions.forEach((unsubscribe) => unsubscribe())
    }
  }, [activeKeys, scope, uid])

  const updates = feed?.scope === scope ? feed.records : EMPTY_FEED
  return useMemo(() => {
    function apply(records, root) {
      return records.map((record) => {
        const negotiation = updates[`${root}/${record.id}`]
        if (!negotiation || negotiation.revisao <= (record.atendimento?.negociacao?.revisao ?? -1)) return record
        return { ...record, atendimento: { ...record.atendimento, negociacao: negotiation } }
      })
    }
    return { orders: apply(ownedOrders, 'pedidos'), requests: apply(ownedRequests, 'privateRequests') }
  }, [ownedOrders, ownedRequests, updates])
}

export function useAttendanceEarnings(uid, { enabled, revision = '' }) {
  const [result, setResult] = useState(null)
  const [reload, setReload] = useState(0)
  useEffect(() => {
    if (!enabled || !uid) return undefined
    let active = true
    let controller
    let timer
    function refresh() {
      window.clearTimeout(timer)
      timer = window.setTimeout(async () => {
        controller?.abort()
        const current = new AbortController()
        controller = current
        try {
          const response = await requestAttendancePricing('/api/atendimentos/ganhos', uid, { signal: current.signal })
          if (active && !current.signal.aborted) setResult({ uid, rows: response.rows, error: '' })
        } catch (error) {
          if (active && !current.signal.aborted) setResult({ uid, rows: EMPTY, error: error.message })
        }
      }, 150)
    }
    refresh()
    window.addEventListener('focus', refresh)
    window.addEventListener('online', refresh)
    return () => {
      active = false
      controller?.abort()
      window.clearTimeout(timer)
      window.removeEventListener('focus', refresh)
      window.removeEventListener('online', refresh)
    }
  }, [enabled, reload, revision, uid])

  const current = enabled && result?.uid === uid ? result : null
  return {
    rows: current?.rows || EMPTY,
    error: current?.error || '',
    loading: enabled && !current,
    retry: () => setReload((value) => value + 1),
  }
}
