'use client'

import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { getCategoryById } from '@/constants/categories'
import { getProfessionDisplayName, normalizeProfessionSearchText } from '@/constants/professions'
import { buildProfessionalReputation, formatProfessionalResponseTime } from '@/lib/professionalReputation'
import { canStartWorkNow, describeProfessionalHours, SERVICE_MODES, WORK_DAYS, workServiceModes } from '@/lib/professionalAvailability'
import { useProfessionalAvailability } from '@/lib/useProfessionalAvailability'
import { resolveContractableService } from '@/lib/privateRequests'
import { isOnlineRecente } from '@/lib/presence'
import { formatServicePriceCents, parseServicePriceCents, servicePriceLabel } from '@/lib/servicePricing'
import usePublicProfessionalServices from '@/hooks/usePublicProfessionalServices'
import { useFavoriteProfile } from '@/hooks/useFavoriteProfessionals'
import { canFavorite } from '@/lib/favoriteProfessionals'
import { resolveLegacyAccountState } from '@/lib/legacyAccountState'
import { AccountIcon } from './AccountNavigation'
import WorkModalityBadge from './WorkModalityBadge'

function pickText(...values) {
  return values.map((v) => String(v || '').trim()).find(Boolean) || ''
}

function isSpecificProfessionLabel(label) {
  const normalized = normalizeProfessionSearchText(label)
  return normalized && !['corre rapido', 'profissional local', 'profissional'].includes(normalized)
}

function safeUrl(value) {
  const url = String(value || '').trim()
  if (!url) return ''
  if (/^(https?:\/\/|data:image\/|blob:)/i.test(url)) return url
  return ''
}

function normalizePortfolioFotos(item = {}) {
  const values = (value) => {
    if (Array.isArray(value)) return value
    if (value && typeof value === 'object') return Object.values(value)
    return []
  }
  const raw = [
    ...values(item.fotos),
    ...values(item.photos),
    ...values(item.imagens),
    item.fotoURL,
    item.imageURL,
    item.imagemURL,
    item.photoURL,
  ]

  return Array.from(new Set(raw.map((foto) => safeUrl(foto)).filter(Boolean))).slice(0, 5)
}

function normalizeList(...values) {
  return values
    .flatMap((value) => {
      if (!value) return []
      if (Array.isArray(value)) return value
      if (typeof value === 'object') return Object.values(value)
      return []
    })
    .filter(Boolean)
}

function formatOcupadoAte(value) {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', month: '2-digit' })
}

function getInitials(name) {
  const initials = String(name || '')
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0])
    .join('')

  return initials.toUpperCase() || 'CA'
}

const sectionHeading = 'text-[13px] font-extrabold text-slate-950'
const iconButton = 'grid size-11 shrink-0 place-items-center rounded-full text-blue-800 hover:bg-blue-50 focus-visible:outline-2 focus-visible:outline-blue-700 disabled:opacity-50'
const actionButton = 'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-[12px] px-2.5 py-2 text-center text-[13px] leading-tight font-bold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 disabled:cursor-not-allowed disabled:opacity-50'
const primaryAction = actionButton + ' bg-blue-700 text-white enabled:hover:bg-blue-800'
const secondaryAction = actionButton + ' border border-slate-200 bg-white text-blue-800 enabled:hover:bg-blue-50'

