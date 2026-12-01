'use client'

import { useRef, useState } from 'react'
import { fetchAccountData } from '@/lib/accountClient'
import { SUPPORT_TYPE_LABELS } from './AccountScreens'

export default function AdminSupportInbox({ uid }) {
  const [items, setItems] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const lock = useRef(false)

  async function load(id) {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    setError('')
    try {
      if (id) await fetchAccountData(uid, '/api/account/support', { method: 'PATCH', body: { id } })
      const response = await fetchAccountData(uid, '/api/account/support')
      setItems(response.data)
    } catch {
      setError('Não foi possível acessar os chamados agora.')
    } finally { lock.current = false; setBusy(false) }
  }

  return <section className="mt-4 rounded-2xl border border-slate-200 bg-white p-4 text-slate-950" aria-label="Chamados do app">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-lg font-black">Chamados do app</h2>
      <button type="button" onClick={() => load()} disabled={busy} className="min-h-11 rounded-full bg-blue-50 px-3 text-sm font-black text-blue-800 disabled:opacity-45">
        {busy ? 'Carregando…' : items ? 'Atualizar' : 'Carregar chamados'}
      </button>
    </div>
    {error ? <p role="alert" className="mt-2 text-sm text-rose-800">{error}</p> : null}
    {items?.length === 0 ? <p className="mt-2 text-sm text-slate-600">Nenhum chamado recebido.</p> : null}
    <ul className="divide-y divide-slate-200">
      {items?.map((item) => <li key={item.id} className="py-3">
        <details>
          <summary className="cursor-pointer text-sm font-bold">{SUPPORT_TYPE_LABELS[item.type]} · {item.reference} · {item.status === 'reviewed' ? 'Lido' : 'Novo'}</summary>
          <p className="mt-2 break-words text-xs text-slate-600">UID {item.uid} · {new Date(item.createdAt).toLocaleString('pt-BR')}</p>
          <p className="mt-2 whitespace-pre-wrap break-words text-sm">{item.message || 'Confirmado pelo titular. Encaminhe para análise do tratamento da conta.'}</p>
          {item.status !== 'reviewed' ? <button type="button" disabled={busy} onClick={() => load(item.id)} className="mt-1 min-h-11 text-sm font-black text-blue-800 disabled:opacity-45">Marcar como lido</button> : null}
        </details>
      </li>)}
    </ul>
  </section>
}
