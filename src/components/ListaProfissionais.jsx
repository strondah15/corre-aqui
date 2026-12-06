'use client'

import { useEffect, useRef, useState } from 'react'
import { fetchAccountData } from '@/lib/accountClient'
import { describeProfessionalHours } from '@/lib/professionalAvailability'
import { PROFESSIONAL_SEARCH_GROUPS, sortProfessionalSearchResults } from '@/lib/professionalSearch'
import { AccountIcon } from './AccountNavigation'
import ServiceLocationPicker from './ServiceLocationPicker'
import { useSessionViewCache } from '@/components/SessionViewContext'
import { WORK_MODALITIES } from '@/lib/workModalities'

const endpoint = '/api/professional-search'
const previewSize = 4
const emptyResults = []
const RESULT_CACHE_MS = 20_000
const textButton = 'inline-flex min-h-11 items-center gap-1.5 px-1 text-sm font-bold text-blue-800 hover:underline disabled:opacity-50'

function DirectoryChevron() {
  return <svg aria-hidden="true" viewBox="0 0 24 24" className="size-5 shrink-0 text-blue-700" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
    <path d="m9 5 7 7-7 7" />
  </svg>
}

export function DirectoryModeSwitch({ mode, onChange }) {
  return <div role="group" aria-label="Tipo de perfil" className="inline-grid shrink-0 grid-flow-col rounded-full bg-slate-100 p-0.5">
    {Object.entries(WORK_MODALITIES).map(([value, { label }]) => <button key={value} type="button"
      aria-pressed={mode === value} onClick={() => onChange(value)}
      className={'min-h-11 rounded-full px-3 text-[13px] font-bold focus-visible:outline-2 focus-visible:outline-blue-700 sm:px-5 sm:text-sm ' +
        (mode !== value ? 'text-slate-600 hover:bg-white' : value === 'corre' ? 'bg-[#ffd91a] text-amber-950' : 'bg-[#073be4] text-white')}>{label}</button>)}
  </div>
}

function DirectoryRow({ item, onOpen, now }) {
  const { nome, fotoURL, specialty, cidade, bairro, onlineUntil, completedServices, matchedService } = item
  const avatar = item.avatarEmoji || nome.split(/\s+/).slice(0, 2).map((part) => part[0]).join('').toUpperCase()
  const city = [bairro, cidade].filter(Boolean).join(', ') || 'Região não informada'
  const hours = describeProfessionalHours(item.workAvailability)
  return <li>
    <button type="button" onClick={(event) => onOpen(item, event.currentTarget)}
      className="grid w-full grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 py-3 text-left hover:bg-blue-50/45 focus-visible:outline-2 focus-visible:outline-blue-700 sm:gap-4">
      <span className="relative grid size-12 place-items-center rounded-full bg-blue-50 text-sm font-bold text-blue-800 min-[480px]:size-15">
        <span aria-hidden="true">{avatar}</span>
        {fotoURL ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img key={fotoURL} src={fotoURL} alt="" width="60" height="60" loading="lazy" decoding="async"
            onError={(event) => { event.currentTarget.hidden = true }} className="absolute inset-0 size-full rounded-full object-cover" />
        ) : null}
        {onlineUntil > now ? <span className="absolute right-0 bottom-0 size-3.5 rounded-full border-2 border-white bg-green-500"><span className="sr-only">Online</span></span> : null}
      </span>
      <span className="min-w-0">
        <span className="block truncate text-[15px] leading-tight font-extrabold text-slate-950 sm:text-base">{nome}</span>
        <span className="mt-1 flex min-w-0 items-center gap-1.5 text-xs font-semibold text-slate-600 sm:text-sm">
          <span className="truncate">{specialty}</span><span aria-hidden="true">·</span>
          <span className="shrink-0">{completedServices.toLocaleString('pt-BR')} {completedServices === 1 ? 'serviço' : 'serviços'}</span>
        </span>
        <span className="mt-1 flex min-w-0 items-center gap-1.5 text-xs text-slate-600">
          <AccountIcon name="pin" className="size-3.5 shrink-0" /><span className="truncate">{city}</span>
        </span>
        {matchedService ? <span className="mt-1 block truncate text-xs font-bold text-blue-800">{matchedService.title}</span> : null}
        {item.hasOwnLocation && item.group === 'unconfirmed' ? <span className="mt-1 block text-xs text-slate-600">Também atende em local próprio</span> : null}
        {item.remote && item.coverage === 'outside' ? <span className="mt-1 block text-xs text-slate-600">Fora da área para visitas</span> : null}
        {hours ? <span className="mt-1 block text-xs text-slate-600">{hours}</span> : null}
      </span>
      <DirectoryChevron />
    </button>
  </li>
}

function DirectoryRows({ items, location, onOpen, now }) {
  return PROFESSIONAL_SEARCH_GROUPS.map(([key, label]) => {
    const rows = items.filter((item) => item.group === key)
    if (!rows.length) return null
    return <section key={key} className="border-b border-slate-200 pt-2.5 last:border-b-0">
      {location || key === 'remote' ? <h3 className="text-sm font-extrabold text-slate-700">{label}</h3> : null}
      <ul className="divide-y divide-slate-200">{rows.map((item) => <DirectoryRow key={item.uid} item={item} onOpen={onOpen} now={now} />)}</ul>
    </section>
  })
}

