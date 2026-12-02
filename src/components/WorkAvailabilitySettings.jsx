'use client'

import { useEffect, useRef, useState } from 'react'
import { fetchAccountData } from '@/lib/accountClient'
import { DEFAULT_WORK_TIME_ZONE, normalizeServiceArea, normalizeWorkSchedule, SERVICE_MODES, validWorkTimeZone, WORK_DAYS } from '@/lib/professionalAvailability'
import { AccountIcon, AccountRow } from './AccountNavigation'
import ServiceLocationPicker from './ServiceLocationPicker'

const endpoint = '/api/account/work-preferences'
const fieldClass = 'min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-2.5 text-base text-slate-950 focus:border-blue-700 focus:outline-blue-700'
const primaryClass = 'min-h-11 rounded-full bg-blue-700 px-4 text-sm font-black text-white hover:bg-blue-800 disabled:opacity-45'
const secondaryClass = 'min-h-11 rounded-lg px-2.5 text-sm font-bold text-blue-800 hover:bg-blue-50 disabled:opacity-45'
const timeZones = [
  ['America/Sao_Paulo', 'Brasília (São Paulo)'], ['America/Manaus', 'Manaus'],
  ['America/Rio_Branco', 'Rio Branco'], ['America/Noronha', 'Fernando de Noronha'],
  ['America/Cuiaba', 'Cuiabá'], ['America/Campo_Grande', 'Campo Grande'],
  ['America/Porto_Velho', 'Porto Velho'], ['America/Boa_Vista', 'Boa Vista'],
  ['America/Recife', 'Recife'], ['America/Fortaleza', 'Fortaleza'], ['America/Bahia', 'Salvador'],
  ['America/Belem', 'Belém'], ['America/Santarem', 'Santarém'],
  ['America/Araguaina', 'Araguaína'], ['America/Maceio', 'Maceió'], ['America/Eirunepe', 'Eirunepé'],
]
const editingDays = [...WORK_DAYS.slice(1), WORK_DAYS[0]]

function scheduleDraft(record) {
  const deviceZone = Intl.DateTimeFormat().resolvedOptions().timeZone
  return {
    mode: record?.mode || 'flexible',
    timeZone: record?.timeZone || (validWorkTimeZone(deviceZone) ? deviceZone : DEFAULT_WORK_TIME_ZONE),
    days: record?.days || Object.fromEntries(WORK_DAYS.map(([key]) => [
      key, ['sun', 'sat'].includes(key) ? { mode: 'closed' } : { mode: 'hours', start: '09:00', end: '18:00' },
    ])),
  }
}

function WeeklySchedule({ value, change }) {
  const zones = timeZones.some(([zone]) => zone === value.timeZone) ? timeZones : [...timeZones, [value.timeZone, value.timeZone]]
  function updateDay(key, next) {
    change({ ...value, days: { ...value.days, [key]: next } })
  }
  return <>
    <label className="block text-sm font-bold text-slate-800">
      Horários de atendimento
      <select className={fieldClass} value={value.mode} onChange={(event) => change({ ...value, mode: event.target.value })}>
        <option value="flexible">Sem horário fixo</option>
        <option value="weekly">Definir por dia da semana</option>
      </select>
    </label>
    <label className="block text-sm font-bold text-slate-800">
      Fuso horário do atendimento
      <select className={fieldClass} value={value.timeZone} onChange={(event) => change({ ...value, timeZone: event.target.value })}>
        {zones.map(([zone, label]) => <option key={zone} value={zone}>{label}</option>)}
      </select>
    </label>
    {value.mode === 'weekly' ? <div className="divide-y divide-slate-100">
      {editingDays.map(([key, label]) => {
        const day = value.days[key]
        return <div key={key} className="grid grid-cols-[minmax(0,.65fr)_minmax(0,1fr)] items-center gap-x-2 gap-y-2 py-2">
          <label htmlFor={'work-day-' + key} className="text-sm font-bold text-slate-800">{label}</label>
          <select id={'work-day-' + key} className={fieldClass} value={day.mode} onChange={(event) => {
            const mode = event.target.value
            updateDay(key, mode === 'hours' ? { mode, start: '09:00', end: '18:00' } : { mode })
          }}>
            <option value="hours">Horário definido</option>
            <option value="closed">Sem atendimento</option>
            <option value="flexible">Sem horário fixo</option>
          </select>
          {day.mode === 'hours' ? <div className="col-span-2 grid grid-cols-2 gap-2">
            <label className="text-xs text-slate-700">Início<input aria-label={'Início de ' + label} type="time" required value={day.start} onChange={(event) => updateDay(key, { ...day, start: event.target.value })} className={fieldClass} /></label>
            <label className="text-xs text-slate-700">Término<input aria-label={'Término de ' + label} type="time" required value={day.end} onChange={(event) => updateDay(key, { ...day, end: event.target.value })} className={fieldClass} /></label>
          </div> : null}
        </div>
      })}
      <p className="pt-2 text-xs leading-relaxed text-slate-600">Quando o término é anterior ao início, o atendimento continua até o dia seguinte.</p>
    </div> : null}
  </>
}

