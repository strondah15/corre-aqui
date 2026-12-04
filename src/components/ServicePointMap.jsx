'use client'

import { useEffect, useRef, useState } from 'react'
import { CircleMarker, MapContainer, useMap, useMapEvents } from 'react-leaflet'
import { serviceCoordinates } from '@/lib/professionalAvailability'
import MapBasemap, { MapTileFeedback } from './MapBasemap'
import './leafletMap.css'

const defaultView = [-15.78, -47.93]

function MapSelection({ center, enabled, onChange, onConfirm }) {
  const map = useMap()
  const { lat, lng } = serviceCoordinates(center) || {}
  useEffect(() => {
    if (lat != null && lng != null) map.setView([lat, lng], 13)
  }, [map, lat, lng])
  useMapEvents({ click: ({ latlng }) => {
    if (enabled) onChange(serviceCoordinates({ lat: latlng.lat, lng: latlng.lng }))
  } })
  useEffect(() => {
    if (!enabled) return
    const container = map.getContainer()
    const applyCenter = (event) => {
      if (event.key !== 'Enter' || event.target !== container) return
      event.preventDefault()
      const center = map.getCenter().wrap()
      const point = serviceCoordinates({ lat: center.lat, lng: center.lng })
      if (point) onConfirm(point)
    }
    container.addEventListener('keydown', applyCenter)
    return () => container.removeEventListener('keydown', applyCenter)
  }, [enabled, map, onConfirm])
  return null
}

export default function ServicePointMap({ center, onSelect, onClose }) {
  const [selected, setSelected] = useState(null)
  const [tileStatus, setTileStatus] = useState('loading')
  const [cityQuery, setCityQuery] = useState('')
  const [cities, setCities] = useState(null)
  const [viewport, setViewport] = useState(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState(false)
  const request = useRef(null)
  useEffect(() => () => request.current?.abort(), [])

  async function findCity(id) {
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    setPending(true)
    setError(false)
    try {
      const params = new URLSearchParams(id ? { id } : { q: cityQuery.trim() })
      const response = await fetch('/api/professional-availability/regions?' + params, { signal: controller.signal })
      if (!response.ok) throw new Error('region_unavailable')
      const { data } = await response.json()
      if (controller.signal.aborted) return
      if (id) {
        setViewport(data.center)
        setCityQuery(data.label)
        setCities(null)
        setSelected(null)
      } else setCities(data)
    } catch {
      if (!controller.signal.aborted) setError(true)
    } finally {
      if (!controller.signal.aborted) setPending(false)
    }
  }

  const start = serviceCoordinates(center)
  const readyToSelect = tileStatus === 'ready'
  return <div className="space-y-2">
    <div className="flex gap-2">
      <input aria-label="Município no mapa" value={cityQuery} onChange={(event) => setCityQuery(event.target.value)} maxLength={80} placeholder="Município ou UF"
        onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); if (cityQuery.trim().length >= 2) void findCity() } }}
        className="min-h-11 min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-2 text-base text-slate-900" />
      <button type="button" onClick={() => findCity()} disabled={pending || cityQuery.trim().length < 2}
        className="min-h-11 px-2 text-sm font-bold text-blue-800 disabled:opacity-45">Buscar no mapa</button>
    </div>
    {error ? <p role="alert" className="text-xs text-rose-800">Não foi possível consultar o município.</p> : null}
    {cities?.length === 0 ? <p className="text-xs text-slate-600">Nenhum município encontrado.</p> : null}
    {cities?.length ? <ul className="max-h-36 divide-y divide-slate-100 overflow-auto">
      {cities.map(({ id, label }) => <li key={id}><button type="button" className="min-h-11 w-full text-left text-sm text-blue-900" disabled={pending} onClick={() => findCity(id)}>{label}</button></li>)}
    </ul> : null}
    <p className="text-xs text-slate-600">Toque no mapa para marcar um ponto. Pelo teclado, mova o mapa e pressione Enter para confirmar o centro.</p>
    <MapTileFeedback status={tileStatus} onBack={onClose} backLabel="Fechar mapa e voltar ao formulário" />
    <div className="relative isolate overflow-hidden rounded-lg border border-slate-200 bg-slate-100">
      <MapContainer center={start ? [start.lat, start.lng] : defaultView} zoom={start ? 13 : 4} scrollWheelZoom={false} className="h-56 w-full">
        <MapBasemap onStatusChange={setTileStatus} />
        <MapSelection center={viewport || center} enabled={readyToSelect} onChange={setSelected} onConfirm={onSelect} />
        {selected ? <CircleMarker center={[selected.lat, selected.lng]} radius={8} pathOptions={{ color: '#1d4ed8', fillOpacity: 1, fillColor: '#2563eb' }} /> : null}
      </MapContainer>
    </div>
    <button type="button" onClick={() => readyToSelect && selected && onSelect(selected)} disabled={!readyToSelect || !selected}
      className="min-h-11 rounded-full bg-blue-700 px-3 text-sm font-bold text-white disabled:opacity-45">Confirmar ponto</button>
  </div>
}
