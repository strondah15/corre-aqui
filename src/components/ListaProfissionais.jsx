'use client'

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { ref, onValue, query, limitToLast } from '@/lib/firebaseDebug'
import { database } from '@/lib/firebase'
import CardProfissional from './CardProfissional'
import { CATEGORIES, categoryMatches, getCategoryById } from '@/constants/categories'
import { getProfessionDisplayName, getProfessionSearchText, normalizeProfessionSearchText } from '@/constants/professions'
import { canAppearInPublicDirectory } from '@/lib/publicWorkProfile'
import { buildProfessionalReputation } from '@/lib/professionalReputation'
import { clientAddressCoverage, describeProfessionalHours, serviceCoordinates } from '@/lib/professionalAvailability'
import { useProfessionalAvailability } from '@/lib/useProfessionalAvailability'


const safeStr = (v) => String(v || '').trim()
const DIRECTORY_PREVIEW_SIZE = 4
const DIRECTORY_PAGE_SIZE = 12
let profissionaisCache = []
let profissionaisCacheReady = false

function getFotoPersonalizada(user = {}, profile = {}, profissional = {}) {
  return safeStr(
    user.fotoURL ||
      user.avatarUrl ||
      user.avatarURL ||
      user.imagem ||
      user.imageUrl ||
      profile.fotoURL ||
      profile.avatarUrl ||
      profile.avatarURL ||
      profile.imagem ||
      profile.imageUrl ||
      user.perfil?.fotoURL ||
      profissional.fotoURL ||
      user.corre?.fotoURL ||
      profile.corre?.fotoURL ||
      ''
  )
}

function getGoogleFoto(user = {}, profile = {}, profissional = {}) {
  return safeStr(
    user.photoURL ||
      profile.photoURL ||
      user.perfil?.photoURL ||
      profissional.photoURL ||
      user.corre?.photoURL ||
      profile.corre?.photoURL ||
      ''
  )
}

function getFotoURL(user = {}, profile = {}, profissional = {}, avatarEmoji = '') {
  // Ordem de exibicao: foto salva no app, emoji/avatar, foto do Google, iniciais.
  return getFotoPersonalizada(user, profile, profissional) || (!avatarEmoji ? getGoogleFoto(user, profile, profissional) : '')
}

function safeImageUrl(v) {
  const s = safeStr(v)
  if (!s) return ''
  if (/^https?:\/\//i.test(s)) return s
  if (/^blob:/i.test(s)) return s
  if (/^data:image\/(?:png|jpe?g|webp|gif);base64,/i.test(s)) return s
  return ''
}

function getFirstCategoryId(...values) {
  for (const value of values) {
    if (!value) continue
    if (Array.isArray(value)) {
      const found = value.find(Boolean)
      if (found) return found
      continue
    }
    return value
  }
  return ''
}

function isSpecificProfessionLabel(label) {
  const normalized = normalizeProfessionSearchText(label)
  return normalized && !['corre rapido', 'profissional local', 'profissional'].includes(normalized)
}

function getCompactCategoryLabel(item = {}, mode = 'profissional') {
  const profile = item?.profile || {}
  const profissional = item?.profissional || {}
  const corre = item?.corre || {}
  const professionLabel = getProfessionDisplayName(item, { mode, fallback: '' })
  if (isSpecificProfessionLabel(professionLabel)) return professionLabel

  const categoryId = mode === 'corre'
    ? getFirstCategoryId(item?.correCategorias, profile?.correCategorias, corre?.categorias, item?.servicos, profile?.servicos)
    : getFirstCategoryId(item?.profCategorias, profile?.profCategorias, profissional?.profCategorias, profissional?.categorias)
  const category = getCategoryById(categoryId)

  return safeStr(
    category?.label ||
      (mode === 'corre'
        ? item?.correTitulo || corre?.titulo || 'Corre rápido'
        : profissional?.titulo || item?.profTitulo || profile?.titulo || item?.titulo || 'Profissional')
  )
}

function getCompactLocation(item = {}, mode) {
  const profile = item?.profile || {}
  const profissional = item?.profissional || {}
  const corre = item?.corre || {}
  const city = safeStr(item?.cidade || profile?.cidade || profissional?.cidade)
  const district = safeStr(item?.bairro || profile?.bairro)
  const area = safeStr(mode === 'corre' ? item?.correRegiao || corre?.regiao : item?.profCidadeAtende || profissional?.regiao)
  if (area && ![city, district].some((part) => normalizeProfessionSearchText(part) === normalizeProfessionSearchText(area))) return area
  return [...new Set([district, city].filter(Boolean))].join(', ') || area || safeStr(item?.regiao)
}

function DirectoryChevron({ className = 'h-5 w-5' }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className={`${className} shrink-0 text-blue-700`} fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <path d="m9 5 7 7-7 7" />
    </svg>
  )
}

