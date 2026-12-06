'use client'

import { useEffect, useRef, useState } from 'react'
import DiscoveryMap from './DiscoveryMap'
import { useSessionViewCache } from './SessionViewContext'
import { getCategoryById } from '@/constants/categories'
import { classifyOrderWork } from '@/lib/workModalities'
import { fetchAccountData } from '@/lib/accountClient'
import { auth, database } from '@/lib/firebase'
import { get } from '@/lib/firebaseDebug'
import { discoveryOrderMarker, DISCOVERY_RESULT_LIMIT, mapDiscoveryReference, scoreDiscoveryOrderSearch } from '@/lib/mapDiscovery'
import { normalizeProfessionalSearch } from '@/lib/professionalSearch'
import { openOrderPageQuery, readOpenOrderPage } from '@/lib/publicOrderFeed'

const NO_ROWS = []
const RESULT_CACHE_MS = 20_000

function cachedMapLocation(location) {
  if (!location) return undefined
  const { label, source, request, point } = location
  return { label, source, request, ...(point ? { point } : {}) }
}

function useDiscoveryProviders(uid, input, cache) {
  const key = input ? JSON.stringify(input) : ''
  const cacheKey = 'map-directory:' + uid + ':' + key
  const [retry, setRetry] = useState(0)
  const [state, setState] = useState(null)
  const active = useRef(null)
  const current = state?.key === cacheKey && state.retry === retry ? state : cache?.get(cacheKey)

  useEffect(() => {
    if (!uid || !key) return
    const controller = new AbortController()
    const request = { controller, key: cacheKey, busy: !cache?.get(cacheKey) }
    active.current = request
    if (request.busy) {
      fetchAccountData(uid, '/api/professional-search', {
        method: 'POST', body: JSON.parse(key), signal: controller.signal,
      }).then(({ data }) => {
        if (controller.signal.aborted) return
        cache?.set(cacheKey, data, RESULT_CACHE_MS)
        setState({ key: cacheKey, retry, ...data })
      }).catch((error) => {
        if (!controller.signal.aborted) setState({ key: cacheKey, retry, error: error.message })
      }).finally(() => { request.busy = false })
    }
    return () => controller.abort()
  }, [uid, key, cacheKey, cache, retry])

  function reload() {
    cache?.delete(cacheKey)
    setRetry((value) => value + 1)
  }

  async function more() {
    const request = active.current
    if (!current?.cursor || request?.key !== cacheKey || request.busy || request.controller.signal.aborted) return
    const { signal } = request.controller
    request.busy = true
    setState({ ...current, key: cacheKey, retry, loadingMore: true, error: '' })
    try {
      const { data } = await fetchAccountData(uid, '/api/professional-search', {
        method: 'POST', body: { ...JSON.parse(key), cursor: current.cursor }, signal,
      })
      if (signal.aborted) return
      const results = [...new Map([...current.results, ...data.results].map((entry) => [entry.uid, entry])).values()]
        .slice(0, DISCOVERY_RESULT_LIMIT)
      const next = { ...data, results }
      cache?.set(cacheKey, next, RESULT_CACHE_MS)
      setState({ key: cacheKey, retry, ...next })
    } catch (error) {
      if (!signal.aborted) setState({
        ...current, key: cacheKey, retry, loadingMore: false, error: error.message,
        ...(error.message === 'professional_search_cursor_expired' ? { cursor: null } : {}),
      })
    } finally {
      request.busy = false
    }
  }

  return { current, more, reload }
}

function useDiscoveryOrderPages(uid, firstCursor) {
  const scope = useRef(null)
  const [state, setState] = useState(null)
  const active = state?.uid === uid && state.firstCursor === firstCursor ? state : null
  const cursor = active ? active.cursor : firstCursor

  useEffect(() => {
    const request = { busy: false }
    scope.current = request
    return () => { scope.current = null }
  }, [uid, firstCursor])

  async function more() {
    const viewer = auth.currentUser
    const request = scope.current
    if (!cursor || !request || request.busy || viewer?.uid !== uid) return
    request.busy = true
    const previous = { uid, firstCursor, rows: active?.rows || NO_ROWS, cursor, loading: true, error: false }
    setState(previous)
    try {
      const snapshot = await get(openOrderPageQuery(database, cursor))
      if (scope.current !== request || auth.currentUser !== viewer) return
      const page = readOpenOrderPage(snapshot)
      const rows = [...previous.rows, ...page.orders].slice(-DISCOVERY_RESULT_LIMIT)
      setState({ uid, firstCursor, rows, cursor: page.older })
    } catch {
      if (scope.current === request && auth.currentUser === viewer) setState({ ...previous, loading: false, error: true })
    } finally {
      request.busy = false
    }
  }

  return { active, cursor, more }
}

