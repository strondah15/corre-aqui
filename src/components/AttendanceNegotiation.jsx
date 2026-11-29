'use client'

import { useEffect, useRef, useState } from 'react'
import { attendanceNegotiation, agreedAttendanceProposal, isNegotiableAttendance } from '@/lib/attendancePricing'
import { requestAttendancePricing } from '@/lib/attendancePricingClient'
import { formatServicePriceCents, parseServicePriceCents } from '@/lib/servicePricing'

const errors = {
  invalid_auth_token: 'Entre novamente para continuar a negociação.',
  negotiation_not_authorized: 'Só os participantes podem negociar neste atendimento.',
  invalid_service_amount: 'Informe um valor em reais com até duas casas decimais.',
  negotiation_changed: 'A negociação mudou. Confira a proposta atual antes de continuar.',
  proposal_no_longer_pending: 'Esta proposta já foi respondida ou substituída.',
  attendance_closed_for_negotiation: 'O atendimento foi encerrado e não aceita novas propostas.',
  proposal_limit: 'O limite de propostas deste atendimento foi atingido.',
}
const statusLabels = {
  pendente: 'Aguardando resposta',
  aceita: 'Aceita',
  recusada: 'Recusada',
  substituida: 'Substituída',
}
const actionClass = 'min-h-10 rounded-xl px-3 text-xs font-bold transition disabled:opacity-50'

export default function AttendanceNegotiation({ record, attendanceId, kind, uid, isProfessional }) {
  const [editing, setEditing] = useState(false)
  const [amount, setAmount] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [receipt, setReceipt] = useState(null)
  const activeRequest = useRef(null)
  const retryProposal = useRef(null)
  useEffect(() => () => activeRequest.current?.abort(), [])

  const stored = attendanceNegotiation(record)
  const state = receipt && receipt.revisao > (stored?.revisao ?? 0) ? receipt : stored
  const pending = state?.propostas?.[state.pendenteId]
  const agreement = agreedAttendanceProposal({ atendimento: { negociacao: state } })
  const available = isNegotiableAttendance(record, kind)
  const history = Object.values(state?.propostas || {}).sort((a, b) => b.revisaoOrigem - a.revisaoOrigem)
  if (!available && !history.length) return null
  if (!isProfessional && !history.length) return null

  async function send(action, proposalId) {
    if (activeRequest.current || !available) return
    setError('')
    let command = { action, attendanceId, kind, proposalId, expectedRevision: state?.revisao ?? 0 }
    if (action === 'propose') {
      const amountCents = parseServicePriceCents(amount)
      if (!amountCents) return setError(errors.invalid_service_amount)
      if (retryProposal.current?.amountCents === amountCents) {
        command = retryProposal.current
      } else {
        command = { ...command, amountCents, proposalId: globalThis.crypto.randomUUID() }
        retryProposal.current = command
      }
    }

    const operation = new AbortController()
    activeRequest.current = operation
    setBusy(true)
    try {
      const result = await requestAttendancePricing('/api/atendimentos/preco', uid, { command, signal: operation.signal })
      if (operation.signal.aborted) return
      setReceipt(result.negotiation)
      retryProposal.current = null
      if (action === 'propose') {
        setEditing(false)
        setAmount('')
      }
    } catch (failure) {
      if (operation.signal.aborted) return
      if (errors[failure.message]) retryProposal.current = null
      setError(errors[failure.message] || 'Não foi possível confirmar a operação. Confira a conexão e tente novamente.')
    } finally {
      if (activeRequest.current === operation) activeRequest.current = null
      if (!operation.signal.aborted) setBusy(false)
    }
  }

  return (
    <section aria-label="Negociação de valor" aria-busy={busy} className="max-h-[42dvh] shrink-0 overflow-y-auto border-b border-white/10 bg-[#071625] px-3 py-2 text-xs text-white sm:px-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {agreement ? (
          <p className="font-semibold text-emerald-200">Valor acordado <strong className="ml-1">{formatServicePriceCents(agreement.valorCentavos)}</strong></p>
        ) : <p className="font-semibold text-slate-200">{pending ? 'Negociação de valor' : 'Valor a combinar'}</p>}
        {available && isProfessional && !editing ? (
          <button type="button" className={`${actionClass} bg-cyan-100 text-blue-950`} onClick={() => setEditing(true)} disabled={busy}>
            {pending || agreement ? 'Enviar proposta' : 'Definir valor'}
          </button>
        ) : null}
      </div>

      {pending && available ? (
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-cyan-300/25 bg-cyan-300/[0.09] px-3 py-2">
          <div>
            <p className="text-[11px] font-semibold text-cyan-200">Proposta pendente</p>
            <p className="mt-0.5 text-sm font-black tabular-nums">{formatServicePriceCents(pending.valorCentavos)}</p>
          </div>
          {isProfessional ? <span className="text-slate-200">Aguardando o cliente</span> : (
            <div className="flex flex-wrap gap-2">
              <button type="button" className={`${actionClass} border border-slate-500 text-slate-100`} disabled={busy} onClick={() => void send('reject', pending.id)}>Recusar</button>
              <button type="button" className={`${actionClass} bg-emerald-300 text-emerald-950`} disabled={busy} onClick={() => void send('accept', pending.id)}>Aceitar</button>
            </div>
          )}
        </div>
      ) : null}

      {editing && available ? (
        <form className="mt-2 space-y-2" onSubmit={(event) => { event.preventDefault(); void send('propose') }}>
          <label className="block font-semibold text-slate-200">
            Valor em reais
            <input className="mt-1 min-h-11 w-full rounded-xl border border-slate-500 bg-white px-3 text-base font-semibold text-slate-950 sm:max-w-64" inputMode="decimal" autoComplete="off" maxLength={16} placeholder="Ex.: 80,00" value={amount} disabled={busy} onChange={(event) => setAmount(event.target.value)} />
          </label>
          {agreement ? <p className="text-slate-300">O valor atual vale até o cliente aceitar outra proposta.</p> : null}
          {pending ? <p className="text-slate-300">O envio substitui a proposta pendente.</p> : null}
          <div className="flex flex-wrap gap-2">
            <button type="button" className={`${actionClass} border border-slate-500 text-slate-100`} disabled={busy} onClick={() => { setEditing(false); setError('') }}>Fechar</button>
            <button type="submit" className={`${actionClass} bg-cyan-100 text-blue-950`} disabled={busy}>Enviar proposta</button>
          </div>
        </form>
      ) : null}

      {busy ? <p className="mt-2 text-slate-200" role="status">Confirmando…</p> : null}
      {error ? <p className="mt-2 font-semibold text-rose-200" role="alert">{error}</p> : null}
      {history.length ? (
        <details className="mt-1">
          <summary className="w-fit cursor-pointer py-2 font-semibold text-slate-300">Histórico de propostas</summary>
          <ul className="divide-y divide-white/10">
            {history.map((proposal) => (
              <li key={proposal.id} className="flex flex-wrap justify-between gap-x-3 gap-y-1 py-2">
                <strong>{formatServicePriceCents(proposal.valorCentavos)}</strong>
                <span className="text-slate-300">
                  {proposal.status === 'pendente' && !available ? 'Atendimento encerrado' : statusLabels[proposal.status]}
                  {proposal.id === state.acordoId ? ' · Valor acordado' : ''}
                </span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  )
}