export function DirectoryModeSwitch({ mode, onChange }) {
  return (
    <div role="group" aria-label="Tipo de perfil" className="inline-grid shrink-0 grid-cols-2 rounded-full bg-blue-50 p-0.5">
      {[
        ['corre', 'Corre'],
        ['profissional', 'Pro'],
      ].map(([value, label]) => (
        <button
          key={value}
          type="button"
          aria-pressed={mode === value}
          onClick={() => onChange(value)}
          className={`min-h-9 rounded-full px-4 text-[13px] font-bold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 sm:px-5 sm:text-sm ${mode === value ? 'bg-[#073be4] text-white' : 'text-slate-600 hover:bg-blue-100'}`}
        >
          {label}
        </button>
      ))}
    </div>
  )
}

function DirectoryRow({ item, mode, onAbrir }) {
  const profile = item?.profile || {}
  const profissional = item?.profissional || {}
  const corre = item?.corre || {}
  const nome = safeStr(item?.nome || profile?.nome || 'Profissional')
  const avatar = safeStr(item?.avatarEmoji || profile?.avatarEmoji || item?.perfil?.avatarEmoji)
    || nome.split(/\s+/).slice(0, 2).map((part) => part[0]).join('').toUpperCase()
  const fotoURL = safeImageUrl(item?.fotoURL || profile?.fotoURL || profissional?.fotoURL || corre?.fotoURL || item?.photoURL || profile?.photoURL)
  const especialidade = getCompactCategoryLabel(item, mode)
  const cidade = getCompactLocation(item, mode) || 'Região não informada'
  const isOnline = item?.online === true
  const completedServices = buildProfessionalReputation(item).completedServices
  const servicesLabel = `${completedServices.toLocaleString('pt-BR')} serviço${completedServices === 1 ? '' : 's'}`
  const availability = item.workAvailability
  const hours = describeProfessionalHours(availability)
  const coverage = item.workCoverage === 'inside' ? 'Na sua área para visitas'
    : item.workCoverage === 'outside' ? 'Fora da sua área para visitas'
      : availability?.area?.radiusKm > 0 ? 'Visitas até ' + availability.area.radiusKm + ' km' : ''

  return (
    <li className="relative after:pointer-events-none after:absolute after:right-0 after:bottom-0 after:left-16 after:h-px after:bg-slate-200 last:after:hidden min-[480px]:after:left-20">
      <button
        type="button"
        onClick={() => onAbrir?.(item)}
        className="grid w-full grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 py-3.5 text-left transition-colors hover:bg-blue-50/45 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 min-[480px]:gap-4 min-[480px]:py-4"
      >
        <span className="relative grid h-13 w-13 place-items-center rounded-full bg-blue-50 text-sm font-bold text-blue-800 min-[480px]:h-16 min-[480px]:w-16">
          <span aria-hidden="true">{avatar}</span>
          {fotoURL ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img key={fotoURL} src={fotoURL} alt="" width="64" height="64" loading="lazy" decoding="async" onError={(event) => { event.currentTarget.hidden = true }} className="absolute inset-0 h-full w-full rounded-full object-cover" />
          ) : null}
          {isOnline ? (
            <span className="absolute right-0 bottom-0 h-3.5 w-3.5 rounded-full border-2 border-white bg-green-500 sm:h-4 sm:w-4">
              <span className="sr-only">Online</span>
            </span>
          ) : null}
        </span>
        <span className="min-w-0">
          <span className="block truncate text-[15px] leading-tight font-extrabold text-slate-950 min-[480px]:text-lg" title={nome}>{nome}</span>
          <span className="mt-1 flex min-w-0 items-center gap-1.5 text-xs leading-tight font-semibold text-slate-600 min-[480px]:text-sm">
            <span className="truncate" title={especialidade}>{especialidade}</span>
            <span aria-hidden="true">·</span>
            <span className="shrink-0">{servicesLabel}</span>
          </span>
          <span className="mt-1 flex min-w-0 items-center gap-1.5 text-xs leading-tight text-slate-500 min-[480px]:text-sm">
            <svg aria-hidden="true" viewBox="0 0 20 20" className="h-3.5 w-3.5 shrink-0" fill="currentColor">
              <path fillRule="evenodd" d="M10 1.5a6 6 0 0 0-6 6c0 4.1 6 10.75 6 10.75S16 11.6 16 7.5a6 6 0 0 0-6-6Zm0 8.1a2.1 2.1 0 1 0 0-4.2 2.1 2.1 0 0 0 0 4.2Z" clipRule="evenodd" />
            </svg>
            <span className="truncate" title={cidade}>{cidade}</span>
          </span>
          {coverage || hours ? <span className="mt-1 block text-xs leading-tight text-slate-600">
            {[coverage, hours].filter(Boolean).join(' · ')}
          </span> : null}
        </span>
        <DirectoryChevron />
      </button>
    </li>
  )
}

