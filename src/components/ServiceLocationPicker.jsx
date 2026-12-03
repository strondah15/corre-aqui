'use client'

import dynamic from 'next/dynamic'
import { useEffect, useRef, useState } from 'react'
import { auth, database } from '@/lib/firebase'
import { get, limitToLast, query, ref } from '@/lib/firebaseDebug'
import { serviceCoordinates } from '@/lib/professionalAvailability'

const ServicePointMap = dynamic(() => import('./ServicePointMap'), {
  ssr: false,
  loading: () => <p role="status" className="py-2 text-sm text-slate-600">Carregando mapa…</p>,
})
const link = 'min-h-11 px-1 text-sm font-bold text-blue-800 disabled:opacity-50'

export default function ServiceLocationPicker({ uid, value, onChange, label = 'Local do atendimento', mapCenter }) {
  const [list, setList] = useState(null)
  const [error, setError] = useState('')
  const [locating, setLocating] = useState(false)
  const [mapOpen, setMapOpen] = useState(false)
  const active = useRef(false)

  useEffect(() => {
    const user = auth.currentUser
    let disposed = false
    active.current = true
    if (uid && user?.uid === uid) {
      get(query(ref(database, 'enderecos/' + uid), limitToLast(25))).then((snapshot) => {
        if (disposed || auth.currentUser !== user) return
        setList({ uid, rows: Object.entries(snapshot.val() || {}).map(([id, address]) => ({
          id,
          label: [address?.nomeLocal || address?.nome || 'Endereço salvo', address?.rua, address?.cidade].filter(Boolean).join(' · '),
          point: serviceCoordinates(address),
        })) })
      }).catch(() => {
        if (!disposed && auth.currentUser === user) setError('Não foi possível consultar seus endereços salvos.')
      })
    }
    return () => { disposed = true; active.current = false }
  }, [uid])

  function usePosition() {
    if (!navigator.geolocation) { setError('A localização está indisponível neste navegador.'); return }
    const user = auth.currentUser
    setLocating(true)
    setError('')
    navigator.geolocation.getCurrentPosition(({ coords }) => {
      if (!active.current || auth.currentUser !== user || user?.uid !== uid) return
      const point = serviceCoordinates({ lat: coords.latitude, lng: coords.longitude })
      if (point) onChange({ label: 'Posição atual', source: 'gps', request: { point } })
      else setError('Não conseguimos identificar a posição. Escolha um endereço salvo ou marque o mapa.')
      setLocating(false)
    }, () => {
      if (!active.current || auth.currentUser !== user) return
      setError('Não foi possível usar sua localização. Escolha um endereço ou marque o mapa.')
      setLocating(false)
    }, { enableHighAccuracy: true, timeout: 8000, maximumAge: 30_000 })
  }

  const addresses = list?.uid === uid ? list.rows : []
  const selectedId = value?.request.addressId || (value?.request.point ? 'selected-point' : '')
  return <section className="space-y-2 border-t border-slate-100 pt-3">
    <label className="block text-sm font-bold text-slate-900">{label}
      <select className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-2 text-sm text-slate-900" disabled={locating}
        value={selectedId}
        onChange={(event) => {
          if (auth.currentUser?.uid !== uid || event.target.value === 'selected-point') return
          const address = addresses.find(({ id }) => id === event.target.value)
          onChange(address?.point ? { label: address.label, source: 'address', request: { addressId: address.id }, point: address.point } : undefined)
        }}>
        <option value="">Escolha um endereço salvo</option>
        {value?.request.point ? <option value="selected-point">{value.label}</option> : null}
        {value?.request.addressId && !addresses.some(({ id }) => id === value.request.addressId)
          ? <option value={value.request.addressId}>{value.label}</option> : null}
        {addresses.map((address) => <option key={address.id} value={address.id} disabled={!address.point}>
          {address.label}{address.point ? '' : ' · sem ponto no mapa'}
        </option>)}
      </select>
    </label>
    <div className="flex flex-wrap gap-x-3">
      <button type="button" onClick={usePosition} disabled={locating} className={link}>{locating ? 'Consultando localização…' : 'Usar posição atual'}</button>
      <button type="button" onClick={() => setMapOpen((open) => !open)} aria-expanded={mapOpen} className={link}>{mapOpen ? 'Fechar mapa' : 'Marcar no mapa'}</button>
    </div>
    {mapOpen ? <ServicePointMap center={mapCenter} onClose={() => setMapOpen(false)} onSelect={(point) => {
      if (auth.currentUser?.uid !== uid) return
      onChange({ label: 'Ponto marcado no mapa', source: 'map', request: { point } })
      setMapOpen(false)
    }} /> : null}
    {error ? <p role="alert" className="text-xs text-rose-800">{error}</p> : null}
  </section>
}
