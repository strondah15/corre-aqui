'use client'

import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { AccountIcon } from '@/components/AccountNavigation'
import { useSessionViewCache } from '@/components/SessionViewContext'
import { ListPanelSkeleton } from '@/components/LoadingSkeletons'
import { fetchAccountData } from '@/lib/accountClient'
import { auth } from '@/lib/firebase'
import {
  CLIENT_ORDER_TABS, clientOrderKey, clientOrderMatches, clientOrderStatusView, clientOrderSummary,
  mergeClientOrderSummaries,
} from '@/lib/clientOrderHistory'

const NO_ORDERS = []
const HISTORY_PATH = '/api/pedidos/history'
const VIEW_TTL = 10 * 60_000
const DATA_TTL = 2 * 60_000
const actionClass = 'inline-flex min-h-11 items-center gap-2 rounded-lg px-2 text-left text-sm font-bold text-blue-800 hover:bg-blue-50 focus-visible:outline-2 focus-visible:outline-blue-700 disabled:text-slate-400'
const dateTime = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' })

function readView(storageKey) {
  try {
    const saved = JSON.parse(window.sessionStorage.getItem(storageKey) || 'null')
    if (saved && Date.now() - saved.savedAt <= VIEW_TTL && CLIENT_ORDER_TABS.some(([key]) => key === saved.tab)) {
      return { tab: saved.tab, search: typeof saved.search === 'string' ? saved.search.slice(0, 80) : '', scroll: Math.max(0, Number(saved.scroll) || 0) }
    }
  } catch {}
  return { tab: 'ativos', search: '', scroll: 0 }
}

function orderQuery(row, tracking = false) {
  const params = new URLSearchParams({ order: row.id, kind: row.kind })
  if (tracking) params.set('use', 'map')
  return HISTORY_PATH + '?' + params
}

function useHistory(uid, tab, search) {
  const cache = useSessionViewCache()
  const key = JSON.stringify([uid, tab, search])
  const cacheKey = 'client-order-history:' + key
  const active = useRef(null)
  const [refresh, setRefresh] = useState(0)
  const [state, setState] = useState(null)
  const lastState = state?.key === key && state.refresh === refresh ? state : cache?.get(cacheKey)

  useEffect(() => {
    if (!uid) return
    const controller = new AbortController()
    const request = { key, controller, busy: false }
    const cached = cache?.get(cacheKey)
    active.current = request
    request.busy = true
    const params = new URLSearchParams({ tab, search })
    fetchAccountData(uid, HISTORY_PATH + '?' + params, { signal: controller.signal })
      .then((data) => {
        if (controller.signal.aborted) return
        const next = {
          key, refresh, first: data.items, older: cached?.older,
          cursor: cached?.older ? cached.cursor : data.cursor,
        }
        cache?.set(cacheKey, next, DATA_TTL)
        setState(next)
      })
      .catch(() => {
        if (!controller.signal.aborted) setState({ ...cached, key, refresh, error: 'refresh' })
      })
      .finally(() => { request.busy = false })
    return () => { controller.abort() }
  }, [cache, cacheKey, key, refresh, search, tab, uid])

  async function more() {
    const request = active.current
    if (!lastState?.cursor || request?.key !== key || request.busy || request.controller.signal.aborted) return
    request.busy = true
    const { signal } = request.controller
    setState({ ...lastState, key, refresh, loadingMore: true, error: false })
    try {
      const params = new URLSearchParams({ tab, search, cursor: lastState.cursor })
      const data = await fetchAccountData(uid, HISTORY_PATH + '?' + params, { signal })
      if (signal.aborted) return
      const next = { key, refresh, first: lastState.first, older: mergeClientOrderSummaries(lastState.older || NO_ORDERS, data.items), cursor: data.cursor }
      cache?.set(cacheKey, next, DATA_TTL)
      setState(next)
    } catch {
      if (!signal.aborted) setState({ ...lastState, key, refresh, loadingMore: false, error: 'page' })
    } finally { request.busy = false }
  }

  return { history: lastState, more, retry: () => setRefresh((count) => count + 1) }
}