function DirectoryRows({ items, mode, onAbrir }) {
  if (items.length === 0) {
    return <p className="py-5 text-sm text-slate-600">Nenhum perfil encontrado com esses filtros.</p>
  }
  return (
    <ul>
      {items.map((item) => <DirectoryRow key={item.uid} item={item} mode={mode} onAbrir={onAbrir} />)}
    </ul>
  )
}

function normalizeUsers(raw) {
  const entries = Array.isArray(raw)
    ? raw.map((value, index) => [value?.uid || value?.id || `provider_${index}`, value])
    : Object.entries(raw || {})

  // ✅ mantém tudo que já existe e cria campos "planos" para a lista funcionar
  // mesmo quando os dados estão salvos em users/{uid}/profile ou users/{uid}/profissional
  return entries.map(([uid, v]) => {
    const user = v || {}
    const profile = user.profile || {}
    const profissional = user.profissional || {}
    const avatarEmoji = user.avatarEmoji || profile.avatarEmoji || user.perfil?.avatarEmoji || ''
    const primaryCategoryId = safeStr(
      user.primaryCategoryId ||
        user.categoriaId ||
        user.categoryId ||
        profile.primaryCategoryId ||
        profile.categoriaId ||
        profile.categoryId ||
        ''
    )
    const professionId = safeStr(
      user.professionId ||
        user.profissaoId ||
        profile.professionId ||
        profile.profissaoId ||
        profissional.professionId ||
        user.corre?.professionId ||
        profile.corre?.professionId ||
        ''
    )
    const professionName = safeStr(
      user.professionName ||
        user.profissaoNome ||
        user.customProfession ||
        profile.professionName ||
        profile.profissaoNome ||
        profile.customProfession ||
        profissional.professionName ||
        profissional.profissaoNome ||
        user.profTitulo ||
        profile.profTitulo ||
        user.correTitulo ||
        profile.correTitulo ||
        ''
    )
    const professionSource = safeStr(user.professionSource || profile.professionSource || (professionId ? 'catalog' : professionName ? 'custom' : ''))
    const hasProfissionalNode = profissional && typeof profissional === 'object' && Object.keys(profissional).length > 0
    const isProfissional = !!(user.isProfissional || profile.isProfissional || profissional?.ativo || (hasProfissionalNode && profissional.ativo !== false))
    const isCorre = !!(user.isCorre || profile.isCorre || profile?.corre?.ativo || user?.corre?.ativo)
    const profCategoriasBase = Array.isArray(user.profCategorias)
      ? user.profCategorias
      : Array.isArray(profile.profCategorias)
        ? profile.profCategorias
        : Array.isArray(profissional.profCategorias)
          ? profissional.profCategorias
          : []
    const correCategoriasBase = Array.isArray(user.correCategorias)
      ? user.correCategorias
      : Array.isArray(profile.correCategorias)
        ? profile.correCategorias
        : Array.isArray(user.servicos)
          ? user.servicos
          : Array.isArray(profile.servicos)
            ? profile.servicos
            : []

    return {
      uid,
      ...user,
      nome: user.nome || profile.nome || 'Profissional',
      fotoURL: getFotoURL(user, profile, profissional, avatarEmoji),
      avatarEmoji,
      cidade: user.cidade || profile.cidade || '',
      profileStatus: user.profileStatus || user.publicStatus || user.statusPublico || profile.profileStatus || profile.publicStatus || '',
      primaryCategoryId,
      categoriaId: primaryCategoryId,
      professionId,
      professionName,
      professionSource,
      customProfession: safeStr(user.customProfession || profile.customProfession || ''),
      profissaoId: professionId,
      profissaoNome: professionName,
      isProfissional,
      isCorre,
      profCategorias: profCategoriasBase.length || !primaryCategoryId || !isProfissional ? profCategoriasBase : [primaryCategoryId],
      correCategorias: correCategoriasBase.length || !primaryCategoryId || !isCorre ? correCategoriasBase : [primaryCategoryId],
      corre: user.corre || profile.corre || {},
      correTitulo:
        user?.corre?.titulo ||
        profile?.corre?.titulo ||
        profile?.correTitulo ||
        user?.correTitulo ||
        'Corre rápido',
      correResumo:
        user?.corre?.bio ||
        profile?.corre?.bio ||
        profile?.correBio ||
        user?.correBio ||
        profile.bio ||
        '',
      correTransporte:
        user?.corre?.transporte ||
        profile?.corre?.transporte ||
        profile?.correTransporte ||
        user?.correTransporte ||
        '',
      correRegiao:
        user?.corre?.regiao ||
        profile?.corre?.regiao ||
        profile?.correRegiao ||
        user?.correRegiao ||
        profile.cidade ||
        user.cidade ||
        '',
      correDisponibilidade:
        user?.corre?.disponibilidade ||
        profile?.corre?.disponibilidade ||
        profile?.correDisponibilidade ||
        user?.correDisponibilidade ||
        '',
      correExperiencia:
        user?.corre?.experiencia ||
        profile?.corre?.experiencia ||
        profile?.correExperiencia ||
        user?.correExperiencia ||
        '',
      profResumo:
        user.profResumo ||
        profile.descricao ||
        profile.bio ||
        profissional.descricao ||
        profissional.titulo ||
        '',
      profCidadeAtende:
        user.profCidadeAtende ||
        profile.cidade ||
        profissional.regiao ||
        profissional.cidade ||
        user.cidade ||
        '',
      profPrecoBase: user.profPrecoBase || profile.preco || profissional.preco || '',
      profWhats: user.profWhats || profile.whatsapp || profissional.whatsapp || '',
      profExperiencia: user.profExperiencia || profile.profExperiencia || profissional.experiencia || '',
      statusProfissional: user.statusProfissional || profile.statusProfissional || profissional.statusProfissional || 'disponivel',
      ocupadoAte: user.ocupadoAte || profile.ocupadoAte || profissional.ocupadoAte || null,
      agendaAberta: user.agendaAberta ?? profile.agendaAberta ?? profissional.agendaAberta ?? true,
      profile,
      profissional,
    }
  })
}

