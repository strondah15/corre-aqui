'use client'

import { useEffect, useRef, useState } from 'react'
import { auth, database } from '@/lib/firebase'
import { createPrivateRequest, resolveContractableService } from '@/lib/privateRequests'
import {
  canStartWorkNow, DEFAULT_WORK_TIME_ZONE, describeProfessionalHours, nextWorkWindow,
  SERVICE_MODES, validateWorkAppointment, workLocalDateTime, workServiceModes, WORK_REQUEST_MESSAGES,
} from '@/lib/professionalAvailability'
import { useProfessionalAvailability } from '@/lib/useProfessionalAvailability'
import { fetchAccountData } from '@/lib/accountClient'
import { classifyOrderWork, WORK_MODALITY_MESSAGES } from '@/lib/workModalities'
import { AccountIcon } from './AccountNavigation'
import ServiceLocationPicker from './ServiceLocationPicker'

const field = 'mt-1 min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-2.5 text-base text-slate-950 focus:border-blue-700 focus:outline-blue-700'
const durations = [['30min', '30 minutos'], ['1h', '1 hora'], ['2h', '2 horas'], ['4h', '4 horas'], ['1 dia', '1 dia']]

function initialSlot(schedule, now) {
  const timeZone = schedule?.timeZone || DEFAULT_WORK_TIME_ZONE
  const cursor = Math.ceil((now + 60_000) / 900_000) * 900_000
  let next = nextWorkWindow(schedule, cursor)
  if (next && next.closes - Math.max(next.opens, cursor) < 3_600_000) next = nextWorkWindow(schedule, next.closes)
  if (next) {
    const { date, time } = workLocalDateTime(Math.max(next.opens, cursor), timeZone)
    return { date, time }
  }
  return { date: workLocalDateTime(now + 86_400_000, timeZone).date, time: '09:00' }
}