export default function DiscoveryMapData({
  uid, kind, orders = NO_ROWS, orderCursor = '', orderPolicy, ordersLoading, ordersError,
  includeOrder, onClose, onOpenProfessional, onOpenOrder,
}) {
  const cache = useSessionViewCache()
  const locationKey = 'map-reference:' + kind + ':' + uid
  const searchKey = 'map-search:' + kind + ':' + uid
  const professionals = kind === 'professionals'
  const directoryControls = cache?.get('directory-controls:' + uid)
  const [location, setLocation] = useState(() => cachedMapLocation(cache?.get(locationKey)
    || (professionals ? cache?.get('directory-location:' + uid) : null)
  ))
  const [categoryId, setCategoryId] = useState('')
  const [modeFilter, setModeFilter] = useState(directoryControls?.modo === 'corre' ? 'corre' : 'profissional')
  const [search, setSearch] = useState(() => cache?.get(searchKey) || '')

  const providerInput = professionals && location?.request
    ? { view: 'map', mode: modeFilter, categoryId, query: search, location: location.request }
    : null
  const { current, more: moreProfessionals, reload } = useDiscoveryProviders(uid, providerInput, cache)
  const pages = useDiscoveryOrderPages(uid, professionals ? '' : orderCursor)
  const point = professionals
    ? mapDiscoveryReference(current?.reference || location?.point || location?.request?.point)
    : mapDiscoveryReference(location?.point || location?.request?.point || orderPolicy?.orderArea?.center)
  const label = location?.label || (!professionals && point ? 'Base de atuação' : '')
  const reference = point ? { ...point, label } : null
  const providers = current?.results || NO_ROWS
  const candidateOrders = [...new Map([...orders, ...(pages.active?.rows || NO_ROWS)].map((order) => [order.id, order])).values()]
  const orderTerms = professionals ? NO_ROWS : normalizeProfessionalSearch(search)
  const markers = professionals ? providers.flatMap((profile) => {
    const location = mapDiscoveryReference(profile.mapLocation)
    if (!location) return []
    return [{
      ...location,
      id: profile.uid,
      kind: 'professional',
      workMode: modeFilter,
      title: profile.nome,
      category: profile.matchedService?.title || profile.specialty,
      label: profile.mapLocation.label + (profile.coverage === 'unknown' ? ' · Cobertura a confirmar' : ''),
      distanceKm: profile.mapLocation.distanceKm,
    }]
  }) : candidateOrders.flatMap((order) => {
    if (includeOrder && !includeOrder(order, categoryId)) return []
    const marker = discoveryOrderMarker(order, { uid, reference, area: orderPolicy?.orderArea })
    if (!marker) return []
    const category = getCategoryById(marker.categoryId)
    const score = scoreDiscoveryOrderSearch(order, orderTerms, category)
    return score === null ? [] : [{
      marker: { ...marker, workMode: classifyOrderWork(order).mode, category: category?.label || marker.category }, score,
    }]
  }).sort((left, right) => right.score - left.score || left.marker.distanceKm - right.marker.distanceKm)
    .slice(0, DISCOVERY_RESULT_LIMIT).map(({ marker }) => marker)

  return <DiscoveryMap
    open
    uid={uid}
    kind={kind}
    reference={reference}
    location={location}
    onLocationChange={(value) => {
      setLocation(value)
      if (value) cache?.set(locationKey, cachedMapLocation(value), 10 * 60_000)
      else cache?.delete(locationKey)
    }}
    markers={markers}
    search={search}
    onSearchChange={(value) => {
      const next = value.trim().replace(/\s+/g, ' ').slice(0, 80)
      setSearch(next)
      if (next) cache?.set(searchKey, next, 10 * 60_000)
      else cache?.delete(searchKey)
    }}
    categoryId={categoryId}
    onCategoryChange={(value) => {
      setCategoryId(value)
      const workMode = getCategoryById(value)?.workMode
      if (professionals && workMode) setModeFilter(workMode)
    }}
    modeFilter={modeFilter}
    onModeFilterChange={professionals ? (mode) => {
      setModeFilter(mode)
      const workMode = getCategoryById(categoryId)?.workMode
      if (workMode && workMode !== mode) setCategoryId('')
    } : undefined}
    loading={professionals ? Boolean(providerInput && (!current || current.loadingMore)) : Boolean(ordersLoading || pages.active?.loading)}
    error={professionals ? (current?.error === 'work_address_required' ? 'Selecione um endereço com localização.' : current?.error ? 'Não foi possível carregar os profissionais da região.' : '') : (ordersError || (pages.active?.error ? 'Não foi possível carregar mais pedidos.' : ''))}
    hasMore={professionals ? Boolean(current?.cursor && providers.length < DISCOVERY_RESULT_LIMIT) : Boolean(reference && pages.cursor)}
    onLoadMore={professionals ? moreProfessionals : pages.more}
    onRetry={professionals ? reload : pages.active?.error ? pages.more : undefined}
    onSelect={(marker) => {
      if (auth.currentUser?.uid !== uid) return
      if (professionals) {
        const profile = providers.find((row) => row.uid === marker.id)
        if (profile) onOpenProfessional({ ...profile, directoryWorkMode: modeFilter }, location)
      } else {
        const order = candidateOrders.find((row) => row.id === marker.id)
        if (order) onOpenOrder(order)
      }
    }}
    onClose={onClose}
  />
}