export default function ListaProfissionais({
  mode = 'profissional', // profissional | corre | ambos
  categoriaId = '', // filtra por categoria
  search = '',
  limit = 200,
  itemsSource = null,
  onAbrirPerfil,
  onAgendar,
  onModeChange,
  showHeader = true,
  compact = false,
  viewerUid,
}) {
  const hasExternalItems = Array.isArray(itemsSource)
  const [items, setItems] = useState(() => (profissionaisCacheReady ? profissionaisCache : []))
  const [loading, setLoading] = useState(() => !hasExternalItems && !profissionaisCacheReady)
  const [buscaLocal, setBuscaLocal] = useState(search || '')
  const [categoriaLocal, setCategoriaLocal] = useState(categoriaId || '')
  const [visibleLimit, setVisibleLimit] = useState(DIRECTORY_PAGE_SIZE)
  const [directoryOpen, setDirectoryOpen] = useState(false)
  const [locationCheck, setLocationCheck] = useState(null)
  const dialogRef = useRef(null)
  const dialogId = useId()
  const sourceItems = useMemo(
    () => (hasExternalItems ? normalizeUsers(itemsSource) : items).filter((item) => canAppearInPublicDirectory(item)),
    [hasExternalItems, itemsSource, items]
  )

  // Mantém compatível com o Mapadinamico: se o pai mandar busca/categoria,
  // a lista atualiza; se não mandar, o próprio componente controla tudo.
  useEffect(() => {
    setBuscaLocal(search || '')
  }, [search])

  useEffect(() => {
    setCategoriaLocal(categoriaId || '')
  }, [categoriaId])

  useEffect(() => {
    if (compact) setVisibleLimit(DIRECTORY_PAGE_SIZE)
  }, [compact, mode, buscaLocal, categoriaLocal])

  useEffect(() => {
    if (hasExternalItems) {
      setLoading(false)
      return undefined
    }

    setLoading(true)

    // ✅ leitura simples (depois otimizamos com índices / queries)
    const usersRef = query(ref(database, 'publicProfiles'), limitToLast(Number(limit) || 200))

    const off = onValue(
      usersRef,
      (snap) => {
        const list = normalizeUsers(snap.val()).filter((item) => canAppearInPublicDirectory(item))
        profissionaisCache = list
        profissionaisCacheReady = true
        setItems(list)
        setLoading(false)
      },
      () => setLoading(false)
    )

    return () => off()
  }, [hasExternalItems, limit])

  const categoriasFiltro = useMemo(() => {
    const base = Array.isArray(CATEGORIES) ? CATEGORIES : []
    return [{ id: '', label: 'Todos', emoji: '✨', accent: '#0f172a' }, ...base]
  }, [])

  const categoriaLabel = useMemo(() => {
    const c = getCategoryById(categoriaLocal)
    return c ? `${c.emoji} ${c.label}` : ''
  }, [categoriaLocal])

  const filtrados = useMemo(() => {
    const t = normalizeProfessionSearchText(buscaLocal)
    return (sourceItems || [])
      .filter((u) => {
        const isProf = !!u.isProfissional
        const isCorre = !!u.isCorre
        if (mode === 'profissional' && !isProf) return false
        if (mode === 'corre' && !isCorre) return false
        if (mode === 'ambos' && !(isProf || isCorre)) return false

        // categoria
        if (categoriaLocal) {
          const cats =
            mode === 'corre'
              ? Array.isArray(u.correCategorias)
                ? u.correCategorias
                : Array.isArray(u.profCategorias)
                  ? u.profCategorias
                  : []
              : Array.isArray(u.profCategorias)
                ? u.profCategorias
                : []
          if (!cats.some((cat) => categoryMatches(cat, categoriaLocal))) return false
        }

        if (!t) return true
        const nome = normalizeProfessionSearchText(u.nome || u.profile?.nome || '')
        const resumo = normalizeProfessionSearchText(
          u.profResumo ||
          u.correResumo ||
          u.profissional?.descricao ||
          u.profile?.descricao ||
          ''
        )
        const cidade = normalizeProfessionSearchText(
          u.profCidadeAtende ||
          u.correRegiao ||
          u.cidade ||
          u.profile?.cidade ||
          ''
        )
        const titulo = normalizeProfessionSearchText(
          u.profissional?.titulo ||
          u.profile?.titulo ||
          u.correTitulo ||
          ''
        )
        const transporte = normalizeProfessionSearchText(u.correTransporte || '')
        const profissao = getProfessionSearchText(u)
        return nome.includes(t) || resumo.includes(t) || cidade.includes(t) || titulo.includes(t) || transporte.includes(t) || profissao.includes(t)
      })
      .sort((a, b) => {
        const onlineDiff = Number(b.online === true) - Number(a.online === true)
        if (onlineDiff) return onlineDiff
        return Number(b.updatedAt || b.updatedAtMs || 0) - Number(a.updatedAt || a.updatedAtMs || 0)
      })
  }, [sourceItems, mode, categoriaLocal, buscaLocal])

  const visibleProviders = compact ? filtrados.slice(0, directoryOpen ? visibleLimit : DIRECTORY_PREVIEW_SIZE) : []
  const workAvailability = useProfessionalAvailability(viewerUid, visibleProviders.map((item) => item.uid))
  const location = locationCheck?.uid === viewerUid ? locationCheck : null
  const directoryItems = visibleProviders.map((item) => {
    const availability = workAvailability.data[item.uid]
    const workCoverage = location?.point ? clientAddressCoverage(availability?.area, location.point) : 'unknown'
    return { ...item, workAvailability: availability, workCoverage }
  })
  if (location?.point) {
    const rank = { inside: 0, legacy: 1, unknown: 1, unavailable: 1, outside: 2 }
    directoryItems.sort((a, b) => rank[a.workCoverage] - rank[b.workCoverage])
  }

  function checkLocation() {
    if (!viewerUid) return
    if (!navigator.geolocation) { setLocationCheck({ uid: viewerUid, error: true }); return }
    setLocationCheck({ uid: viewerUid, loading: true })
    navigator.geolocation.getCurrentPosition(({ coords }) => {
      const point = serviceCoordinates({ lat: coords.latitude, lng: coords.longitude })
      setLocationCheck({ uid: viewerUid, point, error: !point })
    }, () => setLocationCheck({ uid: viewerUid, error: true }), { timeout: 8_000, maximumAge: 30_000 })
  }

  const openWhatsapp = useCallback((u) => {
    const w = String(u?.profWhats || '').replace(/[^\d]/g, '')
    if (!w) return
    const url = `https://wa.me/55${w}`
    window.open(url, '_blank', 'noopener,noreferrer')
  }, [])

  if (compact) {
    return (
      <div>
        <DirectoryRows items={directoryItems.slice(0, DIRECTORY_PREVIEW_SIZE)} mode={mode} onAbrir={onAbrirPerfil} />
        <div className="border-t border-slate-200">
          <button
            type="button"
            aria-haspopup="dialog"
            aria-controls={dialogId}
            onClick={() => {
              const dialog = dialogRef.current
              if (!dialog || dialog.open) return
              dialog.showModal()
              setVisibleLimit(DIRECTORY_PAGE_SIZE)
              setDirectoryOpen(true)
            }}
            className="mx-auto flex min-h-12 items-center justify-center gap-2 px-2.5 text-center text-sm font-bold text-blue-700 hover:text-blue-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 sm:text-base"
          >
            Ver todos os profissionais
            <DirectoryChevron />
          </button>
        </div>
        <dialog
          id={dialogId}
          ref={dialogRef}
          aria-labelledby={`${dialogId}-title`}
          onClose={() => {
            if (!dialogRef.current?.open) setDirectoryOpen(false)
          }}
          className="fixed inset-0 m-auto max-h-[85dvh] w-11/12 max-w-xl overflow-y-auto overscroll-contain rounded-2xl bg-white text-slate-950 backdrop:bg-slate-900/35"
        >
          <div className="sticky top-0 z-10 flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-slate-200 bg-white px-4 py-3 sm:px-5">
            <h2 id={`${dialogId}-title`} className="mr-auto text-base font-extrabold sm:text-lg">Profissionais e Corres</h2>
            {onModeChange ? <DirectoryModeSwitch mode={mode} onChange={onModeChange} /> : null}
            <button
              type="button"
              aria-label="Fechar a lista"
              onClick={() => dialogRef.current?.close()}
              className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-slate-100 text-xl text-slate-700 hover:bg-slate-200 focus-visible:outline-2 focus-visible:outline-blue-700"
            >
              <span aria-hidden="true">×</span>
            </button>
          </div>
          {directoryOpen ? (
            <div className="px-4 pb-3 sm:px-5">
              {viewerUid ? <div className="border-b border-slate-100 py-1">
                {location?.point ? <p className="flex flex-wrap items-center justify-between gap-x-2 text-xs font-semibold text-slate-600">
                  Visitas na sua região aparecem primeiro.
                  <button type="button" className="min-h-11 text-blue-800" onClick={() => setLocationCheck(null)}>Limpar localização</button>
                </p> : <button type="button" onClick={checkLocation} disabled={location?.loading}
                  className="min-h-11 text-sm font-bold text-blue-800 disabled:opacity-50">{location?.loading ? 'Consultando localização…' : 'Ver quem atende na minha região'}</button>}
                {location?.error ? <p role="alert" className="pb-2 text-xs text-rose-800">A localização não pôde ser consultada. Você ainda pode conferir a área no perfil.</p> : null}
              </div> : null}
              <DirectoryRows
                items={directoryItems}
                mode={mode}
                onAbrir={(item) => {
                  dialogRef.current?.close()
                  onAbrirPerfil?.(item)
                }}
              />
              {visibleLimit < filtrados.length ? (
                <button
                  type="button"
                  onClick={() => setVisibleLimit((value) => value + DIRECTORY_PAGE_SIZE)}
                  className="mx-auto block min-h-11 px-3 text-sm font-bold text-blue-700 hover:text-blue-900 focus-visible:outline-2 focus-visible:outline-blue-700"
                >
                  Carregar mais
                </button>
              ) : null}
            </div>
          ) : null}
        </dialog>
      </div>
    )
  }

  const glass =
    'bg-white/[0.08] border border-white/10 shadow-[0_22px_80px_rgba(0,0,0,0.22)] ring-1 ring-white/5 backdrop-blur-xl'

  return (
    <div className={`overflow-hidden ${showHeader ? 'rounded-[22px] md:rounded-[28px]' : 'rounded-[18px] md:rounded-[24px]'} ${glass}`}>
      {showHeader ? (
      <div className="border-b border-white/10 bg-white/[0.03] px-3 py-3 md:px-4 md:py-4 sm:px-5">
        <div className="text-[11px] font-black uppercase tracking-[0.16em] text-slate-400">Busca inteligente</div>
        <div className="mt-1 text-sm font-black text-white md:text-base">
          {mode === 'corre' ? '🧍 Corres / Bicos disponíveis' : mode === 'ambos' ? '🧭 Corres + Profissionais' : '🧑‍🔧 Profissionais'}
        </div>

        <div className="mt-2.5 space-y-2 md:mt-3 md:space-y-2.5">
          <div className="relative">
            <span className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-slate-500">🔍</span>
            <input
              value={buscaLocal}
              onChange={(e) => setBuscaLocal(e.target.value)}
              placeholder={mode === 'corre' ? 'Buscar corre, cidade ou serviço rápido...' : 'Buscar profissional, cidade ou serviço...'}
              className="w-full rounded-xl border border-white/10 bg-white px-10 py-2.5 text-sm font-semibold text-slate-800 shadow-[0_10px_26px_rgba(0,0,0,0.1)] outline-none transition placeholder:text-slate-500 focus:border-blue-300 focus:ring-4 focus:ring-blue-500/15 md:rounded-2xl md:px-11 md:py-3 md:shadow-[0_12px_32px_rgba(0,0,0,0.12)]"
            />
            {buscaLocal ? (
              <button
                type="button"
                onClick={() => setBuscaLocal('')}
                className="absolute right-3 top-1/2 -translate-y-1/2 rounded-full px-2 py-1 text-xs font-black text-slate-500 hover:bg-slate-100"
                aria-label="Limpar busca"
              >
                ✕
              </button>
            ) : null}
          </div>

          <div className="flex gap-2 overflow-x-auto pb-1 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {categoriasFiltro.map((cat) => {
              const ativo = categoriaLocal === cat.id
              return (
                <button
                  key={cat.id || 'todos'}
                  type="button"
                  onClick={() => setCategoriaLocal(cat.id)}
                  className={[
                    'shrink-0 rounded-full border px-3 py-1.5 text-[11px] font-black transition-all duration-200 active:scale-[0.96] md:px-3.5 md:py-2 md:text-xs',
                    ativo
                      ? 'border-white text-white shadow-lg shadow-black/15'
                      : 'border-white/12 bg-white/8 text-slate-200 hover:bg-white/12 hover:text-white',
                  ].join(' ')}
                  style={ativo ? { backgroundColor: cat.accent || '#ffffff' } : undefined}
                >
                  <span className="mr-1">{cat.emoji}</span>
                  {cat.label}
                </button>
              )
            })}
          </div>
        </div>

        <div className="text-xs text-slate-300 mt-3">
          {categoriaLabel ? <>Filtro: <b className="text-white">{categoriaLabel}</b></> : mode === 'corre' ? 'Capina, entulho, mudança, ajudante e bicos rápidos.' : 'Escolha uma categoria para refinar.'}
          {' '}· {filtrados.length} encontrados
        </div>
      </div>
      ) : null}

      <div className={`${showHeader ? 'bg-white/[0.03]' : 'bg-transparent'} p-2 sm:p-4 md:p-3`}>
        {loading ? (
          <div className="text-sm text-slate-300">Carregando profissionais…</div>
        ) : filtrados.length === 0 ? (
          <div className="rounded-xl bg-white/[0.06] border border-white/10 p-3 text-slate-300 md:rounded-2xl md:p-4">
            <div className="font-semibold text-white">Nada encontrado</div>
            <div className="text-xs text-slate-400 mt-1">
              Tente trocar a categoria ou procurar por cidade/nome.
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 items-stretch gap-2.5 md:grid-cols-2 md:gap-4 xl:grid-cols-3 2xl:grid-cols-4">
            {filtrados.map((u) => (
              <CardProfissional key={u.uid} item={u} onAbrir={onAbrirPerfil} onWhatsapp={openWhatsapp} onAgendar={onAgendar} />
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