function RequestForm({ uid, type, provider, service, availability, initialLocation, busy, begin, end, onCreated, onClose }) {
  const scheduled = type === 'agendamento'
  const schedule = availability.schedule
  const area = availability.area
  const timeZone = schedule?.timeZone || DEFAULT_WORK_TIME_ZONE
  const [slot, setSlot] = useState(() => initialSlot(schedule, Date.now()))
  const [duration, setDuration] = useState('1h')
  const [description, setDescription] = useState('')
  const [amount, setAmount] = useState('')
  const modes = workServiceModes(area, service)
  const [selectedMode, setSelectedMode] = useState('')
  const [place, setPlace] = useState(initialLocation || null)
  const [verification, setVerification] = useState(null)
  const [coverageRetry, setCoverageRetry] = useState(0)
  const [error, setError] = useState('')
  const mode = modes.length === 1 ? modes[0] : selectedMode
  const needsLocation = mode === 'client_address' && area?.radiusKm > 0
  const providerId = provider.uid || provider.id
  const addressKey = needsLocation && place?.request ? JSON.stringify(place.request) : ''
  const coverage = !needsLocation ? 'inside' : !addressKey ? 'unknown'
    : verification?.key === addressKey && verification.retry === coverageRetry ? verification.coverage : 'checking'
  useEffect(() => {
    if (!addressKey) return
    const controller = new AbortController()
    const setCoverage = (coverage) => {
      if (!controller.signal.aborted) setVerification({ key: addressKey, retry: coverageRetry, coverage })
    }
    fetchAccountData(uid, '/api/professional-availability', {
      method: 'POST', body: { professionalId: providerId, location: JSON.parse(addressKey) }, signal: controller.signal,
    }).then(({ data }) => setCoverage(data?.coverage || 'unknown')).catch(() => setCoverage('error'))
    return () => controller.abort()
  }, [addressKey, coverageRetry, providerId, uid])
  const now = Date.now()
  let availabilityError = ''
  if (scheduled && !availability.agendaOpen) availabilityError = WORK_REQUEST_MESSAGES.professional_agenda_closed
  if (!scheduled && !availability.acceptsImmediate) availabilityError = WORK_REQUEST_MESSAGES.professional_work_paused
  else if (!scheduled && !canStartWorkNow(schedule, now)) availabilityError = WORK_REQUEST_MESSAGES.work_hours_closed
  if (area && !modes.length) availabilityError = WORK_REQUEST_MESSAGES.work_mode_unavailable
  if (classifyOrderWork(service).requiresQualification) availabilityError = WORK_MODALITY_MESSAGES.work_qualification_unavailable
  let slotError = ''
  if (scheduled && slot.date && slot.time) {
    try { validateWorkAppointment(schedule, { data: slot.date, hora: slot.time, duracao: duration }, now) }
    catch (problem) { slotError = WORK_REQUEST_MESSAGES[problem.code] || WORK_REQUEST_MESSAGES.work_appointment_invalid }
  }

  async function send(event) {
    event.preventDefault()
    if (availabilityError || slotError || (area && !mode) || coverage !== 'inside' || !begin()) return
    setError('')
    try {
      const user = auth.currentUser
      if (!uid || user?.uid !== uid) throw new Error('Entre novamente para enviar a solicitação.')
      const request = await createPrivateRequest({
        database,
        cliente: { uid, nome: user.displayName || 'Cliente', fotoURL: user.photoURL || '' },
        profissional: provider, servico: service, tipo: type,
        serviceMode: mode || undefined, serviceLocation: needsLocation ? place?.request : undefined,
        agendamento: {
          ...(scheduled ? { data: slot.date, hora: slot.time, duracao: duration } : {}),
          descricao: description, valor: amount,
        },
      })
      if (auth.currentUser === user) { onCreated?.(request); onClose?.() }
    } catch (problem) {
      if (problem.code !== 'client_direct_subscription_required') setError(problem.message || 'Não foi possível enviar a solicitação. Tente novamente.')
    } finally { end() }
  }

  const hours = describeProfessionalHours(availability, now)
  const contact = provider.allowPublicContact === true
    ? String(provider.profissional?.whatsapp || provider.profWhats || provider.whatsapp || '').replace(/\D/g, '') : ''
  const contactNumber = contact.length === 10 || contact.length === 11 ? '55' + contact : contact
  return <form onSubmit={send} className="space-y-4">
    <div className="border-b border-slate-200 pb-3">
      <h3 className="text-base font-black text-blue-950">{provider.nome || 'Profissional'}</h3>
      <p className="text-sm text-slate-700">{service.nome || service.titulo || 'Serviço solicitado'}</p>
      {hours ? <p className="mt-1 text-xs font-bold text-blue-800">{hours}</p> : null}
    </div>

    {area ? <div>
      <label className="block text-sm font-bold text-slate-900">Modalidade de atendimento
        <select value={mode} disabled={modes.length < 2} className={field} onChange={(event) => {
          setSelectedMode(event.target.value)
          setError('')
        }}>
          {modes.length !== 1 ? <option value="">Escolha uma opção</option> : null}
          {modes.map((item) => <option key={item} value={item}>{SERVICE_MODES[item]}</option>)}
        </select>
      </label>
      {mode === 'client_address' && area.radiusKm === 0 ? <p className="mt-1 text-xs text-slate-600">Atendimento sem limite de distância.</p> : null}
      {needsLocation ? <p className="mt-1 text-xs text-slate-600">Até {area.radiusKm} km da base de atendimento, em linha reta.</p> : null}
      {mode === 'own_location' ? <p className="mt-1 text-xs text-slate-600">Combine o endereço pelo chat após a resposta do profissional.</p> : null}
    </div> : null}
    {needsLocation ? <>
      <ServiceLocationPicker uid={uid} value={place} onChange={(location) => { setPlace(location); setError(''); setCoverageRetry((value) => value + 1) }} />
      {coverage === 'checking' ? <p role="status" className="text-xs text-slate-600">Verificando área de atendimento…</p> : null}
      {coverage === 'inside' ? <p role="status" className="text-xs font-bold text-blue-800">Endereço dentro da área de atendimento.</p> : null}
      {coverage === 'outside' ? <div className="text-sm text-rose-800">
        <p role="status">{WORK_REQUEST_MESSAGES.work_address_outside_radius}</p>
        {/^[1-9]\d{11,14}$/.test(contactNumber) ? <a className="inline-flex min-h-11 items-center font-bold text-blue-800" href={'https://wa.me/' + contactNumber} target="_blank" rel="noopener noreferrer">Consultar disponibilidade pelo WhatsApp</a> : null}
      </div> : null}
      {coverage === 'unknown' ? <p className="text-xs text-slate-600">{addressKey ? 'A área deste profissional ainda não pôde ser confirmada.' : 'Selecione o endereço onde o serviço será realizado.'}</p> : null}
      {coverage === 'error' ? <p role="alert" className="text-xs text-rose-800">Não foi possível verificar a área. <button type="button" className="min-h-11 font-bold text-blue-800" onClick={() => setCoverageRetry((value) => value + 1)}>Tentar novamente</button></p> : null}
    </> : null}

    {scheduled ? <section className="space-y-2 border-t border-slate-100 pt-3">
      <p className="text-sm font-bold text-slate-900">Data e horário</p>
      <p className="text-xs text-slate-600">Fuso do atendimento {timeZone}. O agendamento depende da confirmação do profissional.</p>
      <div className="grid grid-cols-2 gap-2">
        <label className="text-xs font-bold text-slate-800">Data do serviço<input className={field} type="date" required min={workLocalDateTime(now, timeZone).date}
          value={slot.date} onChange={(event) => setSlot({ ...slot, date: event.target.value })} /></label>
        <label className="text-xs font-bold text-slate-800">Horário do serviço<input className={field} type="time" required
          value={slot.time} onChange={(event) => setSlot({ ...slot, time: event.target.value })} /></label>
      </div>
      <label className="block text-xs font-bold text-slate-800">Duração prevista<select className={field} value={duration} onChange={(event) => setDuration(event.target.value)}>
        {durations.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>
      {slotError ? <p role="alert" className="text-xs font-bold text-rose-800">{slotError}</p> : null}
    </section> : null}

    <label className="block text-sm font-bold text-slate-900">Descreva o serviço
      <textarea className={field + ' py-2'} rows={3} maxLength={200} value={description} onChange={(event) => setDescription(event.target.value)} placeholder="Ex.: preciso instalar uma torneira." />
    </label>
    {scheduled ? <div>
      <label className="block text-sm font-bold text-slate-900">Valor pretendido (opcional)
        <input maxLength={80} className={field} value={amount} inputMode="decimal" onChange={(event) => setAmount(event.target.value)} placeholder="A combinar" />
      </label>
      <div className="mt-1 flex flex-wrap gap-1.5">
        {['R$ 50', 'R$ 100', 'R$ 150'].map((preset) => <button type="button" key={preset} onClick={() => setAmount(preset)} aria-pressed={amount === preset}
          className="min-h-10 rounded-full border border-blue-100 px-3 text-xs font-bold text-blue-800 aria-pressed:bg-blue-100">{preset}</button>)}
      </div>
    </div> : null}
    {error || availabilityError ? <p role="alert" className="rounded-lg bg-rose-50 p-2 text-sm text-rose-800">{error || availabilityError}</p> : null}
    <button type="submit" disabled={busy || Boolean(availabilityError || slotError) || (Boolean(area) && !mode) || coverage !== 'inside'}
      className="min-h-11 w-full rounded-full bg-blue-700 px-4 text-sm font-black text-white hover:bg-blue-800 disabled:opacity-45">
      {busy ? 'Enviando…' : 'Enviar solicitação'}
    </button>
  </form>
}

export default function ModalAgenda({ open, onClose, profissional, servico = null, tipo = 'agendamento', initialLocation, onCreated }) {
  const uid = auth.currentUser?.uid || ''
  const id = profissional?.uid || profissional?.id || ''
  const policies = useProfessionalAvailability(uid, open && id ? [id] : [])
  const [busy, setBusy] = useState(false)
  const locked = useRef(false)
  const back = useRef(null)
  const close = () => { if (!locked.current) onClose?.() }
  useEffect(() => { if (open) back.current?.focus() }, [open])
  if (!open || !profissional) return null
  const service = resolveContractableService(profissional, servico)
  const availability = policies.data[id]
  const title = tipo === 'agendamento' ? 'Agendar serviço' : 'Solicitar serviço'

  return <div className="fixed inset-0 z-[999999] flex items-end justify-center bg-slate-900/40 p-2 sm:items-center" onMouseDown={(event) => {
    if (event.target === event.currentTarget) close()
  }}>
    <section role="dialog" aria-modal="true" aria-label={title} data-work-request={tipo}
      onKeyDown={(event) => { if (event.key === 'Escape') close() }}
      className="flex max-h-[96dvh] w-full max-w-md flex-col overflow-hidden rounded-2xl bg-white text-slate-950">
      <header className="flex shrink-0 items-center gap-3 border-b border-slate-200 px-3 py-2.5">
        <button ref={back} type="button" onClick={close} disabled={busy} aria-label="Voltar" className="grid size-11 place-items-center rounded-full bg-blue-50 text-blue-800"><AccountIcon name="back" /></button>
        <h2 className="border-l-[3px] border-[#ffd21a] pl-2 text-lg font-black">{title}</h2>
      </header>
      <div className="overflow-y-auto px-3 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))]">
        {!uid ? <p role="alert" className="text-sm text-slate-700">Entre para enviar uma solicitação.</p>
          : !service ? <p role="alert" className="text-sm text-slate-700">Escolha um serviço ativo no portfólio.</p>
          : policies.loading ? <p role="status" className="text-sm text-slate-600">Consultando disponibilidade…</p>
          : policies.error ? <p role="alert" className="text-sm text-rose-800">Não foi possível consultar a disponibilidade. <button type="button" className="min-h-11 font-bold text-blue-800" onClick={policies.reload}>Tentar novamente</button></p>
          : availability ? <RequestForm key={[uid, id, tipo, service.id].join(':')} uid={uid} type={tipo} provider={profissional} service={service}
            availability={availability} initialLocation={initialLocation} busy={busy} onCreated={onCreated} onClose={onClose}
            begin={() => { if (locked.current) return false; locked.current = true; setBusy(true); return true }}
            end={() => { locked.current = false; setBusy(false) }} />
          : <p role="alert" className="text-sm text-slate-700">Este perfil não está disponível para novas solicitações.</p>}
      </div>
    </section>
  </div>
}
