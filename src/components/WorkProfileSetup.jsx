'use client'

import { useEffect, useId, useRef, useState } from 'react'
import { CATEGORIES } from '@/constants/categories'
import { searchProfessions, suggestProfessionCategory } from '@/constants/professions'
import { auth, database } from '@/lib/firebase'
import { get, ref, serverTimestamp, update } from '@/lib/firebaseDebug'
import { isPublicWorkProfileBlocked } from '@/lib/publicWorkProfile'
import { WORK_MODALITIES } from '@/lib/workModalities'
import { initialWorkSetup, selectedWorkModes, workSetupError, workSetupSteps, workSetupUpdates, workSpecialtyRequiresQualification } from '@/lib/workProfileSetup'
import { AccountIcon, AccountSwitch } from './AccountNavigation'
import WorkModalityBadge, { WORK_MODALITY_TONES } from './WorkModalityBadge'

const choices = [
  ['corre', 'Quero ser Corre', WORK_MODALITIES.corre.examples, 'bolt'],
  ['profissional', 'Sou Profissional', WORK_MODALITIES.profissional.examples, 'briefcase'],
  ['both', 'Quero atuar nas duas modalidades', 'Tarefas do dia a dia e serviços especializados.', 'check'],
]
const correCategories = CATEGORIES.filter(({ workMode }) => workMode !== 'profissional')
const field = 'mt-1 min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2 text-base text-slate-950 focus:border-blue-700 focus-visible:outline-2 focus-visible:outline-blue-700'
const action = 'inline-flex min-h-11 items-center justify-center rounded-lg border border-slate-300 px-4 py-2 text-sm font-bold text-blue-900 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-blue-700 disabled:opacity-55'
const primary = 'inline-flex min-h-11 items-center justify-center rounded-lg bg-blue-700 px-4 py-2 text-sm font-bold text-white hover:bg-blue-800 focus-visible:outline-2 focus-visible:outline-blue-700 disabled:opacity-55'

function TextField({ label, value, onChange, placeholder, maxLength = 160, multiline }) {
  const props = { className: field, placeholder, value, maxLength, onChange: (event) => onChange(event.target.value) }
  return <label className="block text-sm font-semibold text-slate-800">
    {label}{multiline ? <textarea {...props} rows={3} /> : <input {...props} />}
  </label>
}

function Specialty({ data, change }) {
  const [showSuggestions, setShowSuggestions] = useState(false)
  const listId = useId()
  const suggestions = showSuggestions && data.specialty.trim().length >= 2 ? searchProfessions(data.specialty, { limit: 5 }) : []
  const select = (profession) => {
    change({ specialty: profession.name, professionId: profession.id, categoryId: profession.categoryId })
    setShowSuggestions(false)
  }
  return <div className="space-y-3">
    <div onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setShowSuggestions(false) }}>
      <label className="block text-sm font-semibold text-slate-800">
        Especialidade
        <input className={field} value={data.specialty} placeholder="Ex.: manutenção de computadores" maxLength={60}
          autoComplete="off" aria-describedby={listId} onFocus={() => setShowSuggestions(true)} onChange={(event) => {
            const specialty = event.target.value
            const suggestion = suggestProfessionCategory(specialty)
            setShowSuggestions(true)
            change({ specialty, professionId: '', ...(!data.categoryId && suggestion?.confidence >= 0.6 ? { categoryId: suggestion.categoryId } : {}) })
          }} />
      </label>
      <div id={listId}>
        {suggestions.length ? <ul aria-label="Sugestões de especialidade" className="mt-1 divide-y divide-slate-200 rounded-lg border border-slate-200">
          {suggestions.map((item) => <li key={item.id}>
            <button type="button" onClick={() => select(item)} className="min-h-11 w-full px-3 text-left text-sm font-semibold text-blue-900 hover:bg-blue-50">
              {item.name}
            </button>
          </li>)}
        </ul> : null}
      </div>
    </div>
    <label className="block text-sm font-semibold text-slate-800">
      Categoria da especialidade
      <select className={field} value={data.categoryId} onChange={(event) => change({ categoryId: event.target.value })}>
        <option value="">Selecione uma categoria</option>
        {CATEGORIES.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
      </select>
    </label>
  </div>
}

