'use client'

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import dynamic from 'next/dynamic'
import L from 'leaflet'
import { Circle, CircleMarker, MapContainer, Marker, useMap, useMapEvents } from 'react-leaflet'
import { CATEGORIES } from '@/constants/categories'
import { WORK_MODALITIES } from '@/lib/workModalities'
import WorkModalityBadge from './WorkModalityBadge'
import { mapPoint } from '@/lib/mapNavigationResources'
import { findMapPosition, mapPositionErrorMessage } from '@/lib/mapGeolocation'
import { auth } from '@/lib/firebase'
import { groupDiscoveryMarkers } from '@/lib/discoveryMapMarkers'
import { AccountIcon } from './AccountNavigation'
import { useSessionViewCache } from './SessionViewContext'
import MapBasemap, { MapTileFeedback } from './MapBasemap'
import './leafletMap.css'
import styles from './DiscoveryMap.module.css'

const ServiceLocationPicker = dynamic(() => import('./ServiceLocationPicker'))
const INITIAL_ZOOM = 12
const CAMERA_TTL = 10 * 60_000
const EMPTY_MARKERS = []
const SHEET_STATES = ['compact', 'medium', 'expanded']
const button = 'min-h-11 shrink-0 rounded-xl px-3 text-sm font-bold text-blue-800 hover:bg-blue-50 focus-visible:outline-2 focus-visible:outline-blue-700 disabled:opacity-40'
const iconButton = 'grid size-11 shrink-0 place-items-center rounded-full text-blue-900 hover:bg-blue-50 focus-visible:outline-2 focus-visible:outline-blue-700 disabled:opacity-40'
const gpsStyle = { color: 'white', weight: 2.5, fillColor: '#1767ff', fillOpacity: 1 }
const accuracyStyle = { color: '#2563eb', weight: 1, opacity: 0.6, fillColor: '#60a5fa', fillOpacity: 0.2 }

function MapViewport({ reference, cachedView, cache, cacheKey, referenceKey, cameraRequest, onZoom }) {
  const map = useMap()
  const activeReference = useRef(referenceKey)
  const lastRequest = useRef(null)
  const saveCamera = useCallback(() => {
    const { lat, lng } = map.getCenter()
    cache?.set(cacheKey, { referenceKey, center: [lat, lng], zoom: map.getZoom() }, CAMERA_TTL)
    onZoom(map.getZoom())
  }, [cache, cacheKey, map, onZoom, referenceKey])

  useMapEvents(useMemo(() => ({ moveend: saveCamera }), [saveCamera]))

  useEffect(() => {
    if (activeReference.current !== referenceKey) {
      activeReference.current = referenceKey
      map.setView(cachedView?.center || reference, cachedView?.zoom ?? INITIAL_ZOOM, { animate: false })
    }
    if (lastRequest.current !== cameraRequest) {
      lastRequest.current = cameraRequest
      if (!cameraRequest) return
      const { point, zoom } = cameraRequest
      const animate = !window.matchMedia('(prefers-reduced-motion: reduce)').matches
        && map.getCenter().distanceTo(point) < 25_000
      const mapRoot = map.getContainer().closest('[data-discovery-map]')
      const sheet = mapRoot?.querySelector('[data-map-sheet]')
      const toolbar = mapRoot?.querySelector('[data-map-toolbar]')
      const height = map.getSize().y
      const top = toolbar?.getBoundingClientRect().bottom ?? 0
      const bottom = sheet ? sheet.getBoundingClientRect().top - 20 : height
      const offset = (height - top - bottom) / 2
      const nextZoom = zoom ?? map.getZoom()
      const target = map.unproject(map.project(point, nextZoom).add([0, offset]), nextZoom)
      map.setView(target, nextZoom, { animate, duration: 0.25 })
    }
  }, [cachedView, cameraRequest, map, reference, referenceKey])

  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => map.invalidateSize({ debounceMoveend: true }))
    observer.observe(map.getContainer())
    return () => observer.disconnect()
  }, [map])

  return null
}

