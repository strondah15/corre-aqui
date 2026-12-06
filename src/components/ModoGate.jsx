'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Image from 'next/image'
import dynamic from 'next/dynamic'
import { motion } from 'framer-motion'
import { ClientHomeSkeleton, ProfileDrawerSkeleton } from '@/components/LoadingSkeletons'
import { auth, database } from '@/lib/firebase'
import { onAuthStateChanged } from 'firebase/auth'
import { get, ref, runTransaction, serverTimestamp, update } from '@/lib/firebaseDebug'
import { promptClientTutorialIntro, promptWorkerTutorialIntro } from '@/components/tutorial/TutorialProvider'
import { TUTORIAL_KEYS } from '@/lib/tutorial/tutorialConfig'
import { CATEGORIES, getCategoryById } from '@/constants/categories'
import {
  POPULAR_PROFESSION_CATEGORY_IDS,
  findProfessionById,
  sanitizeCustomProfession,
  searchProfessions,
  suggestProfessionCategory,
} from '@/constants/professions'
import {
  PUBLIC_WORK_PROFILE_TYPES,
  buildQuickPublicWorkProfilePayload,
  canAppearInPublicDirectory,
  normalizeProfileStatus,
  projectPublicProfileForWrite,
  safePublicText,
} from '@/lib/publicWorkProfile'
import { resolveLegacyAccountState } from '@/lib/legacyAccountState'
import { LIST_RETURN_FLAG, savedListReturnMode } from '@/lib/chatNavigation'
import { normalizeAppMode, readAppModePreference, rememberAppModePreference } from '@/lib/appMode'
import { activateProfessionalTrial } from '@/lib/subscriptionClient'
import { WORK_MODALITIES } from '@/lib/workModalities'
import WorkModalityBadge, { WORK_MODALITY_TONES } from './WorkModalityBadge'

const Mapadinamico = dynamic(() => import('@/components/Mapadinamico'), { loading: ClientHomeSkeleton })
const PerfilDrawer = dynamic(() => import('@/components/PerfilDrawer'), { loading: ProfileDrawerSkeleton })

const modes = {
  cliente: {
    title: 'Quero contratar',
    description: 'Encontre algu\u00e9m perto para resolver o que voc\u00ea precisa.',
    accent: 'violet',
    tags: ['Pedido r\u00e1pido', 'Chat integrado'],
  },
  corre: {
    title: 'Quero trabalhar',
    description: 'Resolva tarefas do dia a dia ou ofereça serviços especializados.',
    accent: 'orange',
  },
}

function deveMostrarIntroCliente() {
  try {
    return (
      localStorage.getItem(TUTORIAL_KEYS.cliente) !== 'true' &&
      localStorage.getItem(TUTORIAL_KEYS.clientePulado) !== 'true'
    )
  } catch {
    return false
  }
}

function deveMostrarIntroTrabalhar() {
  try {
    return (
      localStorage.getItem(TUTORIAL_KEYS.trabalhar) !== 'true' &&
      localStorage.getItem(TUTORIAL_KEYS.trabalharPulado) !== 'true'
    )
  } catch {
    return false
  }
}

function PinArtwork({ isClient }) {
  return (
    <div className="relative grid h-full min-h-[130px] place-items-center sm:min-h-[158px]">
      <div className="corre-map-backdrop absolute inset-0 bg-cover bg-center opacity-30" />
      <div className="relative z-10 h-[94px] w-[78px] drop-shadow-[0_12px_18px_rgba(15,23,42,0.22)] sm:h-[106px] sm:w-[84px]">
        <span
          className={[
            'absolute left-1/2 top-[3%] h-[66px] w-[62px] -translate-x-1/2 rounded-[52%] shadow-[0_12px_20px_rgba(15,23,42,0.22)] sm:h-[72px] sm:w-[64px]',
            isClient ? 'bg-gradient-to-br from-violet-500 via-violet-600 to-indigo-700' : 'bg-gradient-to-br from-amber-400 via-orange-500 to-orange-600',
          ].join(' ')}
        />
        <span className={[
          'absolute left-1/2 top-[34%] z-[1] -translate-x-1/2 border-l-[22px] border-r-[22px] border-t-[39px] border-l-transparent border-r-transparent sm:top-[35%] sm:border-l-[22px] sm:border-r-[22px] sm:border-t-[40px]',
          isClient ? 'border-t-violet-600' : 'border-t-orange-500',
        ].join(' ')} />
        <div className="absolute left-1/2 top-[21%] z-10 grid h-10 w-10 -translate-x-1/2 place-items-center sm:top-[19%] sm:h-14 sm:w-14">
          {isClient ? (
            <span className="relative grid h-8 w-11 place-items-center rounded-full border border-violet-100 bg-white text-[10px] font-black tracking-[0.12em] text-violet-600 shadow-sm sm:h-7 sm:w-10 sm:text-[10px]">
              <span className="relative z-10 -ml-0.5">•••</span>
              <span className="absolute -bottom-1 left-3.5 h-2.5 w-2.5 rotate-45 bg-white sm:left-4 sm:h-3 sm:w-3" />
            </span>
          ) : (
            <span className="relative block h-9 w-11 rounded-[4px] border-2 border-white bg-white shadow-sm sm:h-8 sm:w-11">
              <span className="absolute -top-2 left-2.5 h-3 w-4 rounded-t border-2 border-b-0 border-white bg-orange-400 sm:left-3 sm:h-3 sm:w-5" />
              <span className="absolute left-0 right-0 top-2.5 h-0.5 bg-orange-300 sm:top-3" />
            </span>
          )}
        </div>
      </div>
    </div>
  )
}