function RegionPicker({ city, selected, onPick }) {
  const [query, setQuery] = useState(city || '')
  const [results, setResults] = useState(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(false)
  const request = useRef(null)
  useEffect(() => () => request.current?.abort(), [])

  async function search() {
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    setLoading(true)
    setResults(null)
    setError(false)
    try {
      const response = await fetch('/api/professional-availability/regions?q=' + encodeURIComponent(query.trim()), { signal: controller.signal })
      if (!response.ok) throw new Error('region_search_failed')
      const { data } = await response.json()
      if (!controller.signal.aborted) setResults(data)
    } catch {
      if (!controller.signal.aborted) setError(true)
    } finally {
      if (!controller.signal.aborted) setLoading(false)
    }
  }

  return <div>
    <label htmlFor="work-region-query" className="text-sm font-bold text-slate-800">Município de referência</label>
    {selected ? <p className="mt-1 flex items-center gap-1.5 text-sm font-bold text-blue-900"><AccountIcon name="pin" className="size-4" />{selected}</p> : null}
    <div className="mt-1 flex gap-1.5">
      <input id="work-region-query" value={query} onChange={(event) => setQuery(event.target.value)} maxLength={80} placeholder="Município ou UF" className={fieldClass}
        onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); if (query.trim().length >= 2) void search() } }} />
      <button type="button" disabled={loading || query.trim().length < 2} onClick={search} className={secondaryClass}>{loading ? 'Buscando…' : 'Buscar'}</button>
    </div>
    {error ? <p role="alert" className="mt-1 text-xs text-rose-800">Não foi possível consultar os municípios. Tente novamente.</p> : null}
    {results?.length === 0 ? <p className="mt-1 text-xs text-slate-600">Confira a grafia do município ou inclua a UF.</p> : null}
    {results?.length ? <ul aria-label="Municípios encontrados" className="mt-1 max-h-48 divide-y divide-slate-100 overflow-y-auto">
      {results.map((item) => <li key={item.id}><button type="button" className="min-h-11 w-full text-left text-sm font-semibold text-blue-800 hover:bg-blue-50" onClick={() => {
        onPick(item)
        setQuery(item.label)
        setResults(null)
      }}>{item.label}</button></li>)}
    </ul> : null}
    <p className="mt-1 text-xs leading-relaxed text-slate-600">Escolha o município da sua região. O raio parte da sede municipal, em linha reta.</p>
  </div>
}

const baseSourceLabel = { gps: 'posição atual', map: 'ponto no mapa', address: 'endereço salvo', municipality: 'referência municipal' }

function ServiceArea({ uid, value, change, city, region, onOpenArea, baseSource }) {
  const hasHome = value.modes.includes('client_address')
  return <>
    <fieldset>
      <legend className="text-sm font-bold text-slate-900">Como você atende?</legend>
      {Object.entries(SERVICE_MODES).map(([mode, label]) => <label key={mode} className="flex min-h-11 items-center gap-2.5 border-b border-slate-100 text-sm text-slate-900">
        <input type="checkbox" className="size-5 accent-blue-700" checked={value.modes.includes(mode)} onChange={(event) => change({
          ...value,
          modes: event.target.checked ? [...value.modes, mode] : value.modes.filter((item) => item !== mode),
        })} />{label}
      </label>)}
    </fieldset>
    {hasHome ? <>
      <label className="flex min-h-11 items-center gap-2.5 text-sm font-semibold text-slate-900">
        <input type="checkbox" className="size-5 accent-blue-700" checked={value.unlimited} onChange={(event) => change({ ...value, unlimited: event.target.checked })} />
        Sem limite de distância
      </label>
      {!value.unlimited ? <>
        <label className="block text-sm font-bold text-slate-800">Raio de atendimento (km)
          <input type="number" required min={1} max={50} step={1} inputMode="numeric" className={fieldClass} value={value.radiusKm}
            onChange={(event) => change({ ...value, radiusKm: event.target.value })} />
        </label>
      </> : null}
      <ServiceLocationPicker uid={uid} label="Base de atendimento" value={value.base} onChange={(base) => change({ ...value, base })} />
      {baseSource && !value.base ? <p className="text-xs text-slate-600">Base salva por {baseSourceLabel[baseSource]}.</p> : null}
      <details open={value.municipalityId && !value.base && baseSource === 'municipality' ? true : undefined} className="border-t border-slate-100 pt-2">
        <summary className="min-h-11 cursor-pointer text-sm font-bold text-blue-800">Usar a referência municipal</summary>
        <RegionPicker city={city} selected={value.regionLabel} onPick={(item) => change({ ...value, base: null, municipalityId: item.id, regionLabel: item.label })} />
        <p className="mt-2 text-xs text-slate-600">Ao selecionar o município, o raio será calculado a partir da sede municipal.</p>
      </details>
      <p className="text-xs leading-relaxed text-slate-600">A base é privada. Os clientes veem apenas se o endereço escolhido está dentro da área.</p>
      <p className="text-xs leading-relaxed text-slate-600">Para receber pedidos no endereço do cliente, habilite Atendimento domiciliar nos serviços correspondentes do portfólio.</p>
    </> : null}
    <AccountRow icon="pin" title="Região do perfil" description={region || 'Cadastre a região exibida no seu perfil.'} onClick={onOpenArea} />
  </>
}

