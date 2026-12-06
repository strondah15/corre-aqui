'use client'

import { useEffect, useId, useRef } from 'react'
import Link from 'next/link'
import WorkModalityBadge from './WorkModalityBadge'
import { PATENTES_UI_ENABLED } from '@/lib/patentesVisibility'

const iconPaths = {
  back: 'm14 6-6 6 6 6', next: 'm9 6 6 6-6 6', close: 'm6 6 12 12M18 6 6 18',
  user: 'M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2m12-13a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z',
  pin: 'M20 10c0 5-8 11-8 11s-8-6-8-11a8 8 0 1 1 16 0Zm-5 0a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
  camera: 'M3 7h5l2-3h4l2 3h5v13H3zm12 6a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
  list: 'M6 4h12v16H6zM9 8h6m-6 4h6m-6 4h4',
  heart: 'M20.8 5.8a5 5 0 0 0-7 0l-1.8 1.8-1.8-1.8a5 5 0 0 0-7 7l8.8 8.3 8.8-8.3a5 5 0 0 0 0-7Z',
  star: 'm12 3 2.8 5.8 6.4.9-4.6 4.5 1.1 6.3-5.7-3-5.7 3 1.1-6.3-4.6-4.5 6.4-.9Z',
  medal: 'M8 3l2 7m6-7-2 7m-7 5a5 5 0 1 0 10 0 5 5 0 0 0-10 0Zm4 0 1 1 2-2',
  briefcase: 'M3 8h18v12H3zM8 8V5h8v3M3 13h18m-9 0v3',
  calendar: 'M4 6h16v15H4zM8 3v6m8-6v6M4 11h16m-12 4h2m4 0h2',
  wallet: 'M20 8V6H6a3 3 0 0 0-3 3v9a2 2 0 0 0 2 2h15V8H6a2 2 0 0 1 0-4h12m2 8h-6a2 2 0 0 0 0 4h6',
  card: 'M3 6h18v12H3zM3 10h18M7 14h3m3 0h4',
  settings: 'M4 6h16M4 12h16M4 18h16M8 4v4m8 2v4m-6 2v4',
  help: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-12-3a3 3 0 1 1 4 2.8c-.7.3-1 1-1 1.7m0 2.8h.01',
  bell: 'M18 8a6 6 0 0 0-12 0c0 4-2 5-2 8h16c0-3-2-4-2-8Zm-8 11a2 2 0 0 0 4 0',
  bolt: 'm13 2-8 12h6l-1 8 9-12h-6l1-8Z',
  chat: 'M21 11.5a8 8 0 0 1-8 8H4l1.5-4a8 8 0 1 1 15.5-4ZM8 11.5h8m-8 3h5',
  music: 'M10 17V5l9-2v12m-9 2a3 2 0 1 1-6 0 3 2 0 0 1 6 0Zm9-2a3 2 0 1 1-6 0 3 2 0 0 1 6 0Z',
  play: 'm9 5 11 7-11 7V5Z', vibration: 'M8 4h8v16H8zM4 8v8m16-8v8M11 17h2',
  shield: 'm12 3 8 3v6c0 5-5 8-8 9-3-1-8-4-8-9V6Zm-4 9 3 3 5-6',
  eye: 'M2 12s4-6 10-6 10 6 10 6-4 6-10 6S2 12 2 12Zm13 0a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
  phone: 'M5 4h4l2 5-3 2a12 12 0 0 0 5 5l2-3 5 2v4c0 1-1 2-2 2C10 21 3 14 3 6c0-1 1-2 2-2Z',
  devices: 'M3 4h14v11H3zM6 20h8m-4-5v5m8-10h4v10h-4z',
  logout: 'M13 4H5v16h8m-2-8h10m-4-4 4 4-4 4', trash: 'M4 7h16m-10 0V4h4v3m4 0-1 13H7L6 7m4 4v5m4-5v5',
  book: 'M3 5c3-1 6 0 9 2 3-2 6-3 9-2v13c-3-1-6 0-9 2-3-2-6-3-9-2Zm9 2v13',
  flag: 'M5 21V4c4-2 6 2 10 0l4-1v11c-4 2-6-2-10 0l-4 1',
  bulb: 'M9 18h6m-5 3h4m-6-6c0-2-3-3-3-6a7 7 0 1 1 14 0c0 3-3 4-3 6Z',
  check: 'm5 12 4 4L19 6', down: 'm6 9 6 6 6-6',
}