function ServiceChoice({ item, selected, onSelect, area, readOnly }) {
  const unavailable = Boolean(area) && workServiceModes(area, item).length === 0
  const contents = (
    <>
      <span className="relative grid size-12 shrink-0 place-items-center overflow-hidden rounded-xl bg-blue-50 text-blue-700">
        <AccountIcon name="briefcase" className="size-4" />
        {item.fotoURL ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={item.fotoURL} alt="" width="48" height="48" loading="lazy" decoding="async"
            onError={(event) => { event.currentTarget.hidden = true }} className="absolute inset-0 size-full object-cover" />
        ) : null}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block [overflow-wrap:anywhere] text-sm font-bold leading-snug text-slate-950">{item.titulo}</span>
        {item.categoria || item.valor ? (
          <span className="mt-0.5 flex flex-wrap gap-x-2 text-[12px] text-slate-600">
            {item.categoria ? <span>{item.categoria}</span> : null}
            {item.valor ? <span className="font-bold text-blue-800">{item.valor}</span> : null}
          </span>
        ) : null}
        {item.descricao ? <span className="mt-0.5 block line-clamp-2 [overflow-wrap:anywhere] text-[12px] leading-snug text-slate-600">{item.descricao}</span> : null}
        {unavailable ? <span className="mt-0.5 block text-[11px] text-slate-600">Sem modalidade disponível.</span> : null}
      </span>
    </>
  )

  if (readOnly || unavailable) return <div className="flex w-full items-start gap-3 py-2.5">{contents}</div>

  return (
    <button type="button" aria-pressed={selected} onClick={() => onSelect(item.id)}
      className="flex w-full items-start gap-3 rounded-lg py-2.5 text-left hover:bg-blue-50/60 focus-visible:outline-2 focus-visible:outline-blue-700">
      {contents}
      <span className={'mt-1 grid size-4 shrink-0 place-items-center rounded-full border ' + (selected ? 'border-blue-700 bg-blue-700 text-white' : 'border-slate-300 bg-white')}>
        {selected ? <AccountIcon name="check" className="size-3" /> : null}
      </span>
    </button>
  )
}

function WorkHours({ schedule, summary }) {
  if (schedule?.mode !== 'weekly') {
    return summary ? <div>
      <h3 className={sectionHeading}>Horários</h3>
      <p className="mt-0.5 text-[12px] text-slate-600">{summary}</p>
    </div> : null
  }

  return <details className="text-[12px] text-slate-600">
    <summary className="min-h-8 cursor-pointer py-1 font-extrabold text-slate-950">Horários de atendimento</summary>
    {summary ? <p className="mb-1">{summary}</p> : null}
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
      {WORK_DAYS.map(([key, name]) => {
        const day = schedule.days?.[key]
        const range = day?.mode === 'hours' ? day.start + '–' + day.end : day?.mode === 'flexible' ? 'Sem horário fixo' : 'Fechado'
        return <div key={key} className="contents"><dt>{name}</dt><dd>{range}</dd></div>
      })}
    </dl>
    <p className="mt-1 text-[11px]">{schedule.timeZone}</p>
  </details>
}