function Badge({ status }) {
  const { tab, label } = clientOrderStatusView(status)
  const tone = tab === 'concluidos' ? 'bg-emerald-50 text-emerald-800'
    : tab === 'cancelados' ? 'bg-slate-100 text-slate-700' : 'bg-blue-50 text-blue-800'
  return <span className={`rounded-md px-2 py-1 text-xs font-bold ${tone}`}>{label}</span>
}

function OrderProgress({ status }) {
  const { label, step } = clientOrderStatusView(status)
  if (step === null) return null
  return <div role="progressbar" aria-label="Andamento do pedido" aria-valuemin={0} aria-valuemax={5} aria-valuenow={step}
    aria-valuetext={label} className="mt-2 flex max-w-40 gap-1">
    {Array.from({ length: 6 }, (_, index) => (
      <span key={index} aria-hidden="true" className={`h-1 flex-1 rounded-full ${index < step ? 'bg-blue-700' : index === step ? 'bg-amber-400' : 'bg-slate-200'}`} />
    ))}
  </div>
}

function Professional({ professional }) {
  const [broken, setBroken] = useState(false)
  if (!professional?.name) return null
  const initials = professional.name.split(/\s+/).slice(0, 2).map((word) => word[0]).join('').toUpperCase()
  return <div className="mt-2 flex min-w-0 items-center gap-2 text-xs font-semibold text-slate-700">
    {professional.photo && !broken ? (
      // eslint-disable-next-line @next/next/no-img-element -- public profile photos come from several hosts
      <img alt="" src={professional.photo} className="size-6 shrink-0 rounded-full object-cover" loading="lazy" referrerPolicy="no-referrer" onError={() => setBroken(true)} />
    ) : <span aria-hidden="true" className="grid size-6 shrink-0 place-items-center rounded-full bg-blue-50 text-[9px] font-black text-blue-800">{initials}</span>}
    <span className="truncate">{professional.name}</span>
  </div>
}

function OrderHeading({ row }) {
  return <div className="flex items-start gap-2.5">
    <span aria-hidden="true" className="grid size-9 shrink-0 place-items-center rounded-lg bg-blue-50 text-blue-800">
      <AccountIcon name={row.scheduled ? 'calendar' : row.categoryId === 'entregas' ? 'pin' : 'briefcase'} className="size-[19px]" />
    </span>
    <div className="min-w-0 flex-1">
      <h3 className="break-words text-sm font-black leading-snug text-slate-950 sm:text-base">{row.title}</h3>
      <p className="mt-0.5 text-xs leading-4 text-slate-600">
        {row.category}{row.createdAt ? <> · <time dateTime={new Date(row.createdAt).toISOString()}>{dateTime.format(row.createdAt)}</time></> : null}
      </p>
      <Professional key={row.professional?.photo || ''} professional={row.professional} />
    </div>
    <div className="max-w-[36%] shrink-0 text-right">
      {row.price.label ? <p className="text-xs leading-4 text-slate-600">{row.price.label}</p> : null}
      <p className="break-words text-sm font-black text-blue-950">{row.price.value}</p>
    </div>
  </div>
}