function useProfessionalDirectory(uid, input) {
  const cache = useSessionViewCache()
  const key = JSON.stringify(input)
  const cacheKey = uid ? 'directory:' + uid + ':' + key : ''
  const [state, setState] = useState(null)
  const [reload, setReload] = useState(0)
  const active = useRef(null)
  const cached = cacheKey && cache?.get(cacheKey)
  const current = state?.uid === uid && state?.key === key && state?.reload === reload ? state
    : cached ? { uid, key, reload, ...cached } : null

  useEffect(() => {
    if (!uid) return
    const controller = new AbortController()
    const request = { controller, cacheKey, loadingFirst: !cache?.get(cacheKey), loadingMore: false }
    active.current = request
    if (!request.loadingFirst) return () => controller.abort()
    const timer = setTimeout(async () => {
      const scope = { uid, key, reload }
      try {
        const { data } = await fetchAccountData(uid, endpoint, { method: 'POST', body: JSON.parse(key), signal: controller.signal })
        if (controller.signal.aborted) return
        cache?.set(cacheKey, data, RESULT_CACHE_MS)
        setState({ ...scope, ...data })
      } catch (error) {
        if (!controller.signal.aborted) setState({ ...scope, error: error.message })
      } finally {
        request.loadingFirst = false
      }
    }, JSON.parse(key).query ? 280 : 0)
    return () => { clearTimeout(timer); controller.abort() }
  }, [uid, key, reload, cache, cacheKey])

  async function more() {
    const page = active.current
    if (!current?.cursor || !page || page.cacheKey !== cacheKey || page.controller.signal.aborted || page.loadingFirst || page.loadingMore) return
    const { controller } = page
    page.loadingMore = true
    setState({ ...current, loadingMore: true, error: '' })
    try {
      const { data } = await fetchAccountData(uid, endpoint, {
        method: 'POST', body: { ...JSON.parse(key), cursor: current.cursor }, signal: controller.signal,
      })
      const matches = new Map([...current.results, ...data.results].map((item) => [item.uid, item]))
      if (controller.signal.aborted) return
      const next = { results: [...matches.values()].sort(sortProfessionalSearchResults), cursor: data.cursor }
      if (next.results.length <= 120) cache?.set(cacheKey, next, RESULT_CACHE_MS)
      else cache?.delete(cacheKey)
      setState({ ...current, ...next, loadingMore: false, error: '' })
    } catch (error) {
      if (!controller.signal.aborted) {
        if (error.message === 'professional_search_cursor_expired' || error.message === 'account_auth_required') cache?.delete(cacheKey)
        setState({ ...current, loadingMore: false, error: error.message,
          ...(error.message === 'account_auth_required' ? { results: [], cursor: null } : {}),
          ...(error.message === 'professional_search_cursor_expired' ? { cursor: null } : {}) })
      }
    } finally { page.loadingMore = false }
  }

  function retry() {
    cache?.delete(cacheKey)
    setReload((value) => value + 1)
  }

  useEffect(() => {
    if (!current?.error || current.cursor || current.error === 'account_auth_required') return
    const retryOnReconnect = () => {
      cache?.delete(cacheKey)
      setReload((value) => value + 1)
    }
    window.addEventListener('online', retryOnReconnect)
    return () => window.removeEventListener('online', retryOnReconnect)
  }, [cache, cacheKey, current?.cursor, current?.error])

  return { current, more, retry }
}

