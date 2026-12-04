'use client'

import { useEffect, useRef, useState } from 'react'
import { AccountIcon } from './AccountNavigation'
import { ListPanelSkeleton } from '@/components/LoadingSkeletons'
import { useNotificationFeed } from '@/components/NotificationFeedProvider'
import { notificationTarget } from '@/lib/notificationInbox'

const control = 'inline-flex min-h-11 items-center justify-center rounded-lg px-2.5 text-xs font-bold focus-visible:outline-2 focus-visible:outline-blue-700 disabled:opacity-50'

function iconFor(item, screen) {
  if (item.subscriptionKind) return 'card'
  if (screen === 'chat') return 'chat'
  if (screen === 'agenda' || screen === 'privateRequestDetails' || String(item.tipo || '').startsWith('agendamento')) return 'calendar'
  if (screen === 'professionalReviews') return 'star'
  if (screen === 'pedido' || screen === 'myorders' || screen === 'portfolio') return 'briefcase'
  return 'bell'
}

export default function CentralNotificacoes({ meuId, onNavigate }) {
  const { feed, markNotificationsRead } = useNotificationFeed(meuId)
  const [unreadOnly, setUnreadOnly] = useState(false)
  const [expandedId, setExpandedId] = useState('')
  const [writeError, setWriteError] = useState('')
  const [bulkPending, setBulkPending] = useState(false)
  const activeSession = useRef(null)
  const bulkLock = useRef(false)
  const { items, unreadCount, legacyStatus, modernStatus } = feed
  const loading = Boolean(meuId) && (!items.length && [legacyStatus, modernStatus].includes('loading'))
  const feedErrors = [legacyStatus, modernStatus].filter((status) => status === 'error').length
  const filtered = unreadOnly ? items.filter((item) => !item.read) : items

  useEffect(() => {
    const session = {}
    activeSession.current = session
    bulkLock.current = false
    setUnreadOnly(false)
    setExpandedId('')
    setWriteError('')
    setBulkPending(false)
    return () => { if (activeSession.current === session) activeSession.current = null }
  }, [meuId])

  async function markRead(ids) {
    const session = activeSession.current
    setWriteError('')
    if (!await markNotificationsRead(meuId, ids) && session && activeSession.current === session) {
      setWriteError('Não foi possível marcar como lida. Tente novamente.')
    }
    return session && activeSession.current === session
  }

  async function markAll() {
    if (bulkLock.current || !unreadCount) return
    bulkLock.current = true
    setBulkPending(true)
    const current = await markRead(items.filter((item) => !item.read).map(({ id }) => id))
    if (current) {
      bulkLock.current = false
      setBulkPending(false)
    }
  }

  function openNotice(item) {
    if (item.read !== true) void markRead([item.id])
    const target = notificationTarget(item)
    if (target && onNavigate) onNavigate(target, item)
    else setExpandedId((id) => id === item.id ? '' : item.id)
  }

  return (
    <section data-notification-feed className="bg-white text-slate-950" aria-label="Avisos">
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 border-b border-slate-200 px-2 py-1 sm:px-3">
        <div className="flex items-center gap-1" role="group" aria-label="Filtrar avisos">
          <button type="button" aria-pressed={!unreadOnly} onClick={() => setUnreadOnly(false)}
            className={control + (!unreadOnly ? ' bg-blue-50 text-blue-800' : ' text-slate-600')}>Todas</button>
          <button type="button" aria-pressed={unreadOnly} onClick={() => setUnreadOnly(true)}
            className={control + (unreadOnly ? ' bg-blue-50 text-blue-800' : ' text-slate-600')}>Não lidas</button>
        </div>
        <button type="button" onClick={markAll} disabled={!unreadCount || bulkPending} className={control + ' text-blue-800'}>
          {bulkPending ? 'Marcando avisos…' : 'Marcar todas como lidas'}
        </button>
      </div>

      {feedErrors || writeError ? <p role="alert" className="px-3 py-2 text-sm text-rose-800">
        {writeError || (feedErrors === 2 ? 'Não foi possível carregar os avisos.' : 'Parte dos avisos não pôde ser carregada.')}
      </p> : null}

      <div className="max-h-[min(62dvh,42rem)] overflow-y-auto overscroll-contain" aria-busy={loading || bulkPending}>
        {loading ? <ListPanelSkeleton label="Carregando avisos" rows={3} showHeader={false}
          className="border-0 bg-transparent shadow-none" /> : null}
        {!loading && !filtered.length && !feedErrors ? <p className="px-4 py-10 text-center text-sm text-slate-600">
          {unreadOnly ? 'Nenhum aviso não lido.' : 'Nenhum aviso por aqui.'}
        </p> : null}
        <ul className="divide-y divide-slate-100">
          {filtered.map((item) => {
            const target = notificationTarget(item)
            const expanded = expandedId === item.id
            const title = item.titulo || item.title || 'Aviso'
            const body = item.mensagem || item.message || item.body || item.descricao || ''
            const date = item.timestampMs ? new Date(item.timestampMs) : null
            return <li key={item.id} data-notification-item data-read={String(item.read)}
              className={`flex items-start gap-0.5 pr-2 sm:pr-3 ${item.read ? '' : 'bg-blue-50/70'}`}>
              <button type="button" className="flex min-h-14 min-w-0 flex-1 items-start gap-2.5 px-3 py-2 text-left hover:bg-slate-50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-blue-700"
                aria-expanded={target && onNavigate ? undefined : expanded}
                onClick={() => openNotice(item)}>
                <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-lg bg-blue-100 text-blue-800">
                  <AccountIcon name={iconFor(item, target?.screen)} className="size-4" />
                </span>
                <span className="min-w-0 flex-1 break-words">
                  <span className="block text-sm font-bold leading-tight text-slate-950">{title}</span>
                  {body ? <span className={`mt-0.5 block text-xs leading-snug text-slate-600 ${expanded ? '' : 'line-clamp-2'}`}>{body}</span> : null}
                  {date ? <time className="mt-1 block text-[11px] text-slate-600">
                    {date.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}
                  </time> : null}
                </span>
                {target ? <AccountIcon name="next" className="mt-2 size-4 shrink-0 text-blue-800" /> : null}
              </button>
              {!item.read ? <button type="button" aria-label="Marcar como lida" title="Marcar como lida" disabled={bulkPending}
                className="mt-1 grid size-11 shrink-0 place-items-center rounded-lg text-blue-800 hover:bg-blue-100 focus-visible:outline-2 focus-visible:outline-blue-700 disabled:opacity-50"
                onClick={() => void markRead([item.id])}>
                <AccountIcon name="check" className="size-5" />
              </button> : null}
            </li>
          })}
        </ul>
      </div>
    </section>
  )
}
