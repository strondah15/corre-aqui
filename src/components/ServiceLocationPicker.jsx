'use client'

import { useEffect, useRef, useState } from 'react'
import { auth, database } from '@/lib/firebase'
import { get, limitToLast, query, ref } from '@/lib/firebaseDebug'
import { clientAddressCoverage, serviceCoordinates, WORK_REQUEST_MESSAGES } from '@/lib/professionalAvailability'

export default function ServiceLocationPicker({ uid, area, value, onChange }) {
  const [addresses, setAddresses] = useState([])
  const [error, setError] = useState('')
  const [locating, setLocating] = useState(false)
  const active = useRef(false)

  useEffect(() => {
    const user = auth.currentUser
    let disposed = false
    active.current = true
    if (uid && user?.uid === uid) {
      get(query(ref(database, 'enderecos/' + uid), limitToLast(25))).then((snapshot) => {
        if (disposed || auth.currentUser !== user) return
        setAddresses(Object.entries(snapshot.val() || {}).map(([id, address]) => ({
          id, label: address?.nomeLocal || address?.nome || 'Endereço salvo', point: serviceCoordinates(address),
        })))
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
      if (point) onChange({ point, request: { point } })
      else setError('Não conseguimos identificar a posição. Escolha um endereço salvo.')
      setLocating(false)
    }, () => {
      if (!active.current || auth.currentUser !== user) return
      setError('Não foi possível usar sua localização. Confira a permissão ou escolha um endereço salvo.')
      setLocating(false)
    }, { timeout: 8000, maximumAge: 30_000 })
  }

  const coverage = clientAddressCoverage(area, value?.point)
  return <section className="space-y-2 border-t border-slate-100 pt-3">
    <label className="block text-sm font-bold text-slate-900">Local do atendimento
      <select className="mt-1 min-h-11 w-full rounded-lg border border-slate-300 bg-white px-2 text-sm text-slate-900" disabled={locating}
        value={value?.request.addressId || (value?.request.point ? 'current-position' : '')}
        onChange={(event) => {
          const address = addresses.find(({ id }) => id === event.target.value)
          onChange(address?.point ? { point: address.point, request: { addressId: address.id } } : null)
        }}>
        <option value="">Escolha um endereço salvo</option>
        {value?.request.point ? <option value="current-position">Posição atual</option> : null}
        {addresses.map((address) => <option key={address.id} value={address.id} disabled={!address.point}>
          {address.label}{address.point ? '' : ' · sem localização'}
        </option>)}
      </select>
    </label>
    <button type="button" onClick={usePosition} disabled={locating} className="min-h-11 text-sm font-bold text-blue-800 disabled:opacity-50">{locating ? 'Consultando localização…' : 'Usar minha posição atual'}</button>
    {error ? <p role="alert" className="text-xs text-rose-800">{error}</p> : null}
    {coverage === 'outside' ? <p role="alert" className="text-xs font-bold text-rose-800">{WORK_REQUEST_MESSAGES.work_address_outside_radius}</p> : null}
    {coverage === 'inside' ? <p role="status" className="text-xs font-semibold text-emerald-800">Local dentro da área de atendimento.</p> : null}
    <p className="text-xs leading-relaxed text-slate-600">A localização é usada para verificar a área. Combine os detalhes do endereço pelo chat.</p>
  </section>
}