function ModeCard({ id, mode, selected, onSelect, tutorialTarget }) {
  const isClient = mode.accent === 'violet'

  return (
    <motion.button
      type="button"
      onClick={() => onSelect(id)}
      data-tutorial={tutorialTarget || undefined}
      whileHover={{ y: -4 }}
      whileTap={{ scale: 0.98 }}
      className={[
        'group relative flex min-h-[248px] min-w-0 flex-col overflow-hidden rounded-[22px] border bg-white p-1.5 text-left shadow-[0_18px_45px_rgba(80,83,160,0.12)] backdrop-blur-xl transition dark:border-white/10 dark:bg-slate-900 dark:shadow-[0_18px_45px_rgba(2,6,23,0.38)] min-[390px]:min-h-[258px] sm:grid sm:min-h-[184px] sm:grid-cols-[150px_minmax(0,1fr)] sm:rounded-[28px] sm:p-3',
        selected
          ? isClient
            ? 'border-violet-400 ring-4 ring-violet-100 dark:border-violet-400 dark:ring-violet-500/20'
            : 'border-orange-400 ring-4 ring-orange-100 dark:border-orange-400 dark:ring-orange-500/20'
          : 'border-white/85 hover:border-blue-200 dark:border-white/10 dark:hover:border-blue-400/50',
      ].join(' ')}
      aria-pressed={selected}
      aria-label={mode.title}
    >
      <div className={[
        'absolute -right-10 -top-10 h-32 w-32 rounded-full opacity-15 blur-[8px]',
        isClient ? 'bg-violet-500' : 'bg-orange-500',
      ].join(' ')} />
      <div className={[
        'absolute -bottom-12 -left-10 h-36 w-36 rotate-12 rounded-[42%] opacity-15 blur-[8px]',
        isClient ? 'bg-blue-400' : 'bg-yellow-400',
      ].join(' ')} />
      <div className={[
        'absolute bottom-20 right-10 h-3 w-3 rounded-full opacity-30',
        isClient ? 'bg-violet-300' : 'bg-orange-300',
      ].join(' ')} />

      <div className={[
        'relative h-[108px] min-h-[108px] overflow-hidden rounded-[17px] bg-[linear-gradient(145deg,rgba(255,255,255,.96),rgba(241,235,255,.92))] dark:bg-[linear-gradient(145deg,rgba(30,41,59,.98),rgba(48,35,75,.96))] min-[390px]:h-[118px] min-[390px]:min-h-[118px] sm:row-span-1 sm:h-full sm:min-h-[158px] sm:rounded-[21px]',
        isClient ? '' : 'bg-[linear-gradient(145deg,rgba(255,255,255,.96),rgba(255,241,225,.94))] dark:bg-[linear-gradient(145deg,rgba(30,41,59,.98),rgba(75,45,24,.94))]',
      ].join(' ')}>
        <PinArtwork isClient={isClient} />
        <span className={[
          'absolute bottom-1 right-1 z-20 grid h-7 w-7 place-items-center rounded-full text-sm font-light text-white shadow-lg transition group-hover:translate-x-1 sm:bottom-3 sm:right-3 sm:h-10 sm:w-10 sm:text-xl',
          isClient ? 'bg-violet-600 shadow-violet-300' : 'bg-orange-500 shadow-orange-300',
        ].join(' ')} aria-hidden="true">&rarr;</span>
      </div>

      <div className="relative flex min-w-0 flex-1 flex-col justify-start px-1.5 py-2 sm:min-h-[158px] sm:justify-center sm:px-4 sm:py-2">
        <span className={[
          'mb-1 w-fit rounded-full px-1.5 py-0.5 text-[10px] font-black uppercase tracking-[0.08em] sm:mb-1.5 sm:px-2 sm:text-[9px] sm:tracking-[0.12em]',
          isClient ? 'bg-violet-50 text-violet-700' : 'bg-orange-50 text-orange-700',
        ].join(' ')}>{isClient ? 'Cliente' : 'Área de trabalho'}</span>
        <h2 className="min-h-[40px] text-[19px] font-black leading-[1.08] tracking-tight text-[#102451] dark:text-white sm:min-h-0 sm:text-xl">{mode.title}</h2>
        <p className="mt-1 line-clamp-3 max-w-none overflow-hidden text-[11px] font-semibold leading-[1.3] text-slate-600 dark:text-slate-300 min-[390px]:text-[12px] sm:max-w-[240px] sm:text-xs sm:leading-relaxed">{mode.description}</p>
        <div className="mt-auto flex min-h-[18px] flex-wrap gap-1 pt-2 sm:mt-3 sm:pt-0">
          {isClient ? mode.tags.map((tag) => (
            <span key={tag} className={[
              'rounded-full px-1.5 py-0.5 text-[10px] font-black leading-tight sm:px-2 sm:py-1 sm:text-[9px]',
              isClient ? 'bg-violet-50 text-violet-700' : 'bg-orange-50 text-orange-700',
            ].join(' ')}>{tag}</span>
          )) : Object.keys(WORK_MODALITIES).map((workMode) => <WorkModalityBadge key={workMode} mode={workMode} />)}
        </div>
      </div>
    </motion.button>
  )
}

const WORK_PROFILE_BLOCKED_STATUSES = new Set(['blocked', 'bloqueado', 'suspended', 'suspenso', 'deleted', 'deletado', 'removed', 'removido'])

async function loadWorkModeProfile(uid) {
  const [account, profile] = await Promise.all([
    get(ref(database, `users/${uid}`)),
    get(ref(database, `publicProfiles/${uid}`)),
  ])
  return { accountData: account.val() || {}, publicProfile: profile.val() || null }
}

function setModePickerLocation(open) {
  const url = new URL(window.location.href)
  if ((url.searchParams.get('modo') === 'escolher') === open) return
  if (open) url.searchParams.set('modo', 'escolher')
  else url.searchParams.delete('modo')
  window.history.replaceState(window.history.state, '', url)
}

function pickProfessionFromSources(publicProfile = {}, accountData = {}) {
  const profile = accountData?.profile || {}
  const publicProfession = publicProfile?.profissional || {}
  const profileProfession = profile?.profissional || {}
  const publicCorre = publicProfile?.corre || {}
  const profileCorre = profile?.corre || {}
  const professionId = safePublicText(
    publicProfile?.professionId ||
      publicProfile?.profissaoId ||
      publicProfession?.professionId ||
      profile?.professionId ||
      profile?.profissaoId ||
      profileProfession?.professionId ||
      publicCorre?.professionId ||
      profileCorre?.professionId
  )
  const profession = findProfessionById(professionId)
  const professionName = sanitizeCustomProfession(
    publicProfile?.professionName ||
      publicProfile?.profissaoNome ||
      publicProfile?.customProfession ||
      publicProfession?.professionName ||
      publicProfile?.profTitulo ||
      publicCorre?.professionName ||
      publicProfile?.correTitulo ||
      profile?.professionName ||
      profile?.profissaoNome ||
      profile?.customProfession ||
      profileProfession?.professionName ||
      profile?.profTitulo ||
      profileCorre?.professionName ||
      profile?.correTitulo ||
      profession?.name ||
      ''
  )

  return {
    professionId: profession?.id || '',
    professionName,
    professionSource: publicProfile?.professionSource || profile?.professionSource || (profession ? 'catalog' : professionName ? 'custom' : ''),
    customProfession: publicProfile?.customProfession || profile?.customProfession || '',
  }
}