export default function WorkAvailabilitySettings({ uid, city, region, onOpenArea, disabled }) {
  const [panel, setPanel] = useState('')
  const [state, setState] = useState(null)
  const [draft, setDraft] = useState(null)
  const [notice, setNotice] = useState(null)
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  const selection = useRef(0)

  async function open(section) {
    const attempt = ++selection.current
    setNotice(null)
    setDraft(null)
    setPanel(panel === section ? '' : section)
    if (panel === section) return
    try {
      const { data } = await fetchAccountData(uid, endpoint)
      if (selection.current !== attempt) return
      setState(data)
      const area = data.area
      setDraft(section === 'schedule' ? scheduleDraft(data.schedule) : {
        modes: area?.modes || [], unlimited: area?.radiusKm === 0, radiusKm: area?.radiusKm || '10',
        municipalityId: area?.municipalityId || '', regionLabel: area?.regionLabel || '',
      })
    } catch {
      if (selection.current === attempt) setNotice({ text: 'Não foi possível carregar as preferências. Feche e tente novamente.', error: true })
    }
  }

  async function save(event) {
    event.preventDefault()
    if (lock.current || !draft || !state) return
    lock.current = true
    setBusy(true)
    setNotice(null)
    try {
      let value
      if (panel === 'schedule') value = normalizeWorkSchedule(draft.mode === 'weekly' ? draft : { mode: draft.mode, timeZone: draft.timeZone })
      else {
        const modes = draft.modes
        value = normalizeServiceArea({
          modes,
          ...(modes.includes('client_address') ? {
            radiusKm: draft.unlimited ? 0 : Number(draft.radiusKm),
            ...(draft.municipalityId ? { municipalityId: draft.municipalityId } : {}),
          } : {}),
        })
      }
      const body = { section: panel, expectedRevision: state.revision, value }
      if (panel === 'area' && value.modes.includes('client_address') && draft.base !== undefined) {
        body.base = draft.base ? { source: draft.base.source, ...draft.base.request } : null
      }
      const { data } = await fetchAccountData(uid, endpoint, { method: 'PUT', body })
      setState(data)
      if (panel === 'area') setDraft((current) => ({ ...current, base: undefined }))
      setNotice({ text: panel === 'schedule' ? 'Horários salvos.' : 'Área de atendimento salva.' })
    } catch (error) {
      const messages = {
        work_schedule_day_invalid: 'Informe início e término diferentes em cada dia com horário definido.',
        work_schedule_invalid: 'Confira o fuso e os horários selecionados.',
        work_area_modes_invalid: 'Escolha ao menos uma modalidade.',
        work_area_radius_invalid: 'Informe um raio de 1 a 50 km ou marque Sem limite de distância.',
        work_area_region_required: 'Selecione a base de atendimento ou um município de referência.',
        work_base_invalid: 'Escolha um endereço com localização, use o GPS ou confirme um ponto no mapa.',
        account_auth_required: 'Entre novamente para salvar suas preferências.',
        work_preferences_conflict: 'As preferências mudaram em outra sessão. Feche e abra para revisar a versão atual.',
      }
      if (error?.message === 'work_preferences_conflict') setState(null)
      setNotice({ text: messages[error?.message] || 'Não foi possível salvar. Confira a conexão e tente novamente.', error: true })
    } finally {
      lock.current = false
      setBusy(false)
    }
  }

  return <div className="divide-y divide-slate-100">
    {[
      ['schedule', 'calendar', 'Horários de atendimento', 'Defina os dias, os horários e o fuso usados na Agenda.'],
      ['area', 'pin', 'Área e raio de atendimento', 'Escolha onde atende e a distância para visitas.'],
    ].map(([section, icon, title, description]) => <div key={section}>
      <AccountRow {...{ icon, title, description }} disabled={disabled || busy} onClick={() => open(section)} />
      {panel === section ? <div className="pb-3 pl-3 pr-2">
        {!draft && !notice ? <p role="status" className="py-2 text-sm text-slate-600">Carregando preferências…</p> : null}
        {draft ? <form onSubmit={save} className="space-y-3 border-t border-slate-100 pt-3">
          {section === 'schedule' ? <WeeklySchedule value={draft} change={setDraft} /> : <ServiceArea value={draft} change={setDraft} baseSource={state?.area?.hasReference ? state.baseSource : ''} {...{ uid, city, region, onOpenArea }} />}
          <button type="submit" className={primaryClass} disabled={busy || !state}>{busy ? 'Salvando…' : section === 'schedule' ? 'Salvar horários' : 'Salvar área'}</button>
        </form> : null}
        {notice ? <p role={notice.error ? 'alert' : 'status'} className={'mt-2 text-sm ' + (notice.error ? 'text-rose-800' : 'text-blue-800')}>{notice.text}</p> : null}
      </div> : null}
    </div>)}
  </div>
}
