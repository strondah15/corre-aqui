'use client'

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import dynamic from 'next/dynamic'
import L from 'leaflet'
import { CircleMarker, MapContainer, Marker, useMap, useMapEvents } from 'react-leaflet'
import { CATEGORIES } from '@/constants/categories'
import { mapPoint } from '@/lib/mapNavigationResources'
import { AccountIcon } from './AccountNavigation'
import { useSessionViewCache } from './SessionViewContext'
import MapBasemap, { MapTileFeedback } from './MapBasemap'
import { groupDiscoveryMarkers } from '@/lib/discoveryMapMarkers'
import './leafletMap.css'

const ServiceLocationPicker = dynamic(() => import('./ServiceLocationPicker'))
const INITIAL_ZOOM = 12
const MAP_MAX_ZOOM = 16
const CAMERA_TTL = 10 * 60_000
const EMPTY_MARKERS = []
const button = 'min-h-11 shrink-0 rounded-lg px-2.5 text-sm font-bold text-blue-800 hover:bg-blue-50 focus-visible:outline-2 focus-visible:outline-blue-700 disabled:opacity-50'

function MapViewport({ reference, cachedView, cache, cacheKey, referenceKey, centerRequest, onZoom }) {
  const map = useMap()
  const activeReference = useRef(referenceKey)
  const lastCenterRequest = useRef(centerRequest)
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
    if (lastCenterRequest.current !== centerRequest) {
      lastCenterRequest.current = centerRequest
      map.setView(reference, INITIAL_ZOOM, { animate: false })
    }
  }, [cachedView, centerRequest, map, reference, referenceKey])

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
  const label = count > 1 ? String(count) : orders ? marker.value || '•' : '•'
  const width = label.length > 2 ? Math.max(40, label.length * 7 + 14) : 30
  const element = document.createElement('span')
  element.className = 'flex h-full w-full items-center justify-center whitespace-nowrap rounded-full border-2 border-white px-1 text-[11px] font-extrabold shadow-md ' + (
    selected ? 'bg-blue-950 text-white' : orders ? 'bg-[#ffd61c] text-blue-950' : 'bg-blue-700 text-white'
  )
  element.textContent = label
  return L.divIcon({ className: '', html: element, iconSize: [width, 30], iconAnchor: [width / 2, 15] })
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

function MarkerSummary({ marker, orders }) {
  const distance = Number.isFinite(marker.distanceKm) && orders
    ? (marker.distanceKm === 0 ? 'menos de 1 km' : 'aprox. ' + marker.distanceKm.toLocaleString('pt-BR', { maximumFractionDigits: 1 }) + ' km')
    : ''
  const details = [marker.value, marker.category, distance, marker.label].filter(Boolean)
  return <div className="min-w-0 flex-1">
    <p className="truncate text-sm font-extrabold text-slate-950">{marker.title}</p>
    <p className="text-xs text-slate-600">{details.join(' · ')}</p>
  </div>
}