function getInitialWorkForm(accountData = {}, authUser = null, publicProfile = {}) {
  const profile = accountData?.profile || {}
  const accountState = resolveLegacyAccountState({
    uid: authUser?.uid,
    sources: [accountData, publicProfile],
  })
  const profession = pickProfessionFromSources(publicProfile, accountData)
  const categoria =
    findProfessionById(profession.professionId)?.categoryId ||
    publicProfile?.primaryCategoryId ||
    publicProfile?.categoriaId ||
    publicProfile?.correCategorias?.[0] ||
    publicProfile?.profCategorias?.[0] ||
    profile?.correCategorias?.[0] ||
    profile?.profCategorias?.[0] ||
    ''

  return {
    nome: safePublicText(publicProfile?.nome || accountData?.nome || profile?.nome || authUser?.displayName),
    profileType: accountState.isProfissional
      ? PUBLIC_WORK_PROFILE_TYPES.PROFESSIONAL
      : PUBLIC_WORK_PROFILE_TYPES.CORRE,
    categoriaId: safePublicText(categoria),
    professionId: profession.professionId,
    professionName: profession.professionName,
    professionSource: profession.professionSource,
    customProfession: profession.customProfession,
    cidade: safePublicText(publicProfile?.cidade || accountData?.cidade || profile?.cidade),
    bairro: safePublicText(publicProfile?.bairro || accountData?.bairro || profile?.bairro),
    fotoURL: safePublicText(publicProfile?.fotoURL || accountData?.fotoURL || profile?.fotoURL || authUser?.photoURL),
    consentimento: publicProfile?.profileVisible === true,
  }
}

