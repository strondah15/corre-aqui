'use client'

import { useEffect, useMemo } from 'react'
import { TileLayer } from 'react-leaflet'
import { mapTileProvider, observeMapTiles } from '@/lib/mapTileProvider'

const mapTileMessages = {
  slow: 'O mapa está demorando para carregar.',
  partial: 'Parte do mapa não carregou.',
  unavailable: 'Não foi possível carregar o mapa.',
}

export default function MapBasemap({ onStatusChange }) {
  const observer = useMemo(() => observeMapTiles(onStatusChange), [onStatusChange])
  useEffect(() => observer.dispose, [observer])
  return <TileLayer {...mapTileProvider} eventHandlers={observer.eventHandlers} />
}

export function MapTileFeedback({ status, onBack, backLabel = 'Voltar à lista' }) {
  const message = mapTileMessages[status]
  if (!message) return null

  return <div className="flex flex-wrap items-center gap-x-3 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-950">
    <p role="status">{message}</p>
    {onBack ? <button type="button" onClick={onBack} className="min-h-10 font-bold underline">{backLabel}</button> : null}
  </div>
}
