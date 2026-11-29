'use client'

import { useState } from 'react'
import { summarizeAttendanceEarnings } from '@/lib/attendanceEarnings'
import { formatServicePriceCents } from '@/lib/servicePricing'

const periods = { dia: 'Hoje', semana: 'Semana', mes: 'Mês', total: 'Total' }
const modes = { todos: 'Todos', corre: 'Corre', prof: 'Profissional' }
const dateFormat = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo' })

function EarningsFilters({ choices, selected, onSelect, label }) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-2">
      {Object.entries(choices).map(([id, text]) => (
        <button key={id} type="button" aria-pressed={id === selected} onClick={() => onSelect(id)} className={`min-h-10 rounded-xl border px-3 text-xs font-bold sm:text-sm ${id === selected ? 'border-blue-700 bg-blue-700 text-white' : 'border-slate-200 bg-white text-blue-950 hover:bg-blue-50'}`}>
          {text}
        </button>
      ))}
    </div>
  )
}

export default function AttendanceEarningsPanel({ earnings, onBack, onOpenAttendance }) {
  const [period, setPeriod] = useState('semana')
  const [mode, setMode] = useState('todos')
  const [limit, setLimit] = useState(25)
  const summary = summarizeAttendanceEarnings(earnings.rows, { period, mode })
  const showData = !earnings.loading && !earnings.error

  return (
    <section className="space-y-4 rounded-3xl bg-slate-50 p-3 pb-28 text-blue-950 sm:p-5 sm:pb-8">
      <header className="flex items-center gap-3">
        <button type="button" onClick={onBack} className="grid size-10 place-items-center rounded-xl border border-slate-200 bg-white font-black" aria-label="Voltar">←</button>
        <h2 className="text-lg font-black sm:text-xl">Ganhos</h2>
      </header>
      <EarningsFilters choices={periods} selected={period} onSelect={(value) => { setLimit(25); setPeriod(value) }} label="Período" />
      <EarningsFilters choices={modes} selected={mode} onSelect={(value) => { setLimit(25); setMode(value) }} label="Modo de trabalho" />

      {earnings.loading ? <p className="text-sm text-slate-600" role="status">Carregando ganhos…</p> : null}
      {earnings.error ? (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900" role="alert">
          <p>{earnings.error === 'invalid_auth_token' ? 'Entre novamente para consultar seus ganhos.' : 'Não foi possível carregar os ganhos agora.'}</p>
          <button type="button" className="min-h-10 rounded-lg px-2 font-bold underline" onClick={earnings.retry}>Tentar novamente</button>
        </div>
      ) : null}
      {showData ? (
        <>
          <div className="grid grid-cols-2 gap-2">
            {[['Previstos', summary.previsto], ['Realizados', summary.realizado]].map(([label, cents]) => (
              <div key={label} className="min-w-0 rounded-2xl border border-blue-100 bg-white p-3">
                <p className="text-xs font-bold text-slate-600">{label}</p>
                <p className="mt-1 break-words text-base font-black tabular-nums sm:text-xl">{formatServicePriceCents(cents)}</p>
              </div>
            ))}
          </div>
          <p className="text-xs leading-relaxed text-slate-600">Realizados são serviços confirmados pelo cliente. O pagamento é combinado fora do Corre Aqui, que não registra o recebimento.</p>
          {summary.rows.length ? (
            <ul className="divide-y divide-slate-100 overflow-hidden rounded-2xl border border-slate-200 bg-white">
              {summary.rows.slice(0, limit).map((row) => {
                const content = (
                  <>
                    <span className="min-w-0">
                      <strong className="block truncate text-sm">{row.title}</strong>
                      <span className="text-xs text-slate-600">{row.state === 'previsto' ? 'Previsto' : 'Realizado'}{row.date ? ` · ${dateFormat.format(row.date)}` : ''}</span>
                    </span>
                    <strong className="shrink-0 text-sm text-emerald-800">{formatServicePriceCents(row.amountCents)}</strong>
                  </>
                )
                return (
                  <li key={`${row.kind}:${row.id}`}>
                    {row.kind === 'agendamento' ? <div className="flex items-center justify-between gap-2 p-3">{content}</div> : (
                      <button type="button" onClick={() => onOpenAttendance(row)} className="flex min-h-12 w-full items-center justify-between gap-2 p-3 text-left hover:bg-blue-50">
                        {content}
                      </button>
                    )}
                  </li>
                )
              })}
            </ul>
          ) : <p className="rounded-xl border border-dashed border-slate-200 p-4 text-sm text-slate-600">Sem ganhos neste período.</p>}
          {summary.rows.length > limit ? (
            <button type="button" className="min-h-10 rounded-xl bg-white px-3 text-sm font-bold text-blue-700" onClick={() => setLimit((count) => count + 25)}>Mostrar mais</button>
          ) : null}
        </>
      ) : null}
    </section>
  )
}