function mapMarkerIcon(group, selected, orders) {
  const count = group.items.length
  const marker = group.items[0]
  const text = count > 1 ? String(count) : orders ? marker.value || marker.category || 'Pedido' : marker.category || 'Serviço'
  const element = document.createElement('span')
  element.className = styles.marker + (selected ? ' ' + styles.markerSelected : '') + (count > 1 ? ' ' + styles.markerGroup : '')
  if (count === 1) {
    const accent = document.createElement('span')
    accent.className = styles.markerAccent + (marker.workMode === 'profissional' ? ' ' + styles.markerProfessional : '')
    element.append(accent)
  }
  const label = document.createElement('span')
  label.className = styles.markerText
  label.textContent = text
  element.append(label)
  const width = count > 1 ? 36 : Math.min(142, Math.max(63, text.length * 6.4 + 30))
  return L.divIcon({ className: '', html: element, iconSize: [width, 36], iconAnchor: [width / 2, 18] })
}

const DiscoveryMarker = memo(function DiscoveryMarker({ group, selected, orders, onSelectGroup }) {
  const title = group.items.length > 1 ? group.items.length + ' resultados nesta área' : group.items[0].title
  const icon = useMemo(() => mapMarkerIcon(group, selected, orders), [group, orders, selected])
  const events = useMemo(() => ({ click: () => onSelectGroup(group.items) }), [group, onSelectGroup])
  return <Marker position={group.point} title={title} alt={title} icon={icon}
    riseOnHover zIndexOffset={selected ? 100 : 0} eventHandlers={events} />
})

const MapMarkers = memo(function MapMarkers({ markers, zoom, selectedId, orders, onSelectGroup }) {
  const map = useMap()
  const groups = useMemo(() => groupDiscoveryMarkers(markers, (point) => map.project(point, zoom)), [map, markers, zoom])
  return groups.map((group) => <DiscoveryMarker key={group.key} group={group}
    selected={group.items.some(({ id }) => id === selectedId)} orders={orders} onSelectGroup={onSelectGroup} />)
})

function MarkerSummary({ marker }) {
  const distance = Number.isFinite(marker.distanceKm)
    ? (marker.distanceKm === 0 ? 'menos de 1 km' : 'aprox. ' + marker.distanceKm.toLocaleString('pt-BR') + ' km')
    : ''
  const details = [marker.value, marker.category, distance].filter(Boolean)
  return <div className="min-w-0 flex-1">
    <p className="truncate text-sm font-extrabold text-slate-950">{marker.title}</p>
    {WORK_MODALITIES[marker.workMode] ? <WorkModalityBadge mode={marker.workMode} /> : null}
    {details.length ? <p className="truncate text-xs text-slate-600">{details.join(' · ')}</p> : null}
    {marker.label ? <p className="truncate text-xs text-slate-600">{marker.label}</p> : null}
  </div>
}