export function AccountIcon({ name, className = 'size-5' }) {
  return <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="1.8"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={iconPaths[name]} /></svg>
}

export function AccountSwitch({ title, checked, disabled, onChange }) {
  return <button type="button" role="switch" aria-label={title} aria-checked={Boolean(checked)} disabled={disabled}
    onClick={() => onChange(!checked)}
    className="flex min-h-11 min-w-12 shrink-0 items-center justify-center rounded-lg focus-visible:outline-2 focus-visible:outline-blue-700 disabled:opacity-45">
    <span className={`relative h-6 w-11 rounded-full transition-colors ${checked ? 'bg-blue-700' : 'bg-slate-300'}`} aria-hidden="true">
      <span className={`absolute left-0.5 top-0.5 size-5 rounded-full bg-white transition-transform ${checked ? 'translate-x-5' : ''}`} />
    </span>
  </button>
}

export function AccountRow({ icon, title, description, count, onClick, href, disabled, children, compact = false }) {
  const classes = 'flex w-full min-w-0 items-center text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-blue-700 ' +
    (compact ? 'min-h-11 gap-2.5 px-1.5 py-1.5' : 'min-h-[51px] gap-3 px-2 py-2 sm:px-3')
  const content = <>
    <span className={compact ? 'grid size-6 shrink-0 place-items-center text-blue-800' : 'grid size-8 shrink-0 place-items-center rounded-lg bg-blue-50 text-blue-700'}>
      <AccountIcon name={icon} className={compact ? 'size-[18px]' : undefined} />
    </span>
    <span className="min-w-0 flex-1">
      <span className="block text-sm font-bold leading-tight text-slate-950">{title}</span>
      {description ? <span className="mt-1 block text-xs leading-snug text-slate-600">{description}</span> : null}
    </span>
    {count > 0 ? <span className="shrink-0 rounded-full bg-blue-50 px-2 py-1 text-[11px] font-black text-blue-800">{count > 99 ? '99+' : count}</span> : null}
    {children ?? ((href || onClick) ? <AccountIcon name="next" className="size-[18px] shrink-0 text-blue-700" /> : null)}
  </>
  if (href) return <Link href={href} className={`${classes} hover:bg-slate-50`}>{content}</Link>
  if (onClick) return <button type="button" className={`${classes} hover:bg-slate-50 disabled:opacity-55`} onClick={onClick} disabled={disabled}>{content}</button>
  return <div className={classes}>{content}</div>
}

export function AccountHeader({ title, description, onBack }) {
  return (
    <header className="sticky top-0 z-10 border-b border-slate-200 bg-white pt-[env(safe-area-inset-top)]">
      <div className="mx-auto flex max-w-3xl items-center gap-3 px-3 py-3 sm:px-6 sm:py-4">
        <button type="button" onClick={onBack} aria-label="Voltar" className="grid size-11 shrink-0 place-items-center rounded-full bg-blue-50 text-blue-800 hover:bg-blue-100 focus-visible:outline-2 focus-visible:outline-blue-700"><AccountIcon name="back" /></button>
        <div className="min-w-0 border-l-[3px] border-[#ffd21a] pl-3">
          <h1 className="text-xl font-black leading-tight tracking-tight text-slate-950 sm:text-2xl">{title}</h1>
          {description ? <p className="mt-0.5 text-xs leading-snug text-slate-600 sm:text-sm">{description}</p> : null}
        </div>
      </div>
    </header>
  )
}

const profileGroups = [
  ['Minha conta', [
    ['dados', 'user', 'Dados pessoais'], ['enderecos', 'pin', 'Meus endereços'], ['pedidos', 'list', 'Meus pedidos'],
    ['favoritos', 'heart', 'Favoritos'], ['avaliacoesCliente', 'star', 'Avaliações como cliente'],
  ]],
  ['Minha área de trabalho', [
    ['portfolio', 'briefcase', 'Portfólio de serviços'], ['agenda', 'calendar', 'Agenda'], ['ganhos', 'wallet', 'Ganhos'],
    ...(PATENTES_UI_ENABLED ? [['patentes', 'medal', 'Patentes']] : []),
    ['avaliacoes', 'star', 'Avaliações recebidas'],
  ]],
  ['Gerenciamento', [
    ['assinaturas', 'card', 'Assinaturas e benefícios'], ['config', 'settings', 'Configurações'], ['ajuda', 'help', 'Ajuda e suporte'],
  ]],
]