function ProfessionPicker({ form, onChange }) {
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const [customOpen, setCustomOpen] = useState(false)
  const [customText, setCustomText] = useState('')
  const [customCategoryId, setCustomCategoryId] = useState('')
  const [customError, setCustomError] = useState('')
  const selectedCategory = getCategoryById(form.categoriaId)
  const selectedProfession = findProfessionById(form.professionId)
  const selectedName = sanitizeCustomProfession(form.professionName || selectedProfession?.name)

  const popularCategories = useMemo(() => {
    return POPULAR_PROFESSION_CATEGORY_IDS.map((id) => getCategoryById(id)).filter(Boolean)
  }, [])

  const suggestions = useMemo(() => searchProfessions(query, { limit: 8 }), [query])
  const cleanCustomText = sanitizeCustomProfession(customText)
  const customSuggestion = useMemo(() => suggestProfessionCategory(cleanCustomText), [cleanCustomText])
  const suggestedCategoryId = customSuggestion?.categoryId || ''
  const effectiveCustomCategoryId = customCategoryId || suggestedCategoryId || form.categoriaId || ''
  const effectiveCustomCategory = getCategoryById(effectiveCustomCategoryId)
  const needsManualCategory = cleanCustomText.length >= 2 && (!customSuggestion || customSuggestion.confidence < 0.6)

  const selectProfession = (profession) => {
    setQuery('')
    setActiveIndex(0)
    setCustomOpen(false)
    setCustomText('')
    setCustomCategoryId('')
    setCustomError('')
    onChange({
      categoriaId: profession.categoryId,
      professionId: profession.id,
      professionName: profession.name,
      professionSource: 'catalog',
      customProfession: '',
    })
  }

  const selectCategory = (categoryId) => {
    setCustomCategoryId(categoryId)
    onChange({
      categoriaId: categoryId,
      professionId: '',
      professionName: '',
      professionSource: '',
      customProfession: '',
    })
  }

  const confirmCustom = () => {
    const name = sanitizeCustomProfession(customText)
    const categoryId = effectiveCustomCategoryId
    if (name.length < 2) {
      setCustomError('Digite uma profissao ou servico.')
      return
    }
    if (!getCategoryById(categoryId)) {
      setCustomError('Escolha uma categoria principal.')
      return
    }

    setCustomError('')
    setQuery('')
    onChange({
      categoriaId: categoryId,
      professionId: '',
      professionName: name,
      professionSource: 'custom',
      customProfession: name,
    })
  }

  const clearSelection = () => {
    setQuery('')
    setCustomText('')
    setCustomCategoryId('')
    setCustomError('')
    onChange({
      categoriaId: '',
      professionId: '',
      professionName: '',
      professionSource: '',
      customProfession: '',
    })
  }

  const handleKeyDown = (event) => {
    if (!suggestions.length) return
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setActiveIndex((index) => Math.min(index + 1, suggestions.length - 1))
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setActiveIndex((index) => Math.max(index - 1, 0))
    } else if (event.key === 'Enter') {
      event.preventDefault()
      selectProfession(suggestions[activeIndex] || suggestions[0])
    } else if (event.key === 'Escape') {
      setQuery('')
    }
  }

  const getNameParts = (name) => {
    const text = String(name || '')
    const normalizedText = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    const normalizedQuery = String(query || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim()
    const matchIndex = normalizedQuery.length >= 2 ? normalizedText.indexOf(normalizedQuery) : -1
    if (matchIndex < 0) return [{ text, match: false }]
    return [
      { text: text.slice(0, matchIndex), match: false },
      { text: text.slice(matchIndex, matchIndex + normalizedQuery.length), match: true },
      { text: text.slice(matchIndex + normalizedQuery.length), match: false },
    ].filter((part) => part.text)
  }

  return (
    <section className="min-w-0 rounded-[24px] border border-blue-100 bg-blue-50/45 p-3 sm:col-span-2 sm:p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <span className="text-[11px] font-black uppercase tracking-[0.14em] text-blue-700">O que você faz?</span>
          <p className="mt-1 text-xs font-semibold text-slate-500">
            {form.profileType === PUBLIC_WORK_PROFILE_TYPES.CORRE
              ? 'Ex.: fazer compras, entregar encomendas ou ajudar com uma mudança.'
              : 'Ex.: encanamento, design ou informática.'}
          </p>
        </div>
        {selectedCategory ? (
          <button
            type="button"
            onClick={clearSelection}
            className="h-8 rounded-full border border-blue-100 bg-white px-3 text-[11px] font-black text-slate-500"
          >
            Limpar
          </button>
        ) : null}
      </div>

      <div className="mt-3 flex gap-2 overflow-x-auto pb-1 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {popularCategories.map((category) => {
          const active = form.categoriaId === category.id && !selectedName
          return (
            <button
              key={category.id}
              type="button"
              onClick={() => selectCategory(category.id)}
              className={[
                'shrink-0 rounded-full border px-3 py-2 text-[11px] font-black transition active:scale-[0.98]',
                active ? 'border-blue-500 bg-blue-600 text-white shadow-[0_10px_20px_rgba(37,99,235,0.2)]' : 'border-blue-100 bg-white text-slate-700',
              ].join(' ')}
            >
              <span className="mr-1">{category.emoji}</span>
              {category.label}
            </button>
          )
        })}
      </div>

      <div className="relative mt-3">
        <label htmlFor="quick-work-profession-search" className="mb-1 block text-[11px] font-black uppercase tracking-[0.12em] text-slate-600">
          Busque sua atividade ou especialidade
        </label>
        <div className="relative">
          <span className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-blue-600">⌕</span>
          <input
            id="quick-work-profession-search"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value)
              setActiveIndex(0)
            }}
            onKeyDown={handleKeyDown}
            className="h-12 w-full rounded-2xl border border-blue-100 bg-white px-11 pr-12 text-sm font-bold outline-none focus:border-blue-300 focus:ring-4 focus:ring-blue-400/15"
            placeholder="Ex.: eletricista, designer 3D, manicure..."
            autoComplete="off"
          />
          {query ? (
            <button
              type="button"
              onClick={() => setQuery('')}
              className="absolute right-3 top-1/2 -translate-y-1/2 rounded-full px-2 py-1 text-xs font-black text-slate-500 hover:bg-slate-100"
              aria-label="Limpar busca"
            >
              ×
            </button>
          ) : null}
        </div>

        {query.trim().length >= 2 ? (
          <div className="absolute left-0 right-0 top-[calc(100%+8px)] z-30 overflow-hidden rounded-2xl border border-blue-100 bg-white shadow-[0_20px_50px_rgba(15,23,42,0.18)]">
            {suggestions.length ? (
              suggestions.map((profession, index) => {
                const category = getCategoryById(profession.categoryId)
                return (
                  <button
                    key={profession.id}
                    type="button"
                    onMouseEnter={() => setActiveIndex(index)}
                    onClick={() => selectProfession(profession)}
                    className={[
                      'flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition',
                      activeIndex === index ? 'bg-blue-50' : 'hover:bg-slate-50',
                    ].join(' ')}
                  >
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-black text-slate-950">
                        {getNameParts(profession.name).map((part, partIndex) => part.match ? (
                          <mark key={`${profession.id}_match_${partIndex}`} className="rounded bg-yellow-100 px-0.5 text-slate-950">
                            {part.text}
                          </mark>
                        ) : (
                          <span key={`${profession.id}_text_${partIndex}`}>{part.text}</span>
                        ))}
                      </span>
                      <span className="block truncate text-xs font-semibold text-slate-500">
                        {category?.emoji ? `${category.emoji} ` : ''}{category?.label || profession.categoryId}
                      </span>
                    </span>
                    <span className="shrink-0 rounded-full bg-blue-600 px-3 py-1 text-[10px] font-black text-white">Escolher</span>
                  </button>
                )
              })
            ) : (
              <div className="px-4 py-3 text-sm font-bold text-slate-500">
                Nenhuma sugestao encontrada.
              </div>
            )}
          </div>
        ) : null}
      </div>

      <div className="mt-3">
        <button
          type="button"
          onClick={() => setCustomOpen((open) => !open)}
          className="text-xs font-black text-blue-700 underline decoration-blue-200 underline-offset-4"
        >
          Nao encontrei minha profissao
        </button>

        {customOpen ? (
          <div className="mt-3 rounded-[20px] border border-blue-100 bg-white p-3">
            <label className="block">
              <span className="text-[11px] font-black uppercase tracking-[0.12em] text-slate-500">Digite o que voce faz</span>
              <input
                value={customText}
                onChange={(event) => {
                  setCustomText(event.target.value)
                  setCustomError('')
                }}
                maxLength={60}
                className="mt-1 h-11 w-full rounded-2xl border border-blue-100 bg-white px-4 text-sm font-bold outline-none focus:border-blue-300 focus:ring-4 focus:ring-blue-400/15"
                placeholder="Ex.: modelagem 3D para produtos"
              />
            </label>

            {cleanCustomText ? (
              <div className="mt-2 rounded-2xl bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-600">
                Nome publico: <b className="text-slate-950">{cleanCustomText}</b>
              </div>
            ) : null}

            {effectiveCustomCategory ? (
              <div className="mt-2 text-xs font-bold text-emerald-700">
                Categoria sugerida: {effectiveCustomCategory.emoji} {effectiveCustomCategory.label}
              </div>
            ) : null}

            {needsManualCategory || !effectiveCustomCategory ? (
              <label className="mt-3 block">
                <span className="text-[11px] font-black uppercase tracking-[0.12em] text-slate-500">Categoria principal</span>
                <select
                  value={customCategoryId || form.categoriaId || ''}
                  onChange={(event) => setCustomCategoryId(event.target.value)}
                  className="mt-1 h-11 w-full rounded-2xl border border-blue-100 bg-white px-4 text-sm font-bold outline-none focus:border-blue-300 focus:ring-4 focus:ring-blue-400/15"
                >
                  <option value="">Selecione</option>
                  {CATEGORIES.map((category) => (
                    <option key={category.id} value={category.id}>{category.label}</option>
                  ))}
                </select>
              </label>
            ) : null}

            {customError ? <div className="mt-2 text-xs font-black text-rose-600">{customError}</div> : null}

            <button
              type="button"
              onClick={confirmCustom}
              className="mt-3 h-11 w-full rounded-2xl bg-blue-600 px-4 text-sm font-black text-white shadow-[0_12px_26px_rgba(37,99,235,0.22)] active:scale-[0.98]"
            >
              Usar esta profissao
            </button>
          </div>
        ) : null}
      </div>

      {selectedCategory ? (
        <div className="mt-3 rounded-[18px] border border-emerald-100 bg-emerald-50 px-3 py-2 text-xs font-bold text-emerald-800">
          {selectedName ? (
            <>Atividade escolhida: <b>{selectedName}</b> · {selectedCategory.emoji} {selectedCategory.label}</>
          ) : (
            <>Categoria principal: {selectedCategory.emoji} {selectedCategory.label}</>
          )}
          {form.profileType === PUBLIC_WORK_PROFILE_TYPES.CORRE && selectedCategory.workMode === 'profissional' ? (
            <p className="mt-1 font-semibold">Escolha Profissional para receber pedidos desta categoria.</p>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}

function QuickWorkProfileSetup({ uid, authUser, accountData, publicProfile, onBack, onSaved }) {
  const [form, setForm] = useState(() => getInitialWorkForm(accountData, authUser, publicProfile))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    setForm(getInitialWorkForm(accountData, authUser, publicProfile))
    setError('')
  }, [accountData, authUser, publicProfile])

  const status = normalizeProfileStatus(publicProfile || {})
  const blocked = WORK_PROFILE_BLOCKED_STATUSES.has(status)
  const nameOk = safePublicText(form.nome).length >= 2
  const cityOk = safePublicText(form.cidade).length >= 2
  const neighborhoodOk = safePublicText(form.bairro).length >= 2
  const categoryOk = CATEGORIES.some((category) => category.id === form.categoriaId)
  const canSave = !blocked && nameOk && cityOk && neighborhoodOk && categoryOk && form.consentimento === true && !saving

  const updateField = (field, value) => {
    setError('')
    setForm((prev) => ({ ...prev, [field]: value }))
  }

  const updateFields = (patch) => {
    setError('')
    setForm((prev) => ({ ...prev, ...(patch || {}) }))
  }

  const save = async (event) => {
    event.preventDefault()
    if (!uid || !authUser?.uid) {
      setError('Entre com sua conta para criar o perfil publico.')
      return
    }

    if (!canSave) {
      setError('Preencha nome, categoria/profissao, cidade, bairro e aceite aparecer para clientes.')
      return
    }

    try {
      setSaving(true)
      const now = Date.now()
      const payload = buildQuickPublicWorkProfilePayload({
        uid,
        account: { ...(accountData || {}), displayName: authUser?.displayName, photoURL: authUser?.photoURL },
        form,
        now,
      })

      await runTransaction(ref(database, `publicProfiles/${uid}`), (current) => {
        const currentStatus = normalizeProfileStatus(current || {})
        if (WORK_PROFILE_BLOCKED_STATUSES.has(currentStatus)) return current
        return projectPublicProfileForWrite({
          current,
          payload: {
            ...payload,
            uid,
            id: uid,
            createdAt: current?.createdAt || payload.createdAt || now,
            updatedAt: now,
            atualizadoEm: now,
          },
        })
      })

      await update(ref(database, `users/${uid}`), {
        workProfileStatus: 'quick_complete',
        isCorre: payload.isCorre === true,
        isProfissional: payload.isProfissional === true,
        primaryCategoryId: payload.primaryCategoryId,
        categoriaId: payload.categoriaId,
        categoriaNome: payload.categoriaNome,
        professionId: payload.professionId || null,
        professionName: payload.professionName || null,
        professionSource: payload.professionSource || null,
        customProfession: payload.customProfession || null,
        correTitulo: payload.correTitulo || null,
        profTitulo: payload.profTitulo || null,
        correCategorias: payload.correCategorias || [],
        profCategorias: payload.profCategorias || [],
        cidade: payload.cidade,
        bairro: payload.bairro,
        atualizadoEm: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })

      const profilePatch = {
        isCorre: payload.isCorre === true,
        isProfissional: payload.isProfissional === true,
        correCategorias: payload.correCategorias || [],
        profCategorias: payload.profCategorias || [],
        primaryCategoryId: payload.primaryCategoryId,
        categoriaId: payload.categoriaId,
        categoriaNome: payload.categoriaNome,
        professionId: payload.professionId || null,
        professionName: payload.professionName || null,
        professionSource: payload.professionSource || null,
        customProfession: payload.customProfession || null,
        profissaoId: payload.profissaoId || null,
        profissaoNome: payload.profissaoNome || null,
        profTitulo: payload.profTitulo || null,
        correTitulo: payload.correTitulo || null,
        cidade: payload.cidade,
        bairro: payload.bairro,
        atualizadoEm: serverTimestamp(),
        updatedAt: serverTimestamp(),
      }
      if (payload.isCorre) profilePatch.correRegiao = payload.regiao
      if (payload.isProfissional) profilePatch.profRegiao = payload.regiao

      await update(ref(database, `users/${uid}/profile`), profilePatch)

      onSaved?.(payload)
    } catch (err) {
      console.error('[PUBLIC_PROFILE] erro ao criar perfil publico', err)
      setError(err?.message || 'Nao foi possivel criar seu perfil publico agora.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <main className="relative min-h-[100dvh] overflow-y-auto bg-[#eef7ff] px-3 py-4 text-[#102451] sm:px-6 sm:py-8">
      <div className="corre-map-backdrop pointer-events-none absolute inset-0 bg-cover bg-center opacity-[0.18]" />
      <form
        onSubmit={save}
        className="relative mx-auto w-full max-w-3xl overflow-hidden rounded-[28px] border border-white/85 bg-white/92 p-4 shadow-[0_22px_70px_rgba(15,23,42,0.14)] backdrop-blur-2xl sm:p-7"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="text-[11px] font-black uppercase tracking-[0.18em] text-blue-700">Perfil público de trabalho</div>
            <h1 className="mt-2 text-2xl font-black leading-tight sm:text-4xl">Monte seu perfil de trabalho</h1>
            <p className="mt-2 max-w-xl text-sm font-semibold leading-relaxed text-slate-600">
              Crie sua ficha para mostrar sua atividade e a região onde atende.
            </p>
          </div>
          <button
            type="button"
            onClick={onBack}
            className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl border border-blue-100 bg-white text-xl font-black text-blue-950 shadow-sm"
            aria-label="Voltar"
          >
            &larr;
          </button>
        </div>

        {blocked ? (
          <div className="mt-5 rounded-2xl border border-rose-100 bg-rose-50 px-4 py-3 text-sm font-bold text-rose-700">
            Seu perfil publico esta bloqueado ou suspenso. Ajuste isso pelo suporte antes de aparecer para clientes.
          </div>
        ) : null}

        <div className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <fieldset className="min-w-0 sm:col-span-2">
            <legend className="text-sm font-bold text-blue-950">Como você quer atuar?</legend>
            <div className="mt-2 grid grid-cols-1 gap-2 min-[380px]:grid-cols-2">
              {Object.entries(WORK_MODALITIES).map(([key, modality]) => {
                const value = key === 'corre' ? PUBLIC_WORK_PROFILE_TYPES.CORRE : PUBLIC_WORK_PROFILE_TYPES.PROFESSIONAL
                return (
                  <label key={key} className={'flex h-full cursor-pointer items-start gap-2 rounded-xl border px-3 py-2.5 ' +
                    WORK_MODALITY_TONES[key] + (form.profileType === value ? ' border-current' : ' border-transparent')}>
                    <input type="radio" name="work-profile-type" value={value} checked={form.profileType === value}
                      onChange={() => updateField('profileType', value)} className={'mt-1 size-4 shrink-0 ' + (key === 'corre' ? 'accent-amber-700' : 'accent-blue-700')} />
                    <span className="min-w-0">
                      <strong className="block text-sm">{modality.label}</strong>
                      <span className="block text-xs font-semibold">{modality.tagline}</span>
                      <span className="mt-1 block text-xs text-slate-700">{modality.examples}</span>
                    </span>
                  </label>
                )
              })}
            </div>
            <p className="mt-2 text-xs text-slate-600">Você pode ativar as duas modalidades depois, no Perfil.</p>
          </fieldset>

          <label className="block">
            <span className="text-[11px] font-black uppercase tracking-[0.14em] text-slate-500">Nome no perfil</span>
            <input
              value={form.nome}
              onChange={(event) => updateField('nome', event.target.value)}
              className="mt-1 h-12 w-full rounded-2xl border border-blue-100 bg-white px-4 text-sm font-bold outline-none focus:border-blue-300 focus:ring-4 focus:ring-blue-400/15"
              placeholder="Ex: Robson Gomes"
              autoComplete="name"
            />
          </label>

          <label className="block">
            <span className="text-[11px] font-black uppercase tracking-[0.14em] text-slate-500">Cidade ou região</span>
            <input
              value={form.cidade}
              onChange={(event) => updateField('cidade', event.target.value)}
              className="mt-1 h-12 w-full rounded-2xl border border-blue-100 bg-white px-4 text-sm font-bold outline-none focus:border-blue-300 focus:ring-4 focus:ring-blue-400/15"
              placeholder="Ex.: Nova Iguaçu"
              autoComplete="address-level2"
            />
          </label>

          <ProfessionPicker form={form} onChange={updateFields} />

          <label className="block sm:col-span-2">
            <span className="text-[11px] font-black uppercase tracking-[0.14em] text-slate-500">Bairro ou área de atendimento</span>
            <input
              value={form.bairro}
              onChange={(event) => updateField('bairro', event.target.value)}
              className="mt-1 h-12 w-full rounded-2xl border border-blue-100 bg-white px-4 text-sm font-bold outline-none focus:border-blue-300 focus:ring-4 focus:ring-blue-400/15"
              placeholder="Ex: Centro, bairros proximos"
              autoComplete="address-level3"
            />
          </label>
        </div>

        <label className="mt-5 flex items-start gap-3 rounded-2xl border border-emerald-100 bg-emerald-50 p-4 text-sm font-bold text-slate-700">
          <input
            type="checkbox"
            checked={form.consentimento}
            onChange={(event) => updateField('consentimento', event.target.checked)}
            className="mt-1 h-5 w-5 rounded border-emerald-300 text-emerald-600"
          />
          <span>
            Quero criar meu perfil publico de trabalho e aparecer para clientes quando meu perfil estiver ativo.
            <span className="mt-1 block text-xs font-semibold text-slate-500">Voce pode pausar a visibilidade depois nas configuracoes do perfil.</span>
          </span>
        </label>

        {error ? (
          <div className="mt-4 rounded-2xl border border-rose-100 bg-rose-50 px-4 py-3 text-sm font-bold text-rose-700">{error}</div>
        ) : null}

        <button
          type="submit"
          disabled={!canSave}
          className="mt-5 min-h-14 w-full rounded-[20px] bg-blue-600 px-5 py-4 text-sm font-black text-white shadow-[0_18px_38px_rgba(37,99,235,0.24)] transition active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-55"
        >
          {saving ? 'Criando perfil...' : 'Criar perfil e continuar'}
        </button>
      </form>
    </main>
  )
}

function QuickWorkProfileSuccess({ onContinue, onBack }) {
  const progress = [
    ['Nome', true],
    ['Tipo', true],
    ['Categoria', true],
    ['Regiao', true],
    ['Descricao', false],
    ['Servicos', false],
    ['Portfolio', false],
    ['Agenda', false],
    ['WhatsApp', false],
  ]

  return (
    <main className="relative min-h-[100dvh] overflow-y-auto bg-[#eef7ff] px-3 py-4 text-[#102451] sm:px-6 sm:py-8">
      <div className="corre-map-backdrop pointer-events-none absolute inset-0 bg-cover bg-center opacity-[0.18]" />
      <section className="relative mx-auto flex min-h-[calc(100dvh-2rem)] w-full max-w-2xl flex-col justify-center">
        <div className="overflow-hidden rounded-[30px] border border-white/85 bg-white/94 p-5 text-center shadow-[0_24px_80px_rgba(15,23,42,0.16)] backdrop-blur-2xl sm:p-8">
          <div className="mx-auto grid h-20 w-20 place-items-center rounded-full bg-emerald-100 text-4xl text-emerald-600 shadow-[0_18px_36px_rgba(16,185,129,0.18)]">
            &#10003;
          </div>
          <div className="mt-5 text-[11px] font-black uppercase tracking-[0.2em] text-blue-700">Perfil de trabalho</div>
          <h1 className="mt-2 text-3xl font-black leading-tight sm:text-4xl">Seu perfil ja esta visivel!</h1>
          <p className="mx-auto mt-3 max-w-md text-sm font-semibold leading-relaxed text-slate-600">
            Complete sua ficha para aumentar suas chances de ser encontrado por clientes da sua regiao.
          </p>

          <div className="mt-6 grid grid-cols-2 gap-2 text-left sm:grid-cols-3">
            {progress.map(([label, done]) => (
              <div
                key={label}
                className={[
                  'flex items-center gap-2 rounded-2xl border px-3 py-3 text-xs font-black',
                  done ? 'border-emerald-100 bg-emerald-50 text-emerald-700' : 'border-slate-100 bg-slate-50 text-slate-500',
                ].join(' ')}
              >
                <span className={[
                  'grid h-6 w-6 shrink-0 place-items-center rounded-full text-[11px]',
                  done ? 'bg-emerald-500 text-white' : 'bg-white text-slate-400',
                ].join(' ')}>
                  {done ? '\u2713' : '...'}
                </span>
                <span>{label}</span>
              </div>
            ))}
          </div>

          <div className="mt-6 grid gap-2 sm:grid-cols-2">
            <button
              type="button"
              onClick={onContinue}
              className="min-h-14 rounded-[18px] bg-blue-600 px-5 py-4 text-sm font-black text-white shadow-[0_18px_38px_rgba(37,99,235,0.24)] transition active:scale-[0.98]"
            >
              Entrar na área de trabalho
            </button>
            <button
              type="button"
              onClick={onBack}
              className="min-h-14 rounded-[18px] border border-blue-100 bg-white px-5 py-4 text-sm font-black text-blue-950 transition active:scale-[0.98]"
            >
              Voltar
            </button>
          </div>
        </div>
      </section>
    </main>
  )
}

export default function ModoGate() {
  const [selectedMode, setSelectedMode] = useState('cliente')
  const [stage, setStage] = useState('select')
  const [openPerfilGlobal, setOpenPerfilGlobal] = useState(false)
  const [authUser, setAuthUser] = useState(null)
  const uid = authUser?.uid || null
  const [workProfileSetup, setWorkProfileSetup] = useState(null)
  const [checkingWorkProfile, setCheckingWorkProfile] = useState(false)
  const [workProfileError, setWorkProfileError] = useState('')
  const modeIntent = useRef(0)
  const isCurrentIntent = useCallback((user, intent) => (
    Boolean(user) && auth.currentUser === user && modeIntent.current === intent
  ), [])

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (user) => {
      if (auth.currentUser !== user) return
      modeIntent.current += 1
      setAuthUser(user || null)
      setStage('select')
      setSelectedMode('cliente')
      setWorkProfileSetup(null)
      setCheckingWorkProfile(false)
      setWorkProfileError('')
    })
    return () => {
      modeIntent.current += 1
      unsubscribe()
    }
  }, [])

  useEffect(() => {
    if (!uid || new URLSearchParams(window.location.search).get('modo') === 'escolher') return
    const intent = modeIntent.current

    const restoreMode = async () => {
      if (!isCurrentIntent(authUser, intent)) return
      let returnMode = ''
      try {
        returnMode = savedListReturnMode(window.sessionStorage, uid)
      } catch {}
      const storedMode = readAppModePreference(uid)
      const mode = returnMode || storedMode || normalizeAppMode((await get(ref(database, `users/${uid}/preferredMode`))).val())
      if (!mode || !isCurrentIntent(authUser, intent)) return

      if (mode === 'corre') {
        const { accountData, publicProfile } = await loadWorkModeProfile(uid)
        if (!canAppearInPublicDirectory(publicProfile, accountData) || !isCurrentIntent(authUser, intent)) return
      }

      if (!returnMode && !storedMode) rememberAppModePreference(uid, mode)
      setSelectedMode(mode)
      setStage('app')
    }
    void Promise.resolve().then(restoreMode).catch(() => {})
  }, [authUser, isCurrentIntent, uid])

  useEffect(() => {
    if (stage !== 'app' || selectedMode !== 'corre' || !authUser || auth.currentUser !== authUser) return
    activateProfessionalTrial().catch((error) => {
      console.warn('[ASSINATURA] não foi possível iniciar/verificar o período profissional:', error?.message || error)
    })
    window.dispatchEvent(new CustomEvent('correaqui:push-context', {
      detail: { context: 'modo_trabalhar' },
    }))
  }, [authUser, stage, selectedMode])

  const abrirApp = useCallback((mode, user, intent) => {
    if (!isCurrentIntent(user, intent)) return

    rememberAppModePreference(user.uid, mode)
    setModePickerLocation(false)
    setSelectedMode(mode)
    try {
      localStorage.setItem('modoApp', mode)
    } catch {}
    void update(ref(database, `users/${user.uid}`), {
      preferredMode: mode,
      modoAtual: mode,
      atualizadoEm: serverTimestamp(),
      updatedAt: serverTimestamp(),
    }).catch((error) => console.warn('[MODO] nao foi possivel salvar preferencia', error?.code || 'update_failed'))

    const enter = () => {
      if (isCurrentIntent(user, intent)) setStage('app')
    }

    if (mode === 'cliente' && deveMostrarIntroCliente()) {
      promptClientTutorialIntro({ onLater: enter })
      return
    }

    if (mode === 'corre' && deveMostrarIntroTrabalhar()) {
      promptWorkerTutorialIntro({ onLater: enter })
      return
    }

    enter()
  }, [isCurrentIntent])

  const continuar = async (mode) => {
    if (!normalizeAppMode(mode) || !authUser || auth.currentUser !== authUser) return
    const intent = ++modeIntent.current
    try {
      window.sessionStorage.removeItem(LIST_RETURN_FLAG)
    } catch {}
    setWorkProfileError('')
    setSelectedMode(mode)
    setCheckingWorkProfile(mode === 'corre')

    if (mode === 'cliente') {
      abrirApp(mode, authUser, intent)
      return
    }

    try {
      const { accountData, publicProfile } = await loadWorkModeProfile(authUser.uid)
      if (!isCurrentIntent(authUser, intent)) return

      if (canAppearInPublicDirectory(publicProfile, accountData)) {
        abrirApp(mode, authUser, intent)
        return
      }

      const status = normalizeProfileStatus(publicProfile || {})
      if (WORK_PROFILE_BLOCKED_STATUSES.has(status)) {
        setWorkProfileError('Seu perfil publico esta bloqueado ou suspenso. Fale com o suporte antes de aparecer para clientes.')
        return
      }

      setWorkProfileSetup({ accountData, publicProfile, intent })
      setStage('work-profile')
    } catch (error) {
      if (!isCurrentIntent(authUser, intent)) return
      console.error('[PUBLIC_PROFILE] erro ao verificar perfil publico', error?.code || 'read_failed')
      setWorkProfileError('Nao foi possivel verificar seu perfil publico agora.')
    } finally {
      if (isCurrentIntent(authUser, intent)) setCheckingWorkProfile(false)
    }
  }

  const voltarParaAbas = () => {
    modeIntent.current += 1
    setModePickerLocation(true)
    setCheckingWorkProfile(false)
    setWorkProfileSetup(null)
    setStage('select')
  }

  if (stage === 'app') {
    return <Mapadinamico initialMode={selectedMode} onBackToMode={voltarParaAbas} />
  }

  if (stage === 'work-profile' && workProfileSetup) {
    return (
      <QuickWorkProfileSetup
        uid={uid}
        authUser={authUser}
        accountData={workProfileSetup.accountData}
        publicProfile={workProfileSetup.publicProfile}
        onBack={voltarParaAbas}
        onSaved={() => {
          if (isCurrentIntent(authUser, workProfileSetup.intent)) setStage('work-profile-success')
        }}
      />
    )
  }

  if (stage === 'work-profile-success' && workProfileSetup) {
    return (
      <QuickWorkProfileSuccess
        onContinue={() => abrirApp('corre', authUser, workProfileSetup.intent)}
        onBack={voltarParaAbas}
      />
    )
  }

  return (
    <main data-mode-selection-screen className="relative z-[1] isolate min-h-[100dvh] w-full overflow-x-hidden overflow-y-auto bg-[#f7fbff] px-3 pb-[calc(env(safe-area-inset-bottom)_+_1rem)] pt-[calc(env(safe-area-inset-top)_+_0.75rem)] text-[#102451] dark:bg-slate-950 dark:text-slate-50 sm:px-6 sm:pb-6 sm:pt-5 md:py-8">
      <div className="pointer-events-none absolute inset-0 bg-[linear-gradient(180deg,#e7f6ff_0%,#f7fbff_42%,#ffffff_100%)] dark:bg-[linear-gradient(180deg,#0b1930_0%,#0f172a_46%,#020617_100%)]" />
      <div className="corre-map-backdrop pointer-events-none absolute inset-0 bg-cover bg-center opacity-[0.16]" />
      <div className="pointer-events-none absolute inset-0 bg-[linear-gradient(180deg,rgba(255,255,255,.16),rgba(255,255,255,.72)_70%,rgba(255,255,255,.9))] dark:bg-[linear-gradient(180deg,rgba(15,23,42,.08),rgba(2,6,23,.55)_70%,rgba(2,6,23,.82))]" />
      <div className="pointer-events-none absolute inset-x-0 top-0 h-[46%] bg-[linear-gradient(180deg,rgba(184,225,245,.18),rgba(255,255,255,0))]" />
      <div className="pointer-events-none absolute -left-20 top-24 h-64 w-64 rounded-full bg-blue-100/35 blur-3xl" />
      <div className="pointer-events-none absolute -right-24 bottom-10 h-80 w-80 rounded-full bg-cyan-100/40 blur-3xl" />
      <div className="pointer-events-none absolute right-[18%] top-16 h-20 w-20 rounded-full bg-white/60 blur-2xl" />

      <div className="relative mx-auto flex min-h-[calc(100dvh_-_env(safe-area-inset-top)_-_env(safe-area-inset-bottom)_-_1.75rem)] w-full max-w-[780px] flex-col justify-center">
        <header className="mx-auto w-full max-w-[620px] text-center">
          <div data-mode-selection-brand className="flex items-center justify-center gap-0.5 min-[390px]:gap-1 sm:gap-1.5">
            <div data-mode-selection-logo className="grid h-[54px] w-[54px] shrink-0 place-items-center overflow-hidden min-[390px]:h-[62px] min-[390px]:w-[62px] sm:h-[68px] sm:w-[68px]">
              <Image
                src="/corre-logo-mark.webp"
                width={512}
                height={512}
                alt="Corre Aqui"
                priority
                unoptimized
                className="h-full w-full translate-y-[6%] scale-[1.66] object-contain drop-shadow-[0_12px_22px_rgba(15,23,42,0.20)]"
              />
            </div>
            <div className="whitespace-nowrap text-[clamp(1.35rem,6.2vw,1.9rem)] font-black leading-none tracking-[-0.04em] text-[#102451] dark:text-white sm:text-[1.95rem]">
              CORRE <span className="text-violet-600">AQUI</span>
            </div>
          </div>
          <h1 data-mode-selection-title className="mx-auto mt-2 max-w-[21rem] text-balance text-[clamp(1.3rem,5.7vw,1.75rem)] font-extrabold leading-[1.14] tracking-[-0.025em] text-[#102451] dark:text-white min-[390px]:max-w-[23rem] sm:mt-3.5 sm:max-w-[600px] sm:text-[2.2rem]">
            Como voc&ecirc; quer usar o Corre Aqui?
          </h1>
          <p className="mt-1.5 text-[13px] font-semibold text-slate-600 dark:text-slate-300 sm:mt-2 sm:text-base">Escolha como deseja continuar</p>
        </header>

        <section data-tutorial="modo" className="mt-3 grid min-w-0 grid-cols-2 gap-2 min-[390px]:gap-2.5 sm:mt-7 sm:gap-5" aria-label="Escolha como usar o Corre Aqui">
          {Object.entries(modes).map(([id, mode]) => (
            <ModeCard
              key={id}
              id={id}
              mode={mode}
              selected={selectedMode === id}
              onSelect={continuar}
              tutorialTarget={id === 'corre' ? 'modo-trabalhar' : undefined}
            />
          ))}
        </section>

        {workProfileError ? (
          <div className="mt-2 rounded-2xl border border-rose-100 bg-white/85 px-4 py-3 text-center text-xs font-bold text-rose-700 dark:border-rose-400/25 dark:bg-rose-500/10 dark:text-rose-200 sm:mt-4 sm:text-sm">
            {workProfileError}
          </div>
        ) : null}

        {checkingWorkProfile ? (
          <div className="mt-2 rounded-2xl border border-blue-100 bg-white/70 px-4 py-3 text-center text-xs font-black uppercase tracking-[0.14em] text-blue-700 dark:border-blue-400/25 dark:bg-blue-500/10 dark:text-blue-200 sm:mt-4">
            Verificando perfil publico...
          </div>
        ) : null}

        <div className="mt-2 grid grid-cols-2 gap-x-1.5 gap-y-1 rounded-[18px] border border-white/95 bg-white/88 px-2 py-2 shadow-[0_12px_30px_rgba(80,83,160,0.06)] dark:border-white/10 dark:bg-slate-900/88 dark:shadow-[0_12px_30px_rgba(2,6,23,0.24)] sm:mt-5 sm:grid-cols-5 sm:gap-1 sm:rounded-[20px] sm:px-3 sm:py-3">
          {[
            ['\u26a1', 'Pedido r\u00e1pido', 'text-orange-500'],
            ['\ud83d\udcac', 'Chat integrado', 'text-blue-600'],
            ['\ud83d\udccd', 'Pessoas pr\u00f3ximas', 'text-violet-600'],
            ['\ud83d\udee1', 'Atendimento seguro', 'text-blue-700'],
            ['\u2605', 'Avalia\u00e7\u00f5es reais', 'text-yellow-500'],
          ].map(([icon, label, color]) => (
            <div key={label} className="flex items-center justify-center gap-1.5 px-1 text-center sm:flex-col sm:gap-0.5">
              <span className={['text-base leading-none', color].join(' ')} aria-hidden="true">{icon}</span>
              <span className="text-[11px] font-black leading-tight text-slate-600 dark:text-slate-300 sm:text-[11px]">{label}</span>
            </div>
          ))}
        </div>

        <button
          type="button"
          onClick={() => setOpenPerfilGlobal(true)}
          data-tutorial="perfil"
          data-mode-selection-settings
          className="mx-auto mb-1 mt-3 flex min-h-11 w-full max-w-[300px] items-center justify-center gap-2 rounded-full border border-blue-100 bg-white/92 px-5 text-sm font-black text-[#102451] shadow-[0_12px_28px_rgba(80,83,160,0.10)] backdrop-blur-xl transition hover:border-blue-200 hover:bg-white active:scale-[0.98] dark:border-white/10 dark:bg-slate-900/90 dark:text-white dark:hover:border-blue-400/40 dark:hover:bg-slate-900 sm:mt-4 sm:min-h-12 sm:text-sm"
        >
          <span className="grid h-7 w-7 place-items-center rounded-full bg-[#102451] text-xs text-white" aria-hidden="true">&#9881;</span>
          Configura&ccedil;&otilde;es
        </button>

        <PerfilDrawer
          open={openPerfilGlobal}
          onClose={() => setOpenPerfilGlobal(false)}
          uid={uid}
        />
      </div>
    </main>
  )
}
