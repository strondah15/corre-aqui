'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Image from 'next/image'
import dynamic from 'next/dynamic'
import { motion } from 'framer-motion'
import { ClientHomeSkeleton, ProfileDrawerSkeleton } from '@/components/LoadingSkeletons'
import { auth, database } from '@/lib/firebase'
import { onAuthStateChanged } from 'firebase/auth'
import { get, ref, serverTimestamp, update } from '@/lib/firebaseDebug'
import { promptClientTutorialIntro, promptWorkerTutorialIntro } from '@/components/tutorial/TutorialProvider'
import { TUTORIAL_KEYS } from '@/lib/tutorial/tutorialConfig'
import { canAppearInPublicDirectory, isPublicWorkProfileBlocked } from '@/lib/publicWorkProfile'
import { LIST_RETURN_FLAG, savedListReturnMode } from '@/lib/chatNavigation'
import { normalizeAppMode, readAppModePreference, rememberAppModePreference } from '@/lib/appMode'
import { activateProfessionalTrial } from '@/lib/subscriptionClient'
import { WORK_MODALITIES } from '@/lib/workModalities'
import WorkModalityBadge from './WorkModalityBadge'

const Mapadinamico = dynamic(() => import('@/components/Mapadinamico'), { loading: ClientHomeSkeleton })
const PerfilDrawer = dynamic(() => import('@/components/PerfilDrawer'), { loading: ProfileDrawerSkeleton })
const WorkProfileSetup = dynamic(() => import('./WorkProfileSetup'), { loading: ProfileDrawerSkeleton })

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

async function loadWorkModeProfile(uid) {
  const [account, profile] = await Promise.all([
    get(ref(database, `users/${uid}`)),
    get(ref(database, `publicProfiles/${uid}`)),
  ])
  return { accountData: account.val() || {}, publicProfile: profile.val() || null }
}

function canEnterWorkArea(publicProfile, accountData) {
  if (isPublicWorkProfileBlocked(publicProfile)) return false
  if (canAppearInPublicDirectory(publicProfile, accountData)) return true
  return publicProfile?.workProfileCreated === true && canAppearInPublicDirectory({
    ...publicProfile, profileVisible: true, visivel: true, visibility: 'public', profileStatus: 'active',
  }, accountData)
}

function setModePickerLocation(open) {
  const url = new URL(window.location.href)
  if ((url.searchParams.get('modo') === 'escolher') === open) return
  if (open) url.searchParams.set('modo', 'escolher')
  else url.searchParams.delete('modo')
  window.history.replaceState(window.history.state, '', url)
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
        if (!canEnterWorkArea(publicProfile, accountData) || !isCurrentIntent(authUser, intent)) return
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

      if (canEnterWorkArea(publicProfile, accountData)) {
        abrirApp(mode, authUser, intent)
        return
      }

      if (isPublicWorkProfileBlocked(publicProfile)) {
        setWorkProfileError('Seu perfil de trabalho está bloqueado ou suspenso. Fale com o suporte.')
        return
      }

      setWorkProfileSetup({ accountData, publicProfile, intent })
      setStage('work-profile')
    } catch (error) {
      if (!isCurrentIntent(authUser, intent)) return
      console.error('[PUBLIC_PROFILE] erro ao verificar perfil publico', error?.code || 'read_failed')
      setWorkProfileError('Não foi possível verificar seu perfil de trabalho agora.')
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
      <main className="relative z-[1] isolate min-h-dvh bg-white">
        <WorkProfileSetup
          key={uid}
          uid={uid}
          user={authUser}
          account={workProfileSetup.accountData}
          publicProfile={workProfileSetup.publicProfile}
          onBack={voltarParaAbas}
          onDone={() => abrirApp('corre', authUser, workProfileSetup.intent)}
        />
      </main>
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