export default function MeusPedidosCliente({
  meuId, corres = NO_ORDERS, privateRequests = NO_ORDERS,
  publicOrdersLoading = false, privateRequestsLoading = false, onClose,
  onAbrirChat, onPreloadChat, onAbrirPedido, onVerMapa, onProblemaServico,
}) {
  const storageKey = 'correAqui:myOrders:' + meuId
  const [initial] = useState(() => readView(storageKey))
  const [tab, setTab] = useState(initial.tab)
  const [search, setSearch] = useState(initial.search)
  const [typed, setTyped] = useState(initial.search)
  const [selected, setSelected] = useState(null)
  const [detail, setDetail] = useState(null)
  const [tracking, setTracking] = useState(null)
  const detailHeading = useId()
  const scrollRef = useRef(null)
  const scrollTop = useRef(initial.scroll)
  const returnFocus = useRef(null)
  const restored = useRef(false)
  const detailsTitle = useRef(null)
  const trackingRequest = useRef(null)

  const { history, more, retry } = useHistory(meuId, tab, search)
  const live = useMemo(() => [
    ...corres.map((row) => clientOrderSummary(row, 'pedido', meuId)),
    ...privateRequests.map((row) => clientOrderSummary(row, 'privateRequest', meuId, row.privateRequestId || row.id)),
  ].filter(Boolean), [corres, meuId, privateRequests])

  const authorized = Boolean(meuId && auth.currentUser?.uid === meuId)
  const loading = authorized && (!history || (history.error && (publicOrdersLoading || privateRequestsLoading)))
  const stored = mergeClientOrderSummaries(history?.older || NO_ORDERS, history?.first || NO_ORDERS)
  const combined = mergeClientOrderSummaries(stored, live)
  const rows = authorized ? combined.filter((row) => clientOrderMatches(row, tab, search)) : NO_ORDERS
  const selectedKey = selected ? clientOrderKey(selected) : ''
  const detailData = detail?.key === selectedKey ? detail : null
  const currentSelection = combined.find((row) => clientOrderKey(row) === selectedKey) || selected
  const focused = authorized && currentSelection
    ? (detailData?.data?.updatedAt > currentSelection.updatedAt ? detailData.data : currentSelection) : null

  function savePosition(nextTab = tab, nextSearch = search, nextScroll = scrollRef.current?.scrollTop || 0) {
    try {
      window.sessionStorage.setItem(storageKey, JSON.stringify({ tab: nextTab, search: nextSearch, scroll: nextScroll, savedAt: Date.now() }))
    } catch {}
  }

  useEffect(() => {
    if (!rows.length || restored.current || selected) return
    const scroller = scrollRef.current
    const frame = window.requestAnimationFrame(() => {
      if (!scroller) return
      scroller.scrollTop = scrollTop.current
      restored.current = scroller.scrollTop >= scrollTop.current - 1
    })
    return () => window.cancelAnimationFrame(frame)
  }, [rows.length, selected])

  const selectedPath = focused ? orderQuery(focused) : ''
  useEffect(() => {
    if (!selectedPath) return
    const controller = new AbortController()
    const frame = window.requestAnimationFrame(() => detailsTitle.current?.focus())
    fetchAccountData(meuId, selectedPath, { signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted) setDetail({ key: selectedKey, data })
      })
      .catch(() => {
        if (!controller.signal.aborted) setDetail({ key: selectedKey, error: true })
      })
    return () => {
      window.cancelAnimationFrame(frame)
      controller.abort()
      trackingRequest.current?.abort()
      trackingRequest.current = null
    }
  }, [meuId, selectedKey, selectedPath])

  function applyFilters(nextTab, nextSearch) {
    setTab(nextTab)
    setSearch(nextSearch)
    scrollTop.current = 0
    if (scrollRef.current) scrollRef.current.scrollTop = 0
    savePosition(nextTab, nextSearch, 0)
  }

  function openDetails(row) {
    scrollTop.current = scrollRef.current?.scrollTop || 0
    savePosition()
    returnFocus.current = 'my-order-details-' + clientOrderKey(row)
    setDetail(null)
    setTracking(null)
    setSelected(row)
  }

  function closeDetails() {
    setSelected(null)
    window.requestAnimationFrame(() => {
      if (scrollRef.current) scrollRef.current.scrollTop = scrollTop.current
      document.getElementById(returnFocus.current)?.focus({ preventScroll: true })
    })
  }

  function openChat(row) {
    savePosition(tab, search, selected ? scrollTop.current : scrollRef.current?.scrollTop)
    onAbrirChat?.(row)
  }

  async function openTracking(row) {
    if (trackingRequest.current || !row.canTrack) return
    const controller = new AbortController()
    trackingRequest.current = controller
    setTracking({ busy: true })
    try {
      const locations = await fetchAccountData(meuId, orderQuery(row, true), { signal: controller.signal })
      if (!controller.signal.aborted) {
        setTracking(null)
        onVerMapa?.(row, locations)
      }
    } catch (error) {
      if (!controller.signal.aborted) setTracking({ message: error.message === 'order_tracking_privacy'
        ? 'O acompanhamento está desativado nas preferências de privacidade deste atendimento.'
        : 'O acompanhamento no mapa não está disponível neste momento.' })
    } finally {
      if (trackingRequest.current === controller) trackingRequest.current = null
    }
  }

  return <section data-my-orders="true" className="flex h-full min-h-0 w-full flex-col bg-white text-slate-950" aria-labelledby="my-orders-title">
    <header className="shrink-0 border-b border-slate-200 bg-white px-3 pt-[max(.5rem,env(safe-area-inset-top))] sm:px-5">
      <div className="mx-auto max-w-3xl">
        <div className="flex min-h-12 items-center justify-between gap-2">
          <h2 id="my-orders-title" className="border-l-[3px] border-[#ffd21a] pl-2 text-lg font-black leading-tight text-blue-950">Meus pedidos</h2>
          <button type="button" aria-label="Fechar" className={actionClass} onClick={() => {
            savePosition(tab, search, selected ? scrollTop.current : scrollRef.current?.scrollTop)
            onClose?.()
          }}><AccountIcon name="close" /></button>
        </div>
        {!focused ? <>
          <form role="search" className="flex items-center gap-1 pb-1" onSubmit={(event) => {
            event.preventDefault()
            applyFilters(tab, typed.trim())
          }}>
            <input type="search" aria-label="Buscar pedidos" placeholder="Título, categoria ou profissional" value={typed} maxLength={80}
              onChange={(event) => setTyped(event.target.value)}
              className="min-h-11 min-w-0 flex-1 rounded-lg border border-slate-200 bg-slate-50 px-3 text-base outline-none focus:border-blue-700" />
            <button type="submit" className={actionClass}>Buscar</button>
          </form>
          <div className="grid grid-cols-3" aria-label="Status dos pedidos">
            {CLIENT_ORDER_TABS.map(([id, label]) => (
              <button key={id} type="button" aria-pressed={tab === id} onClick={() => applyFilters(id, search)}
                className={`min-h-11 border-b-2 px-1 text-sm font-bold focus-visible:outline-2 focus-visible:outline-blue-700 ${tab === id ? 'border-blue-700 text-blue-800' : 'border-transparent text-slate-600'}`}>
                {label}
              </button>
            ))}
          </div>
        </> : null}
      </div>
    </header>

    <div ref={scrollRef} data-my-orders-scroll="true" className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-[max(1rem,env(safe-area-inset-bottom))] sm:px-5">
      <div className="mx-auto max-w-3xl">
        {focused ? <section data-order-details={focused.id} aria-labelledby={detailHeading} className="pt-2">
          <button type="button" onClick={closeDetails} className={actionClass}><AccountIcon name="back" className="size-4" />Voltar aos pedidos</button>
          <h3 id={detailHeading} tabIndex={-1} ref={detailsTitle} className="sr-only">Detalhes do pedido</h3>
          <div className="border-y border-slate-100 py-3">
            <OrderHeading row={focused} />
            <div className="mt-2"><Badge status={focused.status} /></div>
            <OrderProgress status={focused.status} />
            {focused.price.label ? <p className="mt-2 text-xs text-slate-600">Pagamento · sem confirmação no app</p> : null}
            {detailData?.data?.description ? <p className="mt-3 whitespace-pre-wrap break-words text-sm leading-relaxed text-slate-700">{detailData.data.description}</p> : null}
            {!detailData ? <p role="status" className="mt-3 text-sm text-slate-600">Consultando detalhes…</p> : null}
            {detailData?.error ? <p role="alert" className="mt-3 text-sm text-slate-700">Os detalhes adicionais não puderam ser carregados.</p> : null}
          </div>
          <div className="mt-1 flex flex-wrap gap-x-1">
            {focused.canChat ? <button type="button" className={actionClass} onClick={() => openChat(focused)}><AccountIcon name="chat" className="size-[18px]" />{focused.status === 'aguardando_confirmacao' ? 'Confirmar no chat' : 'Abrir conversa'}</button> : null}
            {focused.kind === 'pedido' && focused.status === 'aberto' ? <button type="button" className={actionClass} onClick={() => {
              savePosition(tab, search, scrollTop.current)
              onAbrirPedido?.(focused)
            }}>Abrir pedido</button> : null}
            {focused.canRate ? <button type="button" className={actionClass} onClick={() => openChat(focused)}><AccountIcon name="star" className="size-[18px]" />Avaliar no chat</button> : null}
            {focused.canTrack ? <button type="button" disabled={tracking?.busy} className={actionClass} onClick={() => openTracking(focused)}>
              <AccountIcon name="pin" className="size-[18px]" />{tracking?.busy ? 'Consultando…' : 'Acompanhar no mapa'}
            </button> : null}
            {focused.kind === 'pedido' && focused.canChat && focused.status !== 'cancelado' && detailData?.data?.professionalId ? (
              <button type="button" className={actionClass} onClick={() => onProblemaServico?.({
                id: focused.id, titulo: focused.title, criador: { id: meuId }, aceite: { id: detailData.data.professionalId },
              })}><AccountIcon name="flag" className="size-[18px]" />Relatar problema</button>
            ) : null}
          </div>
          {tracking?.message ? <p role="status" className="py-2 text-sm text-slate-700">{tracking.message}</p> : null}
          {focused.status === 'cancelado' && focused.canChat ? <p className="py-2 text-xs text-slate-600">A conversa está disponível para consulta.</p> : null}
        </section> : <>
          {!authorized ? <p className="py-4 text-sm text-slate-600">Entre na sua conta para ver seus pedidos.</p> : null}
          {history?.error ? <div role="alert" className="flex items-center justify-between gap-2 border-b border-slate-100 py-1 text-sm text-slate-700">
            <p>Não foi possível consultar o histórico.</p><button type="button" className={actionClass} onClick={history.error === 'page' ? more : retry}>Tentar de novo</button>
          </div> : null}
          {loading && !rows.length ? <ListPanelSkeleton label="Carregando seus pedidos" rows={3} showHeader={false} /> : null}
          {!loading && authorized && !rows.length && !history?.error && history ? (
            <p role="status" className="py-4 text-sm text-slate-600">{history.cursor ? 'Nenhum resultado nesta página.'
              : search ? 'Nenhum pedido encontrado para esta busca.' : 'Nenhum pedido neste histórico.'}</p>
          ) : null}
          {rows.length > 0 && !history?.cursor ? <p className="border-b border-slate-100 py-2 text-xs font-semibold text-slate-600">
            {rows.length} {rows.length === 1 ? 'pedido exibido' : 'pedidos exibidos'}
          </p> : null}
          {rows.length ? <ul data-order-list="true" className="divide-y divide-slate-100">
            {rows.map((row) => <li key={clientOrderKey(row)} data-order-row={row.id} className="py-3">
              <OrderHeading row={row} />
              <div className="mt-2 flex flex-wrap items-center gap-2"><Badge status={row.status} /></div>
              {tab === 'ativos' ? <OrderProgress status={row.status} /> : null}
              <div className="mt-1 flex flex-wrap gap-x-1">
                <button type="button" id={'my-order-details-' + clientOrderKey(row)} className={actionClass} onClick={() => openDetails(row)}>Ver detalhes</button>
                {row.canChat ? <button type="button" className={actionClass} onClick={() => openChat(row)}
                  onPointerEnter={() => onPreloadChat?.(row)} onPointerDown={() => onPreloadChat?.(row)} onFocus={() => onPreloadChat?.(row)}>
                  <AccountIcon name="chat" className="size-4" />Abrir conversa
                </button> : null}
              </div>
            </li>)}
          </ul> : null}
          {history?.cursor && !history.error ? (
            <button type="button" className={actionClass} onClick={more} disabled={history.loadingMore}>
              {history.loadingMore ? 'Carregando…' : search ? 'Buscar em pedidos mais antigos' : 'Carregar mais pedidos'}
            </button>
          ) : null}
        </>}
      </div>
    </div>
  </section>
}