export default function ListaProfissionais({ viewerUid, mode, categoriaId, search, onAbrirPerfil, onModeChange }) {
  const cache = useSessionViewCache()
  const locationKey = 'directory-location:' + viewerUid
  const [location, setLocation] = useState(() => viewerUid ? cache?.get(locationKey) ?? null : null)
  useEffect(() => {
    if (viewerUid) cache?.set(locationKey, location, 10 * 60_000)
  }, [cache, location, locationKey, viewerUid])
  const [locationOpen, setLocationOpen] = useState(false)
  const [fullDirectory, setFullDirectory] = useState(false)
  const dialog = useRef(null)
  const suspendedDirectory = useRef(null)
  const discovering = !fullDirectory && !String(search || '').trim() && !categoriaId && !location
  const { current, more, retry } = useProfessionalDirectory(viewerUid, {
    mode, categoryId: categoriaId || '', query: String(search || '').trim(),
    ...(discovering ? { view: 'discover' } : {}),
    ...(location?.request ? { location: location.request } : {}),
  })
  const results = current?.results || emptyResults
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const nextExpiry = results.reduce((min, { onlineUntil }) => onlineUntil > now ? Math.min(min, onlineUntil) : min, Infinity)
    if (!Number.isFinite(nextExpiry)) return
    const timer = setTimeout(() => setNow(Date.now()), Math.max(1, nextExpiry - Date.now()))
    return () => clearTimeout(timer)
  }, [results, now])
  const emptyNearby = location && current && !current.cursor && !current.error && !results.some((item) => item.group === 'in_area')
  const locationLabel = location?.label || 'Sem endereço selecionado'
  const notice = !viewerUid ? 'Entre para buscar profissionais e serviços.'
    : !current ? 'Buscando profissionais…' : current.error === 'work_address_required' ? 'Selecione novamente o endereço de referência.'
      : current.error === 'account_auth_required' ? 'Entre novamente para continuar a busca.'
        : current.error === 'professional_search_cursor_expired' ? 'Esta busca expirou. Atualize para ver a lista mais recente.'
          : current.error ? 'Não foi possível consultar os profissionais.'
          : !results.length && current.cursor ? 'Nenhum resultado nesta página. Você pode continuar a busca.'
            : !results.length ? 'Nenhum profissional encontrado com esses filtros.' : ''
  const handleOpen = (item, trigger) => {
    if (!onAbrirPerfil) return
    const profile = { ...item, directoryWorkMode: mode }
    const panel = dialog.current
    if (!panel?.open) return onAbrirPerfil(profile, location)

    const navigation = { scrollTop: panel.scrollTop }
    suspendedDirectory.current = navigation
    panel.close()
    onAbrirPerfil(profile, location, {
      directoryReturn: {
        resume() {
          if (suspendedDirectory.current !== navigation || dialog.current !== panel) return
          if (!panel.open) panel.showModal()
          suspendedDirectory.current = null
          if (panel.contains(trigger)) trigger.focus({ preventScroll: true })
          panel.scrollTop = navigation.scrollTop
        },
        release() {
          if (suspendedDirectory.current !== navigation || dialog.current !== panel) return
          suspendedDirectory.current = null
          setFullDirectory(false)
        },
      },
    })
  }
  const feedback = <>{notice ? <p role={current?.error ? 'alert' : 'status'} className="py-2 text-sm text-slate-600">{notice}</p> : null}
    {emptyNearby ? <p className="py-1 text-sm text-slate-600">Nenhum resultado atende o endereço selecionado.</p> : null}
    {current?.error && !current.cursor ? <button type="button" className={textButton} onClick={retry}>
      {current.error === 'professional_search_cursor_expired' ? 'Atualizar busca' : 'Tentar novamente'}
    </button> : null}</>
  const next = current?.cursor ? <button type="button" disabled={current.loadingMore} onClick={more} className={textButton}>
    {current.loadingMore ? 'Buscando…' : current.error ? 'Tentar novamente' : results.length ? 'Carregar mais profissionais' : 'Continuar busca'}
  </button> : null
  const openDirectory = () => {
    if (dialog.current?.open) return
    dialog.current?.showModal()
    setFullDirectory(true)
  }

  return <div className="min-w-0">
    <details onToggle={(event) => setLocationOpen(event.currentTarget.open)} className="border-y border-slate-200">
      <summary className="cursor-pointer py-2 text-sm font-bold text-blue-800">Endereço de referência <span className="break-words font-normal text-slate-600">· {locationLabel}</span></summary>
      {locationOpen ? <div className="pb-2"><ServiceLocationPicker uid={viewerUid} value={location} onChange={setLocation} label="Onde será o atendimento?" /></div> : null}
    </details>
    {feedback}
    <DirectoryRows items={results.slice(0, previewSize)} onOpen={handleOpen} location={location} now={now} />
    {!results.length ? next : null}
    {results.length > 0 || current?.cursor || (discovering && viewerUid) ? <button type="button" onClick={openDirectory} className={'w-full justify-center py-2.5 ' + textButton}>
      {mode === 'corre' ? 'Ver todos os Corres' : 'Ver todos os profissionais'} <DirectoryChevron />
    </button> : null}
    <dialog ref={dialog} aria-label="Profissionais e Corres" className="fixed inset-0 m-auto max-h-[85dvh] w-[calc(100%-1rem)] max-w-2xl overflow-y-auto overscroll-contain rounded-2xl bg-white px-3 text-slate-950 shadow-2xl backdrop:bg-slate-900/40 sm:px-5"
      onClose={() => {
        if (!suspendedDirectory.current && !dialog.current?.open) setFullDirectory(false)
      }} onClick={(event) => { if (event.target === event.currentTarget) dialog.current?.close() }}>
      <div className="py-3 pb-[max(1rem,env(safe-area-inset-bottom))]">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-2">
          <h2 className="text-base font-black">Profissionais e Corres</h2>
          <button type="button" className={textButton} onClick={() => dialog.current?.close()}>Fechar</button>
        </header>
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
          <p className="min-w-0 break-words text-xs text-slate-600">Referência: {locationLabel}</p>
          <DirectoryModeSwitch mode={mode} onChange={onModeChange} />
        </div>
        {feedback}
        <DirectoryRows items={results} onOpen={handleOpen} location={location} now={now} />
        {next}
      </div>
    </dialog>
  </div>
}