export default function PerfilPublico({ user, viewerUser, onClose, onPedirServico, onAgendar, onManageOwnProfile, serviceLocation }) {
  const targetUid = user?.uid || user?.id || user?.profissionalId || ''
  const viewerUid = viewerUser?.uid
  const ownProfile = Boolean(viewerUid && viewerUid === targetUid)
  const favorite = useFavoriteProfile(viewerUid, targetUid)
  const titleId = useId()
  const panel = useRef(null)
  const backButton = useRef(null)
  const actionPending = useRef(false)
  const [pendingAction, setPendingAction] = useState('')
  const [requestError, setRequestError] = useState('')
  const [selectedId, setSelectedId] = useState('')
  const policies = useProfessionalAvailability(viewerUid, targetUid ? [targetUid] : [])
  const availability = policies.data[targetUid] || user?.workAvailability
  const publicPortfolio = usePublicProfessionalServices({
    user: viewerUser,
    targetUid,
    enabled: Boolean(user && targetUid),
  })

  useEffect(() => {
    const previousFocus = document.activeElement
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    backButton.current?.focus({ preventScroll: true })
    return () => {
      document.body.style.overflow = previousOverflow
      if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true })
    }
  }, [])

  function handleDialogKey(event) {
    if (event.key === 'Escape') {
      event.preventDefault()
      onClose()
      return
    }
    if (event.key !== 'Tab') return
    const controls = panel.current?.querySelectorAll('button:not([disabled]), a[href]')
    if (!controls?.length) return
    const first = controls[0]
    const last = controls[controls.length - 1]
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault()
      first.focus()
    }
  }

  const dados = useMemo(() => {
    if (!user) return null

    const profile = user.profile || {}
    const prof = user.profissional || profile.profissional || {}
    const corre = user.corre || profile.corre || {}
    const trustStats = user.trustStats || profile.trustStats || {}
    const nome = pickText(user.nome, profile.nome, user.profissionalNome, 'Usuário')
    const cidade = pickText(user.profCidadeAtende, user.cidade, profile.cidade, prof.regiao, corre.regiao)
    const fotoPersonalizada = safeUrl(user.fotoURL || profile.fotoURL || user.avatarURL || profile.avatarURL)
    const avatarEmojiSalvo = pickText(user.avatarEmoji, profile.avatarEmoji)
    const fotoGoogle = safeUrl(user.photoURL || profile.photoURL)
    const fotoURL = fotoPersonalizada || (!avatarEmojiSalvo ? fotoGoogle : '')
    const avatarEmoji = avatarEmojiSalvo || getInitials(nome)
    const bio = pickText(user.bio, profile.bio, user.profResumo, prof.descricao, corre.bio)
    const { isCorre, isProfissional } = resolveLegacyAccountState({ sources: [user] })
    const legacyReviews = normalizeList(user.avaliacoes, profile.avaliacoes, user.reviews, profile.reviews, trustStats.avaliacoes)
      .filter((review) => {
        const rating = Number(review?.nota ?? review?.rating ?? review?.stars)
        return (rating >= 1 && rating <= 5) || pickText(review?.comentario, review?.comentarioCliente, review?.texto, review?.message)
      })
    const reputation = buildProfessionalReputation({ ...user, profile, trustStats })
    const withReviews = reputation.reviewCount || !legacyReviews.length
      ? reputation
      : buildProfessionalReputation({ ...user, profile, trustStats }, { reviewCount: legacyReviews.length })
    const profileVerified = [
      user.verificado, user.verified, user.perfilVerificado,
      profile.verificado, profile.verified, profile.perfilVerificado, trustStats.verificado,
    ].some((value) => value === true)

    const agendaAberta = (user.agendaAberta ?? profile.agendaAberta ?? prof.agendaAberta) !== false
    const statusProfissional = user.statusProfissional || profile.statusProfissional || prof.statusProfissional
    const ocupadoAte = user.ocupadoAte || profile.ocupadoAte || prof.ocupadoAte
    const allowPublicContact = (user.allowPublicContact ?? profile.allowPublicContact ?? prof.allowPublicContact) === true
    const whatsapp = allowPublicContact ? pickText(user.profWhats, prof.whatsapp, profile.whatsapp, user.whatsapp).replace(/[^0-9]/g, '') : ''
    const whatsappInternational = whatsapp && (whatsapp.startsWith('55') ? whatsapp : '55' + whatsapp)
    const whatsappHref = whatsappInternational?.length >= 10 && whatsappInternational.length <= 15
      ? 'https://wa.me/' + whatsappInternational
      : ''

    const workMode = isCorre && (!isProfissional || user.directoryWorkMode === 'corre') ? 'corre' : 'profissional'
    const profession = getProfessionDisplayName(user, { mode: workMode, fallback: '' })
    const specialty = isSpecificProfessionLabel(profession) ? profession : pickText(
      workMode === 'corre' ? (user.correTitulo || corre.titulo) : (user.profTitulo || prof.titulo),
      user.specialty, profile.titulo, workMode === 'corre' ? 'Tarefas e serviços do dia a dia' : 'Serviços especializados',
    )

    const preloadedCatalog = user.portfolioCatalogResolved === true
    const schemaVersion = Number(
      publicPortfolio.portfolioSchemaVersion
      || user.portfolioSchemaVersion
      || profile.portfolioSchemaVersion
      || 0
    )
    const portfolioSources = publicPortfolio.status === 'loaded'
      ? [publicPortfolio.services]
      : preloadedCatalog
        ? [user.portfolio]
        : []
    const portfolioRaw = normalizeList(...portfolioSources)
      .map((item, index) => {
        const categoriaId = pickText(item?.categoriaId, item?.categoryId)
        const categoriaMeta = getCategoryById(categoriaId)
        const categoriaNome = pickText(item?.categoriaNome, item?.categoryName, item?.categoria, item?.category, categoriaMeta?.label)
        const nomeServico = pickText(item?.nome, item?.titulo, item?.title, 'Trabalho cadastrado')
        const preco = pickText(item?.preco, item?.valor, item?.price)
        const faixaPreco = pickText(item?.faixaPreco, item?.valor, item?.priceRange, preco)
        const legacyPriceCents = parseServicePriceCents(faixaPreco)
        const fotos = normalizePortfolioFotos(item)

        return {
          id: String(item?.id || item?.key || `portfolio_${index}`),
          nome: nomeServico,
          titulo: nomeServico,
          descricao: pickText(item?.descricao, item?.description),
          preco,
          faixaPreco,
          valor: servicePriceLabel(item?.modalidadePreco, item?.precoCentavos)
            || (legacyPriceCents ? formatServicePriceCents(legacyPriceCents) : faixaPreco),
          categoriaId,
          categoriaNome,
          categoria: categoriaNome,
          tempoMedio: pickText(item?.tempoMedio, item?.tempo, item?.duration),
          regiao: pickText(item?.regiao, item?.regiaoAtendimento, item?.region, cidade),
          sourceSchemaVersion: Number(item?.sourceSchemaVersion || item?.schemaVersion || schemaVersion || 1),
          atendeDomicilio: item?.atendeDomicilio ?? item?.domicilio ?? true,
          urgente: item?.urgente ?? item?.urgent ?? false,
          ativo: item?.ativo ?? item?.active ?? true,
          fotos,
          fotoURL: fotos[0] || '',
        }
      })
      .filter((item) => item.ativo !== false && (item.titulo || item.descricao || item.valor || item.categoria || item.fotos.length))

    const portfolio = Array.from(
      portfolioRaw.reduce((acc, item) => {
        const key = item.id || `${item.titulo}_${item.categoria}_${item.valor}_${item.fotoURL}`
        const current = acc.get(key)

        if (!current) {
          acc.set(key, item)
          return acc
        }

        const fotos = Array.from(new Set([...(current.fotos || []), ...(item.fotos || [])])).slice(0, 5)
        acc.set(key, {
          ...current,
          ...item,
          descricao: item.descricao || current.descricao,
          valor: item.valor || current.valor,
          preco: item.preco || current.preco,
          faixaPreco: item.faixaPreco || current.faixaPreco,
          categoria: item.categoria || current.categoria,
          categoriaNome: item.categoriaNome || current.categoriaNome,
          tempoMedio: item.tempoMedio || current.tempoMedio,
          regiao: item.regiao || current.regiao,
          fotos,
          fotoURL: fotos[0] || item.fotoURL || current.fotoURL || '',
        })
        return acc
      }, new Map()).values()
    ).slice(0, 8)

    return {
      nome, cidade, fotoURL, avatarEmoji, bio, workMode, isCorre, isProfissional, specialty, profileVerified,
      agendaAberta, statusProfissional, ocupadoAte, whatsappHref,
      reputation: withReviews, portfolio, portfolioSchemaVersion: schemaVersion,
      experience: pickText(user.profExperiencia, prof.experiencia, user.correExperiencia, corre.experiencia),
      transport: pickText(user.correTransporte, corre.transporte),
    }
  }, [publicPortfolio.portfolioSchemaVersion, publicPortfolio.services, publicPortfolio.status, user])

  if (!dados) return null

  const hasPreloadedCatalog = user.portfolioCatalogResolved === true
  const portfolioLoading = ['idle', 'loading'].includes(publicPortfolio.status) && !hasPreloadedCatalog
  const portfolioReadFailed = ['error', 'auth_error'].includes(publicPortfolio.status)
  const area = availability?.area
  const serviceOptions = area
    ? dados.portfolio.filter((item) => workServiceModes(area, item).length > 0)
    : dados.portfolio
  const selectedService = serviceOptions.find((item) => item.id === selectedId)
    || serviceOptions.find((item) => item.id === user.matchedService?.id)
    || serviceOptions[0]
    || null
  const profileForRequest = {
    ...user,
    portfolio: dados.portfolio,
    portfolioSchemaVersion: dados.portfolioSchemaVersion,
    portfolioSource: publicPortfolio.source === 'none' ? user.portfolioSource : publicPortfolio.source,
  }
  const contractable = resolveContractableService(profileForRequest, selectedService)
  const availableService = Boolean(contractable && (!area || workServiceModes(area, contractable).length))
  const busy = Boolean(pendingAction)
  const agendaOpen = availability?.agendaOpen ?? dados.agendaAberta
  const now = Date.now()
  const acceptsImmediate = availability?.acceptsImmediate !== false
  const withinHours = canStartWorkNow(availability?.schedule, now)
  const isWorking = dados.statusProfissional === 'em_servico' || Number(dados.ocupadoAte) > now
  const presenceVisible = user.showOnlineStatus !== false && typeof user.online === 'boolean'
  const online = user.online === true && (Number(user.onlineUntil) > now || isOnlineRecente(user, now))
  const busyUntil = formatOcupadoAte(dados.ocupadoAte)
  const workStatus = isWorking ? 'Em serviço' + (busyUntil ? ' até ' + busyUntil : '')
    : !acceptsImmediate ? 'Pedidos imediatos pausados'
    : !withinHours ? 'Fora do horário de atendimento'
    : availability ? 'Aceita pedidos imediatos' : ''
  const hoursLabel = availability ? describeProfessionalHours({ ...availability, acceptsImmediate: true }, now) : ''
  const visibleHours = hoursLabel !== 'Dentro do horário de atendimento' ? hoursLabel : ''
  const areaLabels = (area?.modes || []).map((mode) => SERVICE_MODES[mode]).filter(Boolean)
  const radiusLabel = area?.modes?.includes('client_address')
    ? (area.radiusKm > 0 ? 'Até ' + area.radiusKm + ' km da base' : 'Sem limite de distância')
    : ''
  const responseLabel = formatProfessionalResponseTime(dados.reputation.averageResponseTimeMs, dados.reputation.responseSamples)
  const favoriteLabel = favorite.saved ? 'Remover dos favoritos' : 'Adicionar aos favoritos'
  const showFavorite = canFavorite(viewerUid, targetUid)

  async function requestService(action) {
    if (actionPending.current) return
    const callback = action === 'schedule' ? onAgendar : onPedirServico
    if (!callback) return
    actionPending.current = true
    setPendingAction(action)
    setRequestError('')
    try {
      await callback(profileForRequest, selectedService)
    } catch {
      setRequestError('Não foi possível abrir a solicitação. Tente novamente.')
    } finally {
      actionPending.current = false
      setPendingAction('')
    }
  }

  function shareProfile() {
    const text = dados.nome + ' no Corre Aqui'
    if (navigator.share) {
      navigator.share({ title: text, text, url: window.location.href }).catch(() => {})
    } else {
      navigator.clipboard?.writeText(window.location.href).catch(() => {})
    }
  }

  return (
    <div className="fixed inset-0 z-[99999] flex items-center justify-center bg-slate-950/35 sm:p-4"
      onClick={(event) => { if (event.target === event.currentTarget) onClose() }}>
      <section ref={panel} role="dialog" aria-modal="true" aria-labelledby={titleId} onKeyDown={handleDialogKey} data-public-profile
        className="grid h-dvh w-full min-w-0 grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden bg-white text-slate-950 sm:h-auto sm:max-h-[calc(100dvh-2rem)] sm:max-w-[520px] sm:rounded-[22px] sm:shadow-xl">
        <div className="border-b border-slate-200">
          <header data-public-profile-header className="grid grid-cols-[44px_minmax(0,1fr)_44px] items-center gap-2 px-3 pt-[max(0.25rem,env(safe-area-inset-top))] pb-1">
            <button ref={backButton} type="button" aria-label="Voltar" onClick={onClose} className={iconButton}>
              <AccountIcon name="back" />
            </button>
            <h2 id={titleId} className="text-center text-sm font-extrabold leading-tight">
              Ficha pública
            </h2>
            {showFavorite ? (
              <button type="button" onClick={favorite.toggle} disabled={favorite.disabled} aria-busy={favorite.busy}
                aria-label={favoriteLabel} aria-pressed={favorite.saved} title={favoriteLabel}
                className={iconButton + (favorite.saved ? ' bg-blue-50 [&_svg]:fill-blue-200' : '')}>
                {favorite.busy ? (
                  <span aria-hidden="true" className="size-4 rounded-full border-2 border-blue-700/30 border-t-blue-700 motion-safe:animate-spin" />
                ) : <AccountIcon name="heart" />}
              </button>
            ) : null}
          </header>
          {showFavorite && favorite.error ? (
            <p role="alert" className="mx-4 mb-2 break-words rounded-lg bg-rose-50 px-3 py-2 text-[13px] leading-snug text-rose-900">{favorite.error}</p>
          ) : null}
        </div>

        <div data-public-profile-scroll className="min-h-0 overflow-y-auto overscroll-contain px-4 pb-3 sm:px-5">
          <div className="flex items-start gap-3 py-4">
            <span aria-hidden="true" className="relative grid size-14 shrink-0 place-items-center rounded-full bg-blue-50 text-lg font-extrabold text-blue-800 sm:size-16">
              {dados.avatarEmoji}
              {dados.fotoURL ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={dados.fotoURL} alt="" width="64" height="64" decoding="async" onError={(event) => { event.currentTarget.hidden = true }}
                  className="absolute inset-0 size-full rounded-full object-cover" />
              ) : null}
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex items-start gap-1.5">
                <h3 className="min-w-0 [overflow-wrap:anywhere] text-base font-extrabold leading-tight sm:text-lg">{dados.nome}</h3>
                {dados.profileVerified ? (
                  <span role="img" aria-label="Perfil verificado" title="Perfil verificado" className="mt-0.5 grid size-4 shrink-0 place-items-center rounded-full bg-blue-700 text-white">
                    <AccountIcon name="check" className="size-3" />
                  </span>
                ) : null}
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-1">
                {dados.isCorre ? <WorkModalityBadge mode="corre" /> : null}
                {dados.isProfissional ? <WorkModalityBadge mode="profissional" /> : null}
              </div>
              <p className="mt-0.5 [overflow-wrap:anywhere] text-[13px] font-semibold text-slate-700">{dados.specialty}</p>
              {dados.cidade ? <p className="mt-0.5 flex items-center gap-1 [overflow-wrap:anywhere] text-[12px] text-slate-600"><AccountIcon name="pin" className="size-3.5 shrink-0" />{dados.cidade}</p> : null}
              {presenceVisible ? <p className={'mt-1.5 flex items-center gap-1.5 text-[12px] font-semibold ' + (online ? 'text-emerald-700' : 'text-slate-600')}>
                <span aria-hidden="true" className={'size-2 shrink-0 rounded-full ' + (online ? 'bg-emerald-500' : 'bg-slate-400')} />{online ? 'Online' : 'Offline'}
              </p> : null}
              {workStatus ? <p className="mt-1 text-[12px] text-slate-600">{workStatus}</p> : null}
              <p className="mt-0.5 text-[12px] text-slate-600">{agendaOpen ? 'Recebe solicitações de agendamento' : 'Agenda fechada'}</p>
            </div>
          </div>

          <section aria-label="Reputação profissional" className="border-y border-slate-200 py-2.5">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-slate-600">
              {dados.reputation.reviewCount === 0 ? <span>Ainda sem avaliações</span> : (
                <span className="inline-flex items-center gap-1 font-semibold text-slate-800">
                  {dados.reputation.rating !== null ? <><AccountIcon name="star" className="size-3.5 fill-amber-500 text-amber-600" />
                    {dados.reputation.rating.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} · </> : null}
                  {dados.reputation.reviewCount} {dados.reputation.reviewCount === 1 ? 'avaliação' : 'avaliações'}
                </span>
              )}
              {dados.reputation.completedServices > 0 ? <span>{dados.reputation.completedServices} {dados.reputation.completedServices === 1 ? 'serviço concluído' : 'serviços concluídos'}</span> : null}
              {responseLabel ? <span>{responseLabel}</span> : null}
            </div>
          </section>

          <section className="py-3" aria-label="Serviços publicados">
            <h3 className={sectionHeading}>Serviços publicados</h3>
            {portfolioLoading ? (
              <p role="status" className="mt-1 text-[13px] text-slate-600">Carregando serviços…</p>
            ) : portfolioReadFailed ? (
              <p role="alert" className="mt-1 text-[13px] text-amber-900">
                {dados.portfolio.length ? 'Não foi possível atualizar os serviços. Exibindo a última lista confirmada.' : 'Não foi possível carregar os serviços agora.'}
              </p>
            ) : !dados.portfolio.length ? (
              <p className="mt-1 text-[13px] text-slate-600">Este perfil ainda não publicou serviços.</p>
            ) : null}
            {dados.portfolio.length ? (
              <ul className="mt-1 divide-y divide-slate-100">
                {dados.portfolio.map((item) => (
                  <li key={item.id}><ServiceChoice item={item} selected={selectedService?.id === item.id}
                    onSelect={setSelectedId} area={area} readOnly={ownProfile} /></li>
                ))}
              </ul>
            ) : null}
          </section>

          {dados.bio || dados.experience || dados.transport || areaLabels.length || availability?.schedule || serviceLocation && user.coverage === 'outside' ? (
            <section className="space-y-2 border-t border-slate-200 py-3" aria-label="Sobre o atendimento">
              {dados.bio || dados.experience || dados.transport ? <div>
                <h3 className={sectionHeading}>Sobre</h3>
                {dados.bio ? <p className="mt-1 whitespace-pre-line [overflow-wrap:anywhere] text-[13px] leading-relaxed text-slate-700">{dados.bio}</p> : null}
                {dados.experience ? <p className="mt-0.5 [overflow-wrap:anywhere] text-[12px] text-slate-600">Experiência · {dados.experience}</p> : null}
                {dados.transport ? <p className="mt-0.5 [overflow-wrap:anywhere] text-[12px] text-slate-600">Transporte · {dados.transport}</p> : null}
              </div> : null}
              {areaLabels.length ? <div>
                <h3 className={sectionHeading}>Área de atendimento</h3>
                <p className="mt-0.5 text-[12px] text-slate-600">{areaLabels.join(' · ')}{radiusLabel ? ' · ' + radiusLabel : ''}</p>
              </div> : null}
              {serviceLocation && user.coverage === 'outside' ? <p className="text-[12px] text-amber-900">O endereço da busca está fora da área de visitas.</p> : null}
              <WorkHours schedule={availability?.schedule} summary={visibleHours} />
            </section>
          ) : null}
        </div>

        <footer aria-label={ownProfile ? 'Gerenciar meu perfil' : 'Ações de contratação'}
          className="border-t border-slate-200 bg-white px-4 pt-2.5 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-5">
          {requestError ? <p role="alert" className="mb-2 text-[12px] text-rose-800">{requestError}</p> : null}
          <div className="grid grid-cols-2 gap-2">
            {ownProfile ? (
              <>
                <button type="button" onClick={() => onManageOwnProfile?.('perfilProfissional')} disabled={!onManageOwnProfile} className={primaryAction}>Editar meu perfil</button>
                <button type="button" onClick={() => onManageOwnProfile?.('portfolio')} disabled={!onManageOwnProfile} className={secondaryAction}>Gerenciar serviços</button>
              </>
            ) : (
              <>
                <button type="button" onClick={() => requestService('request')} aria-busy={pendingAction === 'request'}
                  disabled={!viewerUid || !onPedirServico || !availableService || !acceptsImmediate || !withinHours || busy} className={primaryAction}>Criar pedido</button>
                <button type="button" onClick={() => requestService('schedule')} aria-busy={pendingAction === 'schedule'}
                  disabled={!viewerUid || !onAgendar || !availableService || !agendaOpen || busy} className={secondaryAction}>Solicitar agendamento</button>
              </>
            )}
          </div>
          <div className="mt-1 flex flex-wrap items-center justify-center gap-x-4">
            {!ownProfile && dados.whatsappHref ? (
              <a href={dados.whatsappHref} target="_blank" rel="noreferrer" className="inline-flex min-h-10 items-center gap-1 text-xs font-bold text-emerald-800 hover:underline">
                <AccountIcon name="phone" className="size-3.5" />WhatsApp
              </a>
            ) : null}
            <button type="button" onClick={shareProfile} className="min-h-10 text-xs font-bold text-slate-600 hover:underline">Compartilhar perfil</button>
          </div>
        </footer>
      </section>
    </div>
  )
}