export function AccountProfileMenu({ open, onClose, onNavigate, name, photo, initials, rating, reviewCount, presence, counts, workProfileReady, isCorre, isProfissional }) {
  const titleId = useId()
  const panel = useRef(null)
  const close = useRef(null)
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  useEffect(() => {
    if (!open) return
    const previous = document.activeElement
    close.current?.focus()
    const keydown = (event) => {
      if (event.key === 'Escape') closeRef.current()
      if (event.key !== 'Tab') return
      const buttons = panel.current?.querySelectorAll('button:not(:disabled)')
      if (!buttons?.length) return
      const first = buttons[0]
      const last = buttons[buttons.length - 1]
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus() }
      if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
    }
    window.addEventListener('keydown', keydown)
    return () => { window.removeEventListener('keydown', keydown); if (previous?.isConnected) previous.focus({ preventScroll: true }) }
  }, [open])

  if (!open) return null
  const workActions = [
    ['perfilProfissional', 'user', workProfileReady ? 'Meu perfil de trabalho' : 'Criar perfil de trabalho'],
  ]
  if (workProfileReady && isCorre !== isProfissional) workActions.push(isCorre
    ? ['adicionarProfissional', 'briefcase', 'Também atuar como Profissional']
    : ['adicionarCorre', 'bolt', 'Também atuar como Corre'])
  return (
    <div className="fixed inset-0 z-[100002] bg-slate-950/30 sm:px-4 sm:py-4" onClick={onClose}>
      <aside ref={panel} role="dialog" aria-modal="true" aria-labelledby={titleId} data-account-profile-menu="true"
        className="ml-auto flex h-full w-full max-w-[448px] flex-col overflow-hidden bg-white pt-[env(safe-area-inset-top)] sm:rounded-3xl sm:border sm:border-slate-200" onClick={(event) => event.stopPropagation()}>
        <div className="flex shrink-0 items-start gap-2.5 border-b border-slate-200 px-3 py-2.5 sm:px-4">
          <div className="grid size-11 shrink-0 place-items-center overflow-hidden rounded-full bg-blue-50 text-base font-black text-blue-800">
            {photo ? <span className="size-full bg-cover bg-center" style={{ backgroundImage: `url(${JSON.stringify(photo)})` }} aria-hidden="true" /> : initials || <AccountIcon name="user" />}
          </div>
          <div className="min-w-0 flex-1">
            <h2 id={titleId} className="truncate text-base font-extrabold leading-tight text-slate-950">{name || 'Meu perfil'}</h2>
            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-semibold text-slate-600">
              {reviewCount > 0 && rating > 0 ? <span className="inline-flex items-center gap-1"><AccountIcon name="star" className="size-4 text-amber-700" />{rating.toLocaleString('pt-BR', { maximumFractionDigits: 1 })} ({reviewCount})</span> : null}
              {presence ? <span className="inline-flex items-center gap-1.5"><span className="size-2 rounded-full bg-emerald-600" aria-hidden="true" />{presence}</span> : null}
              {workProfileReady && isCorre ? <WorkModalityBadge mode="corre" /> : null}
              {workProfileReady && isProfissional ? <WorkModalityBadge mode="profissional" /> : null}
            </div>
          </div>
          <button ref={close} type="button" onClick={onClose} aria-label="Fechar perfil" className="grid size-11 shrink-0 place-items-center rounded-lg text-slate-700 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-blue-700"><AccountIcon name="close" /></button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
          {profileGroups.map(([title, entries], index) => (
            <section key={title} className="border-b border-slate-200 py-1 last:border-0">
              <h3 className="mt-2 border-l-2 border-[#ffd21a] pl-2 text-xs font-extrabold text-blue-950">{title}</h3>
              <div className="divide-y divide-slate-100">
                {(index === 1 ? [...workActions, ...entries] : entries).map(([key, icon, label]) => (
                  <AccountRow compact key={key} icon={icon} title={label} count={counts?.[key]} onClick={() => onNavigate(key)} />
                ))}
              </div>
            </section>
          ))}
        </div>
      </aside>
    </div>
  )
}