export default function WorkProfileSetup({ uid, user, account, publicProfile, additionalMode = '', embedded = false, onBack, onSaved, onDone }) {
  const [form, setForm] = useState(() => initialWorkSetup({ account, publicProfile, user, additionalMode }))
  const [index, setIndex] = useState(0)
  const [saving, setSaving] = useState(false)
  const [result, setResult] = useState(null)
  const [error, setError] = useState('')
  const savingRef = useRef(false)
  const mounted = useRef(false)
  const heading = useRef(null)
  const steps = workSetupSteps(form.choice, additionalMode)
  const step = steps[index]
  const last = index === steps.length - 1 && step !== 'choice'
  const needsConsent = !publicProfile
  const blocked = isPublicWorkProfileBlocked(publicProfile)
  const firstValues = useRef({ name: form.name, city: form.city, acceptsNew: form.acceptsNew })

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  useEffect(() => {
    heading.current?.focus({ preventScroll: true })
    heading.current?.scrollIntoView({ block: 'nearest' })
  }, [step, result])

  const patch = (changes) => {
    setError('')
    setForm((current) => ({ ...current, ...changes }))
  }
  const patchActivity = (changes) => {
    setError('')
    setForm((current) => ({ ...current, [step]: { ...current[step], ...changes } }))
  }
  function previous() {
    if (savingRef.current) return
    setError('')
    if (index) setIndex(index - 1)
    else onBack()
  }

  async function advance(event) {
    event.preventDefault()
    if (blocked || savingRef.current) return
    const message = workSetupError(form, step, { last, needsConsent })
    if (message) return setError(message)
    if (!last) { setIndex(index + 1); return }
    const isCurrent = () => mounted.current && !!uid && auth.currentUser === user && user?.uid === uid
    if (!isCurrent()) return setError('A sessão mudou. Abra o cadastro com a conta atual.')
    if (navigator.onLine === false) return setError('Você está sem conexão. Reconecte e tente salvar novamente.')
    savingRef.current = true
    setSaving(true)
    try {
      const [accountSnapshot, publicSnapshot] = await Promise.all([
        get(ref(database, 'users/' + uid)), get(ref(database, 'publicProfiles/' + uid)),
      ])
      if (!isCurrent()) return
      const saved = workSetupUpdates({
        uid, form, account: accountSnapshot.val() || {}, publicProfile: publicSnapshot.val(), user, additionalMode, timestamp: serverTimestamp(),
      })
      await update(ref(database), saved.updates)
      if (!isCurrent()) return
      setResult(saved)
      onSaved?.(saved.owner)
    } catch (failure) {
      if (!isCurrent()) return
      const code = String(failure?.code || '').toLowerCase()
      setError(code.includes('permission_denied')
        ? 'O perfil mudou ou perdeu acesso durante a edição. Abra o cadastro novamente.'
        : failure?.code ? 'Não foi possível salvar. Confira sua conexão e tente novamente.' : failure?.message || 'Não foi possível salvar seu perfil.')
    } finally {
      savingRef.current = false
      if (isCurrent()) setSaving(false)
    }
  }

  const title = result ? 'Perfil de trabalho salvo' : step === 'choice' ? 'Como você quer atuar?'
    : step === 'corre' ? 'Seu trabalho como Corre' : 'Seu trabalho como Profissional'
  const wrap = 'mx-auto w-full max-w-xl px-4 pt-[max(1rem,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))]' +
    (embedded ? '' : ' min-h-dvh')
  return <section data-work-profile-setup={result ? 'saved' : step} className={'bg-white text-slate-950 ' + wrap}>
    <header className="flex min-w-0 items-start gap-2 border-b border-slate-200 pb-3">
      {!result ? <button type="button" aria-label="Voltar" onClick={previous} disabled={saving}
        className="grid size-11 shrink-0 place-items-center rounded-lg text-blue-800 hover:bg-blue-50 focus-visible:outline-2 focus-visible:outline-blue-700">
        <AccountIcon name="back" />
      </button> : null}
      <div className="min-w-0 flex-1 border-l-[3px] border-[#ffd21a] pl-3">
        <h2 ref={heading} tabIndex={-1} className="text-xl font-extrabold leading-tight focus:outline-none">{title}</h2>
        {step === 'choice' && !result ? <p className="mt-1 text-sm text-slate-600">Você pode ter uma ou as duas modalidades no mesmo perfil.</p> : null}
        {steps.length > 1 && step !== 'choice' && !result ? <p className="mt-1 text-xs font-semibold text-slate-600">Etapa {index + 1} de {steps.length}</p> : null}
      </div>
    </header>

    {result ? <div className="space-y-4 pt-4">
      <div className="flex flex-wrap gap-2">{result.modes.map((mode) => <WorkModalityBadge key={mode} mode={mode} />)}</div>
      <p className="text-sm text-slate-700">{result.visible ? 'Seu perfil de trabalho está pronto.' : 'Seu perfil foi salvo com a visibilidade atual.'}</p>
      {result.modes.includes('profissional') ? <p className="text-sm text-slate-700">Publique serviços com fotos e valores no Portfólio quando quiser.</p> : null}
      <button type="button" className={primary} onClick={onDone}>{embedded ? 'Concluir' : 'Entrar na área de trabalho'}</button>
    </div> : blocked ? <p role="alert" className="py-4 text-sm text-rose-800">O perfil de trabalho está indisponível. Consulte o suporte.</p>
      : <form noValidate onSubmit={advance} className="space-y-4 pt-4">
      {step === 'choice' ? (
        <fieldset className="divide-y divide-slate-200 rounded-lg border border-slate-200">
          <legend className="sr-only">Modalidade de trabalho</legend>
          {choices.map(([mode, label, description, icon]) => (
            <label key={mode} className={'flex min-h-14 cursor-pointer items-center gap-2.5 p-2.5 ' +
              (form.choice === mode ? WORK_MODALITY_TONES[mode] || 'bg-slate-100 text-blue-950' : '')}>
              <AccountIcon name={icon} className={'size-5 shrink-0 ' + (mode === 'corre' ? 'text-amber-700' : 'text-blue-700')} />
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-bold">{label}</span>
                <span className="block text-xs text-slate-700">{description}</span>
              </span>
              <input className="size-4 shrink-0 accent-blue-700" type="radio" name="work-modality" value={mode}
                checked={form.choice === mode} onChange={() => patch({ choice: mode })} />
            </label>
          ))}
        </fieldset>
      ) : null}
      {step === 'corre' ? <>
        <fieldset>
          <legend className="text-sm font-semibold text-slate-800">Que tarefas você quer fazer?</legend>
          <div className="mt-2 grid grid-cols-2 gap-2">
            {correCategories.map(({ id, label }) => {
              const checked = form.corre.categoryIds.includes(id)
              return <label key={id} className={'flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border px-2 text-xs font-semibold ' +
                (checked ? 'border-amber-300 bg-amber-100 text-amber-950' : 'border-slate-200')}>
                <input className="size-4 shrink-0 accent-amber-700" type="checkbox" checked={checked} onChange={() => patchActivity({
                  categoryIds: checked ? form.corre.categoryIds.filter((value) => value !== id) : [...form.corre.categoryIds, id],
                })} />{label}
              </label>
            })}
          </div>
        </fieldset>
        <TextField label="Região como Corre" value={form.corre.region} onChange={(region) => patchActivity({ region })} />
      </> : null}
      {step === 'profissional' ? <>
        <Specialty data={form.profissional} change={patchActivity} />
        <TextField label="Serviços que você oferece (opcional)" value={form.profissional.summary} onChange={(summary) => patchActivity({ summary })}
          maxLength={2000} multiline placeholder="Ex.: instalação e configuração de redes Wi-Fi" />
        <TextField label="Região como Profissional" value={form.profissional.region} onChange={(region) => patchActivity({ region })} />
        {workSpecialtyRequiresQualification(form.profissional) ? <p role="status" className="rounded-lg bg-amber-50 p-2.5 text-sm text-amber-950">
          Esta atividade continua sujeita à verificação específica de habilitação para contratação.
        </p> : null}
      </> : null}
      {last ? <>
        {firstValues.current.name.length < 2 ? <TextField label="Nome no perfil" value={form.name} maxLength={120} onChange={(name) => patch({ name })} /> : null}
        {firstValues.current.city.length < 2 ? <TextField label="Cidade" value={form.city} maxLength={120} onChange={(city) => patch({ city })} /> : null}
        <div className="flex items-center justify-between gap-3 border-y border-slate-200 py-2">
          <div><p className="text-sm font-semibold">Receber novos pedidos</p>
            <p className="text-xs text-slate-600">{selectedWorkModes(form.choice).length === 2 ? 'Vale para as duas modalidades.' : 'A disponibilidade vale para sua conta.'} Ajuste horários e raio em Configurações.</p>
          </div>
          <AccountSwitch title="Receber novos pedidos" checked={form.acceptsNew} disabled={saving} onChange={(acceptsNew) => patch({
            acceptsNew, availabilityChanged: acceptsNew !== firstValues.current.acceptsNew,
          })} />
        </div>
        {needsConsent ? <label className="flex min-h-11 items-center gap-2 text-sm text-slate-800">
          <input className="size-4 shrink-0 accent-blue-700" type="checkbox" checked={form.consent}
            onChange={(event) => patch({ consent: event.target.checked })} />
          Quero criar minha ficha de trabalho para aparecer para clientes conforme minha privacidade.
        </label> : null}
      </> : null}
      {error ? <p role="alert" className="rounded-lg bg-rose-50 p-2.5 text-sm text-rose-800">{error}</p> : null}
      <div className="flex flex-wrap justify-end gap-2 pt-1">
        <button type="button" className={action} disabled={saving} onClick={previous}>{index ? 'Voltar etapa' : 'Cancelar'}</button>
        <button type="submit" className={primary} aria-busy={saving} disabled={saving}>{saving ? 'Salvando…' : last ? 'Salvar perfil' : 'Continuar'}</button>
      </div>
    </form>}
  </section>
}