function ResultSheet({
  snap, setSnap, markers, selected, onPick, onSelect, orders, error, loading, ready,
  gps, groupCount, hasMore, onLoadMore, onRetry,
}) {
  const drag = useRef(null)
  const lastDrag = useRef(-Infinity)
  const step = SHEET_STATES.indexOf(snap)
  const setStep = (index) => setSnap(SHEET_STATES[Math.max(0, Math.min(index, SHEET_STATES.length - 1))])
  const changeSnap = () => setStep(step === 2 ? 0 : step + 1)
  const currentIndex = markers.findIndex(({ id }) => id === selected?.id)

  function startDrag(event) {
    if (event.button !== 0 || drag.current) return
    const sheet = event.currentTarget.closest('[data-map-sheet]')
    const root = sheet.closest('[data-discovery-map]')
    const height = sheet.getBoundingClientRect().height
    const bounds = root.getBoundingClientRect()
    drag.current = { root, id: event.pointerId, start: event.clientY, height, max: bounds.height - 130 }
    root.setAttribute('data-sheet-dragging', '')
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  function moveDrag(event) {
    const start = drag.current
    if (start?.id !== event.pointerId) return
    const height = Math.min(Math.max(start.height + start.start - event.clientY, 120), Math.max(start.max, 120))
    start.root.style.setProperty('--discovery-drag-height', height + 'px')
  }

  function endDrag(event) {
    const start = drag.current
    if (start?.id !== event.pointerId) return
    drag.current = null
    start.root.style.removeProperty('--discovery-drag-height')
    start.root.removeAttribute('data-sheet-dragging')
    const distance = start.start - event.clientY
    if (event.type === 'pointerup' && Math.abs(distance) >= 35) {
      lastDrag.current = performance.now()
      setStep(step + Math.sign(distance))
    }
  }

  const status = loading ? 'Consultando resultados…'
    : error || (!ready ? 'Escolha um local para consultar a região.'
      : markers.length ? (groupCount > 1 ? groupCount + ' resultados nesta área' : markers.length + (markers.length === 1 ? ' resultado nesta região' : ' resultados nesta região'))
        : 'Nenhum resultado com localização disponível nesta página.')
  return <section data-map-sheet data-discovery-details data-state={snap} aria-label="Resultados do mapa" className={styles.sheet}>
    <div className="relative shrink-0">
      <button type="button" className={styles.handle} aria-label="Ajustar painel de resultados" aria-expanded={snap !== 'compact'}
        aria-controls="discovery-result-list" onPointerDown={startDrag} onPointerMove={moveDrag} onPointerUp={endDrag}
        onPointerCancel={endDrag} onLostPointerCapture={endDrag}
        onKeyDown={(event) => {
          if (!['ArrowUp', 'ArrowDown'].includes(event.key)) return
          event.preventDefault()
          setStep(step + (event.key === 'ArrowUp' ? 1 : -1))
        }}
        onClick={(event) => { if (!event.detail || performance.now() - lastDrag.current > 250) changeSnap() }}>
        <span aria-hidden="true" />
      </button>
      <button type="button" onClick={changeSnap} aria-label={step === 2 ? 'Recolher painel' : 'Mostrar mais resultados'} aria-controls="discovery-result-list"
        className={iconButton + ' absolute right-2 top-0'}>
        <AccountIcon name="down" className={step === 2 ? 'size-4' : 'size-4 rotate-180'} />
      </button>
      <div className="flex min-h-6 items-center gap-2 px-4 pr-14 pb-1">
        <p role="status" className="text-xs font-semibold text-slate-600">{status}</p>
        {error && onRetry ? <button type="button" className={button} onClick={onRetry}>Tentar novamente</button> : null}
      </div>
    </div>
    <div className={styles.sheetBody}>
      {selected ? <div className="flex items-center gap-2 px-4 py-2">
        <MarkerSummary marker={selected} />
        <button type="button" className={button + ' bg-blue-700 text-white hover:bg-blue-800'} onClick={() => onSelect?.(selected)}>
          {orders ? 'Ver pedido' : 'Ver ficha'}
        </button>
      </div> : null}
      <div className="flex flex-wrap items-center justify-between gap-x-2 px-4 text-xs text-slate-600">
        {ready ? <p>Marcadores por área aproximada.</p> : null}
        {gps?.accuracy ? <p>Precisão estimada ±{Math.round(gps.accuracy)} m</p> : null}
        {selected && markers.length > 1 ? <div className="ml-auto flex items-center">
          <button type="button" className={iconButton} aria-label="Resultado anterior" disabled={currentIndex <= 0}
            onClick={() => onPick(markers[currentIndex - 1])}><AccountIcon name="back" className="size-4" /></button>
          <span>{currentIndex + 1}/{markers.length}</span>
          <button type="button" className={iconButton} aria-label="Próximo resultado" disabled={currentIndex === markers.length - 1}
            onClick={() => onPick(markers[currentIndex + 1])}><AccountIcon name="next" className="size-4" /></button>
        </div> : null}
      </div>
      <div id="discovery-result-list" hidden={snap === 'compact'}>
        {markers.length ? <ul className="divide-y divide-slate-100 border-t border-slate-100">
          {markers.map((marker) => <li key={marker.id}>
            <button type="button" data-map-result aria-current={marker.id === selected?.id ? 'true' : undefined} onClick={() => onPick(marker)}
              className="flex min-h-14 w-full items-center gap-3 px-4 py-2 text-left hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-blue-700 aria-[current=true]:bg-blue-50">
              <span className="grid size-8 shrink-0 place-items-center rounded-xl bg-slate-100 text-blue-800"><AccountIcon name={orders ? 'briefcase' : 'pin'} className="size-4" /></span>
              <MarkerSummary marker={marker} />
              <AccountIcon name="next" className="size-4 shrink-0 text-blue-800" />
            </button>
          </li>)}
        </ul> : null}
        {hasMore ? <button type="button" className={button + ' m-2'} disabled={loading} onClick={onLoadMore}>Mais resultados</button> : null}
      </div>
    </div>
  </section>
}

export default function DiscoveryMap({
  uid, kind, reference, location, onLocationChange,
  markers = EMPTY_MARKERS, loading, error, hasMore, onLoadMore, onRetry, onSelect, onClose,
  search = '', onSearchChange, categoryId = '', onCategoryChange, modeFilter, onModeFilterChange,
}) {
  const orders = kind === 'orders'
  const panel = useRef(null)
  const gpsRequest = useRef(null)
  const cache = useSessionViewCache()
  const [gps, setGps] = useState(null)
  const center = mapPoint(reference?.lat, reference?.lng)
  const currentFix = gps || location?.gps
  const gpsPoint = currentFix ? mapPoint(currentFix.lat, currentFix.lng) : null
  const mapCenter = center || gpsPoint
  const referenceKey = center ? center.join(',') : ''
  const cacheKey = 'discovery-camera:' + kind
  const stored = cache?.get(cacheKey)
  const cachedView = stored?.referenceKey === referenceKey ? stored : null
  const [tileStatus, setTileStatus] = useState('loading')
  const [zoom, setZoom] = useState(cachedView?.zoom ?? INITIAL_ZOOM)
  const [cameraRequest, setCameraRequest] = useState(null)
  const [toolbar, setToolbar] = useState('')
  const [positioning, setPositioning] = useState(false)
  const [gpsError, setGpsError] = useState('')
  const [snap, setSnap] = useState('compact')
  const [draft, setDraft] = useState(search)
  const [selection, setSelection] = useState([])
  const selected = markers.find(({ id }) => id === selection[0]) || markers[0]
  const openControls = (control) => {
    setToolbar(toolbar === control ? '' : control)
    if (toolbar !== control) setSnap('compact')
  }
  const pickMarker = (marker) => {
    setSelection([marker.id])
    setCameraRequest({ point: [marker.lat, marker.lng] })
  }
  const selectGroup = useCallback((items) => {
    setSelection(items.map(({ id }) => id))
    if (items.length > 1) setSnap((value) => value === 'compact' ? 'medium' : value)
  }, [])
  const showGps = (fix) => {
    setGps(fix)
    setCameraRequest({ point: [fix.lat, fix.lng], zoom: fix.accuracy && fix.accuracy <= 35 ? 16 : 15 })
  }

  useEffect(() => {
    const dialog = panel.current
    if (!dialog?.open) dialog?.showModal()
    return () => {
      gpsRequest.current?.abort()
      if (dialog?.open) dialog.close()
    }
  }, [])

  function chooseLocation(next) {
    gpsRequest.current?.abort()
    gpsRequest.current = null
    setPositioning(false)
    setGpsError('')
    setSelection([])
    if (next?.gps) showGps(next.gps)
    else setCameraRequest(null)
    onLocationChange?.(next)
    if (next) setToolbar('')
  }

  async function locate() {
    const user = auth.currentUser
    if (!user || user.uid !== uid || gpsRequest.current) return
    const controller = new AbortController()
    gpsRequest.current = controller
    const active = () => !controller.signal.aborted && auth.currentUser === user
    setPositioning(true)
    setGpsError('')
    try {
      const position = await findMapPosition(navigator.geolocation, { signal: controller.signal })
      if (!active()) return
      if (!reference) onLocationChange?.({
        source: 'gps', label: 'Posição atual', request: { point: { lat: position.lat, lng: position.lng } },
      })
      showGps(position)
      setToolbar('')
    } catch (error) {
      if (active()) setGpsError(mapPositionErrorMessage(error))
    } finally {
      if (gpsRequest.current === controller) {
        gpsRequest.current = null
        if (active()) setPositioning(false)
      }
    }
  }

  const title = orders ? 'Mapa de pedidos' : 'Mapa de serviços'
  const referenceLabel = reference?.label || location?.label
  return <dialog ref={panel} data-discovery-map={kind} data-sheet-state={snap} aria-label={title}
    onCancel={(event) => { event.preventDefault(); onClose?.() }} className={styles.dialog}>
    <div className={styles.base}>
      {mapCenter ? <MapContainer center={cachedView?.center || (cameraRequest?.zoom ? cameraRequest.point : mapCenter)}
        zoom={cachedView?.zoom ?? cameraRequest?.zoom ?? INITIAL_ZOOM} minZoom={5} maxZoom={17}
        zoomControl={false} className="h-full w-full">
        <MapBasemap onStatusChange={setTileStatus} />
        <MapViewport reference={mapCenter} cachedView={cachedView} cache={cache} cacheKey={cacheKey} referenceKey={referenceKey}
          cameraRequest={cameraRequest} onZoom={setZoom} />
        {gpsPoint && currentFix.accuracy ? <Circle center={gpsPoint} radius={currentFix.accuracy} className="map-gps-accuracy" pathOptions={accuracyStyle} interactive={false} /> : null}
        {gpsPoint ? <CircleMarker center={gpsPoint} radius={7} className="map-gps-dot" pathOptions={gpsStyle} interactive={false} /> : null}
        {center && !gpsPoint ? <CircleMarker center={center} radius={5} pathOptions={{ color: 'white', weight: 2, fillColor: '#475569', fillOpacity: 1 }} interactive={false} /> : null}
        <MapMarkers markers={markers} zoom={zoom} selectedId={selected?.id} orders={orders} onSelectGroup={selectGroup} />
      </MapContainer> : <div className={styles.noMap}>
        <div className="mx-auto mb-3 grid size-12 place-items-center rounded-2xl bg-blue-50 text-blue-800"><AccountIcon name="pin" /></div>
        <p className="text-sm font-semibold text-slate-700">Escolha o local onde o serviço vai acontecer.</p>
        <button type="button" className={button + ' mt-1'} onClick={() => openControls('address')}>Selecionar local</button>
      </div>}
    </div>
    <header className={styles.toolbar} data-map-toolbar>
      <div className={styles.searchBar}>
        <button type="button" className={iconButton} title="Voltar à lista" aria-label="Voltar à lista" onClick={onClose}><AccountIcon name="back" /></button>
        <form className="flex min-w-0 flex-1 items-center gap-0.5" onSubmit={(event) => {
          event.preventDefault()
          setSelection([])
          onSearchChange?.(draft.trim())
          if (!reference) setToolbar('address')
          else { setToolbar(''); setSnap('medium') }
        }}>
          <input type="search" maxLength={80} value={draft} onChange={(event) => setDraft(event.target.value)}
            aria-label="Pesquisar na região" placeholder="Pesquisar na região"
            className="h-11 min-w-0 flex-1 bg-transparent px-1 text-base font-semibold text-slate-950 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-700" />
          <button type="submit" aria-label="Pesquisar" className={iconButton}><svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6" /><path d="m15 15 4 4" /></svg></button>
        </form>
        <button type="button" className={iconButton + (toolbar === 'filters' ? ' bg-blue-100' : '')} title="Filtros" aria-label="Filtros"
          aria-expanded={toolbar === 'filters'} onClick={() => openControls('filters')}><AccountIcon name="settings" /></button>
      </div>
      <div className={styles.reference}>
        <button type="button" className="flex min-h-11 min-w-0 flex-1 items-center gap-2 px-3 text-left text-xs font-bold text-slate-700 hover:text-blue-800 focus-visible:outline-2 focus-visible:outline-blue-700"
          aria-label={referenceLabel ? 'Alterar endereço' : 'Escolher endereço'} aria-expanded={toolbar === 'address'}
          onClick={() => openControls('address')}>
          <AccountIcon name="pin" className="size-4 shrink-0 text-blue-700" />
          <span className="min-w-0 truncate">{referenceLabel || 'Escolher endereço'}</span>
          <AccountIcon name="down" className="ml-auto size-4 shrink-0" />
        </button>
        <button type="button" className={iconButton} aria-label="Centralizar na referência" title="Centralizar na referência"
          disabled={!center} onClick={() => setCameraRequest({ point: center, zoom: INITIAL_ZOOM })}><AccountIcon name="pin" className="size-[18px]" /></button>
        <button type="button" className={iconButton} aria-label="Minha localização" title="Minha localização" aria-busy={positioning}
          disabled={positioning} onClick={locate}><svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><circle cx="12" cy="12" r="7" /><circle cx="12" cy="12" r="2" fill="currentColor" /><path d="M12 2v3m0 14v3M2 12h3m14 0h3" /></svg></button>
      </div>
      {toolbar === 'address' && onLocationChange ? <div className={styles.toolbarPanel}>
        <ServiceLocationPicker uid={uid} value={location} onChange={chooseLocation} label="Endereço do serviço" includeAccuracy
          mapCenter={mapCenter ? { lat: mapCenter[0], lng: mapCenter[1] } : undefined} />
      </div> : null}
      {toolbar === 'filters' ? <div className={styles.toolbarPanel + ' flex flex-wrap gap-2'}>
        <select aria-label="Filtrar categoria" value={categoryId} onChange={(event) => { setSelection([]); onCategoryChange?.(event.target.value) }}
          className="min-h-11 min-w-0 flex-1 rounded-xl border border-slate-200 bg-white px-2 text-sm text-slate-800">
          <option value="">Todas as categorias</option>
          {CATEGORIES.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
        </select>
        {onModeFilterChange ? <select aria-label="Modalidade de trabalho" value={modeFilter} onChange={(event) => { setSelection([]); onModeFilterChange(event.target.value) }}
          className={'min-h-11 rounded-xl border border-slate-200 px-2 text-sm font-semibold ' +
            (modeFilter === 'corre' ? 'bg-amber-100 text-amber-950' : 'bg-blue-100 text-blue-900')}>
          {Object.entries(WORK_MODALITIES).map(([mode, { label }]) => <option key={mode} value={mode}>{label}</option>)}
        </select> : null}
        <button type="button" className={button} onClick={() => setToolbar('')}>Concluir</button>
      </div> : null}
      {positioning || gpsError ? <p role={gpsError ? 'alert' : 'status'} className={styles.toolbarPanel + ' text-xs text-slate-700'}>
        {gpsError || 'Consultando localização…'}
      </p> : null}
      {mapCenter ? <MapTileFeedback status={tileStatus} onBack={onClose} /> : null}
    </header>
    <ResultSheet snap={snap} setSnap={setSnap} markers={markers} selected={selected}
      onPick={pickMarker} onSelect={onSelect} orders={orders} error={error} loading={loading} ready={Boolean(reference)}
      gps={currentFix} groupCount={selection.length} hasMore={hasMore} onLoadMore={onLoadMore} onRetry={onRetry} />
  </dialog>
}
