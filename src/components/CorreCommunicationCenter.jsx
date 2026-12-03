'use client'

import { cloneElement, isValidElement, useEffect, useId, useRef, useState } from 'react'
import { AccountIcon } from './AccountNavigation'
import NotificationBadge from './NotificationBadge'
import { useNotificationFeed } from './NotificationFeedProvider'

const TABS = [
  { id: 'conversations', label: 'Conversas', icon: 'chat' },
  { id: 'notices', label: 'Avisos', icon: 'bell' },
]

function normalizeTab(value) {
  return value === 'notices' ? 'notices' : 'conversations'
}

export default function CorreCommunicationCenter({
  meuId,
  conversations,
  notices,
  activeTab,
  initialTab = 'conversations',
  onTabChange,
  onClose,
  conversationCount,
  className = '',
}) {
  const [internalTab, setInternalTab] = useState(() => normalizeTab(initialTab))
  const [visited, setVisited] = useState({})
  const [localConversationCount, setLocalConversationCount] = useState(0)
  const controlled = activeTab === 'conversations' || activeTab === 'notices'
  const selectedTab = controlled ? activeTab : internalTab
  const { feed } = useNotificationFeed(meuId)
  const dialog = useRef(null)
  const scopeId = useId()
  const hasDialog = Boolean(onClose)

  useEffect(() => { setInternalTab(normalizeTab(initialTab)) }, [initialTab])
  useEffect(() => { setVisited((previous) => previous[selectedTab] ? previous : { ...previous, [selectedTab]: true }) }, [selectedTab])
  useEffect(() => {
    if (!hasDialog) return
    const element = dialog.current
    const active = document.activeElement
    if (!element.open) element.showModal()
    return () => {
      if (element.open) element.close()
      if (active?.isConnected) active.focus({ preventScroll: true })
    }
  }, [hasDialog])

  function selectTab(nextTab) {
    if (!controlled) setInternalTab(nextTab)
    onTabChange?.(nextTab)
  }

  function moveTab(event, current) {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    const next = event.key === 'Home' ? 'conversations' : event.key === 'End' ? 'notices'
      : current === 'conversations' ? 'notices' : 'conversations'
    selectTab(next)
    document.getElementById(scopeId + '-' + next)?.focus()
  }

  const content = <section data-notification-inbox aria-label="Central de comunicação"
    className={`overflow-hidden bg-white text-slate-950 ${hasDialog
      ? 'h-full overflow-y-auto overscroll-contain pb-[env(safe-area-inset-bottom)]'
      : 'rounded-xl border border-slate-200'} ${className}`}>
    <header className={`sticky top-0 z-10 border-b border-slate-200 bg-white px-2 pb-1 sm:px-3
      ${hasDialog ? 'pt-[env(safe-area-inset-top)]' : ''}`}>
      <div className="flex min-h-11 items-center gap-2 px-1">
        {onClose ? <button type="button" aria-label="Voltar" title="Voltar" onClick={onClose}
          className="grid size-11 shrink-0 place-items-center rounded-lg text-blue-800 hover:bg-blue-50 focus-visible:outline-2 focus-visible:outline-blue-700">
          <AccountIcon name="back" />
        </button> : null}
        <h2 className="text-base font-extrabold">Central de comunicação</h2>
      </div>
      <div role="tablist" aria-label="Conversas e avisos" className="grid grid-cols-2">
        {TABS.map(({ id, label, icon }) => {
          const selected = selectedTab === id
          const count = id === 'notices' ? feed.unreadCount : conversationCount ?? localConversationCount
          return <button key={id} id={scopeId + '-' + id} type="button" role="tab"
            aria-selected={selected} aria-controls={scopeId + '-panel-' + id} tabIndex={selected ? 0 : -1}
            onClick={() => selectTab(id)} onKeyDown={(event) => moveTab(event, id)}
            className={`flex min-h-11 items-center justify-center gap-2 rounded-lg text-sm font-bold focus-visible:outline-2 focus-visible:outline-blue-700
              ${selected ? 'bg-blue-50 text-blue-800' : 'text-slate-600 hover:bg-slate-50'}`}>
            <AccountIcon name={icon} className="size-4" />
            {label}
            {id === 'notices' ? <NotificationBadge count={count} /> : count > 0 ? <span className="text-xs">({count})</span> : null}
          </button>
        })}
      </div>
    </header>

    <div id={scopeId + '-panel-conversations'} role="tabpanel" aria-labelledby={scopeId + '-conversations'}
      hidden={selectedTab !== 'conversations'}>
      {selectedTab === 'conversations' || visited.conversations
        ? (isValidElement(conversations) ? cloneElement(conversations, {
          compact: true, onUnreadCountChange: conversationCount === undefined ? setLocalConversationCount : undefined,
        }) : conversations) : null}
    </div>
    <div id={scopeId + '-panel-notices'} role="tabpanel" aria-labelledby={scopeId + '-notices'}
      hidden={selectedTab !== 'notices'}>
      {selectedTab === 'notices' || visited.notices ? notices : null}
    </div>
  </section>

  return onClose
    ? <dialog ref={dialog} aria-label="Central de comunicação" onCancel={(event) => { event.preventDefault(); onClose() }}
      className="fixed inset-0 m-auto h-[100dvh] max-h-none w-full max-w-none overflow-hidden bg-white pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] backdrop:bg-slate-900/35 sm:h-[min(88dvh,800px)] sm:w-[min(720px,calc(100%_-_2rem))] sm:rounded-2xl">
      {content}
    </dialog>
    : content
}