export default function DiscoveryMap({
  uid, kind, reference, location, onLocationChange,
  markers = EMPTY_MARKERS, loading, error, hasMore, onLoadMore, onRetry, onSelect, onClose,
  categoryId = '', onCategoryChange, modeFilter, onModeFilterChange,
}) {
  const orders = kind === 'orders'
  const panel = useRef(null)
  const cache = useSessionViewCache()
  const center = mapPoint(reference?.lat, reference?.lng)
  const referenceKey = center ? center.join(',') : ''
  const cacheKey = 'discovery-camera:' + kind
  const stored = cache?.get(cacheKey)
  const cachedView = stored?.referenceKey === referenceKey ? stored : null
  const [tileStatus, setTileStatus] = useState('loading')
  const [zoom, setZoom] = useState(cachedView?.zoom ?? INITIAL_ZOOM)
  const [centerRequest, setCenterRequest] = useState(0)
  const [changingLocation, setChangingLocation] = useState(false)
  const [selection, setSelection] = useState([])
  const chosen = markers.filter(({ id }) => selection.includes(id))
  const selectGroup = useCallback((items) => setSelection(items.map(({ id }) => id)), [])

  useEffect(() => {
    const dialog = panel.current
    if (!dialog?.open) dialog?.showModal()
    return () => { if (dialog?.open) dialog.close() }
  }, [])

  const back = () => onClose?.()
  const chooseLocation = (selected) => {
    onLocationChange?.(selected)
    setSelection([])
    if (selected) setChangingLocation(false)
  }

  return <dialog ref={panel} data-discovery-map={kind} aria-label={orders ? 'Mapa de pedidos' : 'Mapa de serviços'}
    onCancel={(event) => { event.preventDefault(); back() }}
    className="fixed inset-0 m-auto h-[100dvh] max-h-[100dvh] w-full max-w-none overflow-hidden bg-white text-slate-950 backdrop:bg-slate-900/40 sm:h-[min(90dvh,820px)] sm:w-[calc(100%_-_2rem)] sm:max-w-[950px] sm:rounded-2xl sm:shadow-xl">
    <div className="flex h-full min-h-0 flex-col">
      <header className="grid shrink-0 grid-cols-[44px_minmax(0,1fr)_44px] items-center gap-1 border-b border-slate-200 px-2 pt-[max(0.25rem,env(safe-area-inset-top))] pb-1">
        <button type="button" className={button + ' grid place-items-center'} title="Fechar" aria-label="Voltar à lista" onClick={back}><AccountIcon name="back" /></button>
        <h2 className="text-center text-sm font-extrabold sm:text-base">{orders ? 'Mapa de pedidos' : 'Mapa de serviços'}</h2>
        <button type="button" className={button + ' grid place-items-center'} aria-label="Centralizar na referência"
          title="Centralizar na referência" onClick={() => setCenterRequest((step) => step + 1)} disabled={!center}><AccountIcon name="pin" /></button>
      </header>
      <div className="shrink-0 border-b border-slate-200 px-3 py-2">
        <div className="flex min-h-9 flex-wrap items-center justify-between gap-1.5">
          <p className="min-w-0 flex-1 truncate text-[13px] font-semibold text-slate-700" title={reference?.label || location?.label}>
            {reference?.label || location?.label || (orders ? 'Área de atuação ainda não definida' : 'Endereço do serviço')}
          </p>
          {onLocationChange ? <button type="button" aria-expanded={changingLocation} className={button} onClick={() => setChangingLocation((open) => !open)}>
            {changingLocation ? 'Fechar endereços' : center || location ? 'Alterar endereço' : 'Escolher endereço'}
          </button> : null}
        </div>
        {changingLocation && onLocationChange ? (
          <div className="max-h-[39dvh] overflow-y-auto overscroll-contain">
            <ServiceLocationPicker uid={uid} value={location} onChange={chooseLocation} label="Endereço do serviço"
              mapCenter={center ? { lat: center[0], lng: center[1] } : undefined} />
          </div>
        ) : null}
        {center && (onCategoryChange || onModeFilterChange) ? <div className="mt-1 flex flex-wrap items-center gap-2">
          {onCategoryChange ? <select aria-label="Filtrar categoria" value={categoryId} onChange={(event) => { setSelection([]); onCategoryChange(event.target.value) }}
            className="min-h-10 min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-2 text-[13px] text-slate-800">
            <option value="">Todas as categorias</option>
            {CATEGORIES.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
          </select> : null}
          {onModeFilterChange ? <select aria-label="Tipo de serviço" value={modeFilter} onChange={(event) => { setSelection([]); onModeFilterChange(event.target.value) }}
            className="min-h-10 min-w-0 rounded-lg border border-slate-300 bg-white px-2 text-[13px] text-slate-800">
            <option value="profissional">Profissionais</option>
            <option value="corre">Corres</option>
          </select> : null}
        </div> : null}
      </div>

      {center ? (
        <div className="relative min-h-[110px] flex-1 bg-slate-100">
          <MapContainer center={cachedView?.center || center} zoom={cachedView?.zoom ?? INITIAL_ZOOM} minZoom={5} maxZoom={MAP_MAX_ZOOM}
            className="z-0 h-full w-full" scrollWheelZoom={false}>
            <MapBasemap onStatusChange={setTileStatus} />
            <MapViewport reference={center} cachedView={cachedView} cache={cache} cacheKey={cacheKey} referenceKey={referenceKey}
              centerRequest={centerRequest} onZoom={setZoom} />
            <CircleMarker center={center} radius={6} pathOptions={{ color: 'white', weight: 2, fillColor: '#2563eb', fillOpacity: 1 }} interactive={false} />
            <MapMarkers markers={markers} zoom={zoom} selectedId={chosen[0]?.id} orders={orders} onSelectGroup={selectGroup} />
          </MapContainer>
          <div className="absolute inset-x-3 top-3 z-10 pl-10 sm:left-auto">
            <MapTileFeedback status={tileStatus} onBack={back} backLabel="Voltar à lista" />
          </div>
        </div>
      ) : (
        <div className="grid min-h-[96px] flex-1 place-items-center bg-slate-50 px-4 py-3 text-center text-sm text-slate-600">
          <div>
            <p role={error ? 'alert' : 'status'}>{loading ? 'Carregando a região…' : error || (orders ? 'Configure sua área de atendimento para encontrar pedidos no mapa.' : 'Escolha o local onde o serviço vai acontecer.')}</p>
            {error && onRetry ? <button type="button" className={button} onClick={onRetry}>Tentar novamente</button> : null}
          </div>
        </div>
      )}

      <footer data-discovery-details className="max-h-[29dvh] shrink-0 overflow-y-auto overscroll-contain border-t border-slate-200 bg-white px-3 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
        {center ? <div className="flex flex-wrap items-center justify-between gap-1.5">
          <p className="text-xs text-slate-600">{loading ? 'Consultando resultados…' : error || (!markers.length ? 'Nenhum resultado com localização disponível nesta página.' : 'Marcadores por área aproximada.')}</p>
          {error && onRetry ? <button type="button" className={button} onClick={onRetry}>Tentar novamente</button> : null}
          {hasMore ? <button type="button" className={button} disabled={loading} onClick={onLoadMore}>Mais resultados</button> : null}
        </div> : null}
        {chosen.length > 1 ? <p className="mt-1 text-xs font-bold text-slate-800">{chosen.length} resultados nesta área</p> : null}
        {chosen.length ? <ul className="divide-y divide-slate-100">
          {chosen.map((marker) => <li key={marker.id} className="flex items-center gap-2 py-1.5">
            <MarkerSummary marker={marker} orders={orders} />
            <button type="button" className={button + ' bg-blue-50'} onClick={() => onSelect?.(marker)}>{orders ? 'Ver pedido' : 'Ver ficha'}</button>
          </li>)}
        </ul> : null}
      </footer>
    </div>
  </dialog>
}
