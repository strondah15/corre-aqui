'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { auth, database } from '@/lib/firebase'
import { onAuthStateChanged } from 'firebase/auth'
import { ref, update, get, serverTimestamp } from '@/lib/firebaseDebug'
import {
  getGoogleRedirectUser,
  isGoogleRedirectPending,
  mensagemErroAuthGoogle,
  signInWithGoogle,
} from '@/lib/authGoogle'
import {
  AUTH_STARTUP_TIMEOUT_MS,
  shouldFinishAuthStartup,
  usesAppLoginGate,
} from '@/lib/authStartup'

import LogoCorreAqui from '@/components/LogoCorreAqui'
import SplashScreen from '@/components/SplashScreen'
import { SessionViewProvider } from '@/components/SessionViewContext'
import { perfilMinimoCompleto } from '@/lib/perfilCadastro'
import { getUserOnlinePreference, startPresence, updateOwnPresence } from '@/lib/presence'
import { buildBasicUserSyncPayload } from '@/lib/userProfileSync'

let vinhetaJaRodouNoRuntime = false
let googleRedirectPromise = null
const USER_READ_TIMEOUT_MS = 7000
const AUTH_NULL_GRACE_MS = 2200
const SPLASH_MIN_DURATION_MS = 2400
const SPLASH_REDUCED_MOTION_DURATION_MS = 1450
const DEBUG_AUTH =
  process.env.NODE_ENV !== 'production' || process.env.NEXT_PUBLIC_DEBUG_AUTH === 'true'
const DEBUG_PRESENCE =
  process.env.NODE_ENV !== 'production' || process.env.NEXT_PUBLIC_DEBUG_PRESENCE === 'true'

function esperar(ms, valor = null) {
  return new Promise((resolve) => {
    setTimeout(() => resolve(valor), ms)
  })
}

function resolverGoogleRedirectUmaVez() {
  if (!googleRedirectPromise) {
    googleRedirectPromise = getGoogleRedirectUser()
  }

  return googleRedirectPromise
}

function isFotoValor(v) {
  const s = String(v || '').trim()
  return /^(https?:\/\/|data:image\/|blob:|\/)/i.test(s)
}

function pickFoto(...vals) {
  return vals.map((v) => String(v || '').trim()).find(isFotoValor) || ''
}

function perfilCompletoLocal(uid) {
  if (!uid || typeof window === 'undefined') return false

  try {
    return (
      localStorage.getItem(`cadastroCompleto:${uid}`) === 'true' ||
      (localStorage.getItem('meuId') === uid && localStorage.getItem('cadastroCompleto') === 'true')
    )
  } catch {
    return false
  }
}

function marcarBoasVindasVistas() {
  try {
    localStorage.setItem('viuBoasVindas', 'true')
  } catch {}
}

function debugAuth(evento, dados = {}) {
  if (!DEBUG_AUTH) return
  console.log(`[CorreAqui Auth] ${evento}`, dados)
}

function debugPresence(message, data = {}) {
  if (!DEBUG_PRESENCE) return
  console.log(`[PRESENCE] ${message}`, data)
}

async function salvarUsuarioBasico(user) {
  if (!user?.uid) return {}
  const sessionIsCurrent = () => auth.currentUser === user

  try {
    debugPresence('uid atual', user.uid)
    let modoAtual = ''
    try {
      const modoSalvo = String(localStorage.getItem('modoApp') || '').toLowerCase()
      modoAtual = modoSalvo === 'cliente' || modoSalvo === 'corre' ? modoSalvo : ''
    } catch {}

    const userRef = ref(database, `users/${user.uid}`)
    const snap = await Promise.race([get(userRef), esperar(USER_READ_TIMEOUT_MS)])
    if (!sessionIsCurrent()) return {}
    const leituraConfirmada = typeof snap?.val === 'function'
    const atual = leituraConfirmada ? snap.val() || {} : {}
    const profileAtual = atual.profile || {}
    const nomeAuth = user.displayName || (user.isAnonymous ? 'Visitante' : '')
    const fotoAuth = user.photoURL || ''
    const fotoSalva = pickFoto(
      atual.fotoURL,
      profileAtual.fotoURL,
      atual.avatar,
      profileAtual.avatar,
      atual.photoURL,
      profileAtual.photoURL
    )
    const avatarEmojiSalvo =
      atual.avatarEmoji ||
      profileAtual.avatarEmoji ||
      (!isFotoValor(atual.avatar) ? atual.avatar : '') ||
      (!isFotoValor(profileAtual.avatar) ? profileAtual.avatar : '') ||
      ''

    const basePayload = {
      uid: user.uid,
      id: user.uid,
      email: user.email || atual.email || '',
      anonimo: !!user.isAnonymous,
      authProvider: user.isAnonymous ? 'anonimo' : 'google',
      atualizadoEm: serverTimestamp(),
      updatedAt: serverTimestamp(),
    }

    if (modoAtual) basePayload.modoAtual = modoAtual
    if (leituraConfirmada && !atual.criadoEm) basePayload.criadoEm = serverTimestamp()
    if (!atual.nome && nomeAuth) basePayload.nome = nomeAuth

    const fotoFallback = fotoSalva || fotoAuth
    if (!atual.fotoURL && fotoFallback) basePayload.fotoURL = fotoFallback
    if (!atual.photoURL && fotoFallback) basePayload.photoURL = fotoFallback
    if (!atual.avatarEmoji && avatarEmojiSalvo) basePayload.avatarEmoji = avatarEmojiSalvo

    const safeUserPayload = buildBasicUserSyncPayload(basePayload)

    const agoraPresence = Date.now()
    const onlinePreference = getUserOnlinePreference()
    const presencePayload = {
      uid: user.uid,
      id: user.uid,
      online: onlinePreference,
      disponivel: onlinePreference,
      lastSeen: agoraPresence,
      updatedAt: agoraPresence,
      modoAtual: modoAtual || undefined,
      local: null,
      latitude: null,
      longitude: null,
    }
    const presencePatch = Object.fromEntries(
      Object.entries(presencePayload).filter(([, value]) => value !== undefined)
    )

    debugPresence(`salvando online true em presence/${user.uid}`, {
      origem: 'LoginGate/salvarUsuarioBasico',
      path: `presence/${user.uid}`,
    })
    const salvarPresencePromise = updateOwnPresence(database, user.uid, presencePatch)
      .then((written) => {
        if (written) debugPresence('salvou online com sucesso', { uid: user.uid, origem: 'LoginGate/salvarUsuarioBasico' })
      })
      .catch((error) => {
        console.error('[PRESENCE] erro ao salvar presença', error)
        throw error
      })
    await Promise.race([salvarPresencePromise, esperar(3500)]).catch(() => {})
    if (!sessionIsCurrent()) return {}
    Promise.race([update(userRef, safeUserPayload), esperar(1800)]).catch((error) => {
      if (sessionIsCurrent()) console.error('[AUTH_PROFILE_SYNC]', { operation: 'update_user', uid: user.uid, error: { code: error?.code || null } })
    })

    const profilePayload = {
      atualizadoEm: serverTimestamp(),
      updatedAt: serverTimestamp(),
    }

    if (leituraConfirmada && !profileAtual.nome && nomeAuth) profilePayload.nome = nomeAuth
    if (leituraConfirmada && !profileAtual.email && user.email) profilePayload.email = user.email
    if (!profileAtual.fotoURL && fotoFallback) profilePayload.fotoURL = fotoFallback
    if (!profileAtual.photoURL && fotoFallback) profilePayload.photoURL = fotoFallback
    if (!profileAtual.avatarEmoji && avatarEmojiSalvo) profilePayload.avatarEmoji = avatarEmojiSalvo

    if (sessionIsCurrent() && Object.keys(profilePayload).length > 2) {
      Promise.race([
        update(ref(database, `users/${user.uid}/profile`), profilePayload),
        esperar(1800),
      ]).catch((error) => {
        if (sessionIsCurrent()) console.error('[AUTH_PROFILE_SYNC]', { operation: 'update_profile', uid: user.uid, error: { code: error?.code || null } })
      })
    }

    return {
      ...atual,
      ...safeUserPayload,
      profile: {
        ...profileAtual,
        ...profilePayload,
      },
    }
  } catch (err) {
    console.error('Erro ao salvar usuario:', err)
    return {}
  }
}

export default function AppLoginGate({ children }) {
  const pathname = usePathname()
  return usesAppLoginGate(pathname) ? <LoginGate pathname={pathname}>{children}</LoginGate> : children
}

function LoginGate({ pathname, children }) {
  const pularVinheta = String(pathname || '').startsWith('/chat/')
  const authResolvidoRef = useRef(false)
  const redirectResolvidoRef = useRef(false)
  const authTimedOutRef = useRef(false)
  const syncUsuarioRef = useRef({ uid: '', promise: null })
  const authenticatedUidRef = useRef('')
  const [user, setUser] = useState(null)
  const [cadastroCompleto, setCadastroCompleto] = useState(false)
  const [checandoPerfil, setChecandoPerfil] = useState(false)
  const [authLoading, setAuthLoading] = useState(true)
  const [loginLoading, setLoginLoading] = useState(false)
  const [loginError, setLoginError] = useState('')
  const [splashMinDone, setSplashMinDone] = useState(false)
  const [splashClosing, setSplashClosing] = useState(false)
  const [splashDone, setSplashDone] = useState(pularVinheta || vinhetaJaRodouNoRuntime)

  const uid = user && auth.currentUser === user ? user.uid : ''
  const aguardandoEntrada = authLoading
  const splashReadyToClose = splashMinDone && !aguardandoEntrada
  const renderDestino = !splashDone ? 'splash' : aguardandoEntrada ? 'loading' : !uid ? 'login' : 'app'

  useEffect(() => {
    debugAuth('render', {
      destino: renderDestino,
      motivo:
        renderDestino === 'splash'
          ? 'vinheta inicial'
          : renderDestino === 'loading'
            ? 'aguardando onAuthStateChanged/getRedirectResult'
            : renderDestino === 'login'
              ? 'auth finalizado sem user'
              : 'user autenticado',
      uid: uid || null,
      authLoading,
      checandoPerfil,
      cadastroCompleto,
      host: typeof window !== 'undefined' ? window.location.hostname : '',
    })
  }, [authLoading, cadastroCompleto, checandoPerfil, renderDestino, uid])

  useEffect(() => {
    if (!user?.uid) return undefined

    let nome = user.displayName || ''
    let fotoURL = user.photoURL || ''

    try {
      const cacheBelongsToUser = localStorage.getItem('meuId') === user.uid
      if (cacheBelongsToUser) {
        nome = localStorage.getItem('meuNome') || nome
        fotoURL = localStorage.getItem('fotoURL') || fotoURL
      }
    } catch {}

    return startPresence(database, user, { nome, fotoURL })
  }, [user])

  useEffect(() => {
    if (pularVinheta || vinhetaJaRodouNoRuntime) {
      if (pularVinheta) vinhetaJaRodouNoRuntime = true
      setSplashMinDone(true)
      setSplashClosing(false)
      setSplashDone(true)
      return undefined
    }

    const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches
    const timer = window.setTimeout(() => {
      setSplashMinDone(true)
    }, reduceMotion ? SPLASH_REDUCED_MOTION_DURATION_MS : SPLASH_MIN_DURATION_MS)

    return () => window.clearTimeout(timer)
  }, [pularVinheta])

  useEffect(() => {
    if (splashDone || !splashReadyToClose) return undefined

    setSplashClosing(true)
    const timer = window.setTimeout(() => {
      vinhetaJaRodouNoRuntime = true
      setSplashDone(true)
    }, 240)

    return () => window.clearTimeout(timer)
  }, [splashDone, splashReadyToClose])

  const aplicarUsuario = useCallback(async (firebaseUser) => {
    if (firebaseUser?.uid && auth.currentUser !== firebaseUser) return
    if (!firebaseUser?.uid) {
      debugAuth('aplicarUsuario:null', { motivo: 'onAuthStateChanged sem user' })
      authenticatedUidRef.current = ''
      syncUsuarioRef.current = { uid: '', promise: null }
      setUser(null)
      setCadastroCompleto(false)
      setChecandoPerfil(false)
      return
    }

    debugAuth('aplicarUsuario:user', {
      uid: firebaseUser.uid,
      email: firebaseUser.email || '',
      provider: firebaseUser.providerData?.[0]?.providerId || '',
    })
    authenticatedUidRef.current = firebaseUser.uid
    setUser(firebaseUser)
    marcarBoasVindasVistas()
    setChecandoPerfil(true)
    setCadastroCompleto(true)

    try {
      const cacheBelongsToUser = localStorage.getItem('meuId') === firebaseUser.uid
      if (!cacheBelongsToUser) {
        ;['fotoURL', 'fotoUrl', 'avatarURL', 'avatarEmoji', 'emoji'].forEach((key) => localStorage.removeItem(key))
      }
      localStorage.setItem('meuNome', firebaseUser.displayName || 'Usuário')
      localStorage.setItem('meuId', firebaseUser.uid)
      if (firebaseUser.photoURL) localStorage.setItem('fotoURL', firebaseUser.photoURL)
    } catch {}

    const localCompleto = perfilCompletoLocal(firebaseUser.uid)

    if (syncUsuarioRef.current.uid !== firebaseUser.uid || !syncUsuarioRef.current.promise) {
      syncUsuarioRef.current = {
        uid: firebaseUser.uid,
        promise: salvarUsuarioBasico(firebaseUser),
      }
    }

    const data = await syncUsuarioRef.current.promise
    if (
      authenticatedUidRef.current !== firebaseUser.uid
      || auth.currentUser?.uid !== firebaseUser.uid
      || auth.currentUser !== firebaseUser
    ) {
      debugAuth('perfil:sincronizacao-descartada', {
        uid: firebaseUser.uid,
        motivo: 'sessao alterada durante sincronizacao',
      })
      return
    }
    setCadastroCompleto(localCompleto || perfilMinimoCompleto(data))
    setChecandoPerfil(false)
    debugAuth('perfil:sincronizado', {
      uid: firebaseUser.uid,
      cadastroCompleto: localCompleto || perfilMinimoCompleto(data),
      temFotoFirebase: Boolean(data?.fotoURL || data?.profile?.fotoURL),
    })

    const nomeLocal = data?.profile?.nome || data?.nome || firebaseUser.displayName || (firebaseUser.isAnonymous ? 'Visitante' : '')
    const fotoCache = pickFoto(
      data?.fotoURL,
      data?.profile?.fotoURL,
      data?.avatar,
      data?.profile?.avatar,
      data?.photoURL,
      data?.profile?.photoURL,
      firebaseUser.photoURL
    )
    const avatarCache =
      data?.avatarEmoji ||
      data?.profile?.avatarEmoji ||
      (!isFotoValor(data?.avatar) ? data?.avatar : '') ||
      (!isFotoValor(data?.profile?.avatar) ? data?.profile?.avatar : '') ||
      ''

    try {
      localStorage.setItem('meuNome', nomeLocal)
      localStorage.setItem('meuId', firebaseUser.uid)
      if (fotoCache) {
        localStorage.setItem('fotoURL', fotoCache)
      } else {
        ;['fotoURL', 'fotoUrl', 'avatarURL'].forEach((key) => localStorage.removeItem(key))
      }
      if (avatarCache) {
        localStorage.setItem('avatarEmoji', avatarCache)
      } else {
        ;['avatarEmoji', 'emoji'].forEach((key) => localStorage.removeItem(key))
      }
    } catch {}
  }, [])

  useEffect(() => {
    let active = true

    authResolvidoRef.current = false
    redirectResolvidoRef.current = false
    authTimedOutRef.current = false
    debugAuth('authLoading:true', {
      host: typeof window !== 'undefined' ? window.location.hostname : '',
      path: typeof window !== 'undefined' ? window.location.pathname : '/',
      motivo: 'inicializando listener',
    })
    setAuthLoading(true)

    let startupTimer = null

    const finalizarSePronto = () => {
      if (!active) return
      if (shouldFinishAuthStartup({
        authResolved: authResolvidoRef.current,
        redirectResolved: redirectResolvidoRef.current,
        timedOut: authTimedOutRef.current,
      })) {
        if (startupTimer !== null) window.clearTimeout(startupTimer)
        debugAuth('authLoading:false', {
          motivo: authTimedOutRef.current
            ? 'watchdog de inicializacao liberou a interface'
            : 'auth e redirect finalizados sem user',
          temUserAtual: Boolean(auth.currentUser?.uid),
        })
        setAuthLoading(false)
      }
    }

    startupTimer = window.setTimeout(() => {
      if (!active) return
      if (shouldFinishAuthStartup({
        authResolved: authResolvidoRef.current,
        redirectResolved: redirectResolvidoRef.current,
      })) return

      authTimedOutRef.current = true
      const currentUser = auth.currentUser
      if (currentUser?.uid) {
        authResolvidoRef.current = true
        redirectResolvidoRef.current = true
        void aplicarUsuario(currentUser)
      } else {
        setLoginError('A restauração da sessão demorou mais que o esperado. Você pode tentar entrar novamente.')
      }
      debugAuth('authLoading:timeout', {
        authResolvido: authResolvidoRef.current,
        redirectResolvido: redirectResolvidoRef.current,
        temUserAtual: Boolean(currentUser?.uid),
        tempoMs: AUTH_STARTUP_TIMEOUT_MS,
      })
      finalizarSePronto()
    }, AUTH_STARTUP_TIMEOUT_MS)

    debugAuth('onAuthStateChanged:init', {
      currentUserUid: auth.currentUser?.uid || null,
      redirectPendente: isGoogleRedirectPending(),
    })

    const off = onAuthStateChanged(auth, async (authUserFromListener) => {
      if (!active) return

      debugAuth('onAuthStateChanged', {
        uid: authUserFromListener?.uid || null,
        email: authUserFromListener?.email || '',
        redirectPendente: isGoogleRedirectPending(),
        uidAutenticadoAntes: authenticatedUidRef.current || null,
      })

      let firebaseUser = authUserFromListener

      if (!firebaseUser?.uid && isGoogleRedirectPending()) {
        debugAuth('onAuthStateChanged:null-aguardando', {
          motivo: authenticatedUidRef.current
            ? 'null recebido depois de uid valido'
            : 'redirect ainda pendente',
          uidAutenticadoAntes: authenticatedUidRef.current || null,
          tempoMs: AUTH_NULL_GRACE_MS,
        })

        await esperar(AUTH_NULL_GRACE_MS)
        if (!active) return

        if (auth.currentUser?.uid) {
          firebaseUser = auth.currentUser
          debugAuth('onAuthStateChanged:null-recuperado', {
            uid: firebaseUser.uid,
            motivo: 'auth.currentUser apareceu apos aguardar',
          })
        }
      }

      authResolvidoRef.current = true
      await aplicarUsuario(firebaseUser)
      if (!active) return

      if (firebaseUser?.uid) {
        redirectResolvidoRef.current = true
        if (startupTimer !== null) window.clearTimeout(startupTimer)
        debugAuth('authLoading:false', {
          motivo: 'onAuthStateChanged recebeu user',
          uid: firebaseUser.uid,
        })
        setAuthLoading(false)
        return
      }

      finalizarSePronto()
    })

    resolverGoogleRedirectUmaVez()
      .then(async (redirectUser) => {
        redirectResolvidoRef.current = true
        if (!active) return

        debugAuth('getRedirectResult:done', {
          uid: redirectUser?.uid || null,
          currentUserUid: auth.currentUser?.uid || null,
        })
        const userResolvido = redirectUser?.uid ? redirectUser : auth.currentUser?.uid ? auth.currentUser : null

        if (userResolvido?.uid) {
          authResolvidoRef.current = true
          await aplicarUsuario(userResolvido)
          if (!active) return
          if (startupTimer !== null) window.clearTimeout(startupTimer)
          debugAuth('authLoading:false', {
            motivo: redirectUser?.uid ? 'getRedirectResult recebeu user' : 'auth.currentUser usado apos redirect',
            uid: userResolvido.uid,
          })
          setAuthLoading(false)
          return
        }

        finalizarSePronto()
      })
      .catch((error) => {
        redirectResolvidoRef.current = true
        if (!active) return

        console.error('[LoginGate] Redirect Google: erro', error)
        debugAuth('getRedirectResult:error', {
          code: error?.code || '',
          message: error?.message || '',
        })
        setLoginError(mensagemErroAuthGoogle(error))
        finalizarSePronto()
      })

    return () => {
      active = false
      authenticatedUidRef.current = ''
      syncUsuarioRef.current = { uid: '', promise: null }
      if (startupTimer !== null) window.clearTimeout(startupTimer)
      off()
    }
  }, [aplicarUsuario])

  async function loginGoogle() {
    if (loginLoading) return

    try {
      setLoginLoading(true)
      setLoginError('')
      marcarBoasVindasVistas()
      debugAuth('loginGoogle:click', {
        host: typeof window !== 'undefined' ? window.location.hostname : '',
        href: typeof window !== 'undefined' ? window.location.href : '',
      })
      await signInWithGoogle()
    } catch (error) {
      console.error('[LoginGate] Google: erro', error)
      debugAuth('loginGoogle:error', {
        code: error?.code || '',
        message: error?.message || '',
      })
      if (error?.code !== 'auth/popup-closed-by-user' && error?.code !== 'auth/cancelled-popup-request') {
        setLoginError(mensagemErroAuthGoogle(error))
      }
    } finally {
      setLoginLoading(false)
    }
  }

  if (!splashDone) {
    return (
      <SplashScreen
        exiting={splashClosing}
        status={
          authLoading
            ? 'Restaurando sua sessão...'
            : splashMinDone
              ? 'Abrindo o app...'
              : 'Conectando perto de você...'
        }
      />
    )
  }

  if (aguardandoEntrada) {
    return <main data-install-banner-block="auth-transition" className="grid min-h-[100dvh] place-items-center bg-[linear-gradient(135deg,#0b73ff_0%,#19b7c8_44%,#ffe36b_100%)]" aria-busy="true">
      <p role="status" className="rounded-2xl bg-white px-5 py-3 text-sm font-semibold text-blue-950">Restaurando sua sessão…</p>
    </main>
  }

  if (!uid) {
    return (
      <main className="relative grid min-h-[100dvh] place-items-center overflow-hidden bg-[linear-gradient(135deg,#0b73ff_0%,#19b7c8_44%,#ffe36b_100%)] px-4 py-5 text-white">
        <div className="pointer-events-none absolute -right-24 top-16 h-80 w-80 rounded-[80px] bg-yellow-200/30 rotate-12" />
        <div className="pointer-events-none absolute -left-24 -top-20 h-72 w-72 rounded-full bg-white/16" />

        <div className="relative w-full max-w-md rounded-[32px] border border-white/35 bg-white/92 p-5 text-center text-slate-950 shadow-[0_24px_80px_rgba(37,99,235,0.24)] backdrop-blur-2xl sm:p-6">
          <LogoCorreAqui className="mx-auto h-24 w-24 rounded-[26px] bg-white shadow-[0_18px_55px_rgba(37,99,235,0.2)]" />
          <div className="mt-4 inline-flex rounded-full border border-blue-100 bg-blue-50 px-3 py-1 text-[11px] font-black uppercase tracking-[0.16em] text-blue-700">
            Conta segura
          </div>
          <h1 className="mt-3 text-2xl font-black text-blue-950">Entrar no Corre Aqui</h1>
          <p className="mt-2 text-sm leading-relaxed text-slate-600">
            Use sua conta Google para manter perfil, pedidos, chat, avaliações e notificações no mesmo lugar.
          </p>

          <div className="mt-5 grid gap-2 text-left">
            {[
              ['🔒', 'Perfil protegido', 'Histórico e configurações ficam ligados à sua conta.'],
              ['💬', 'Conversas salvas', 'Combine serviços com mais segurança pelo chat.'],
              ['★', 'Reputação', 'Avaliações reais acompanham seu histórico profissional.'],
            ].map(([icon, title, text]) => (
              <div key={title} className="rounded-2xl border border-blue-100 bg-blue-50 px-3 py-3">
                <div className="flex items-start gap-3">
                  <div className="grid h-9 w-9 shrink-0 place-items-center rounded-2xl bg-white text-base shadow-sm">
                    {icon}
                  </div>
                  <div>
                    <div className="text-sm font-black text-blue-950">{title}</div>
                    <div className="mt-0.5 text-xs leading-relaxed text-slate-600">{text}</div>
                  </div>
                </div>
              </div>
            ))}
          </div>

          {loginError ? (
            <div className="mt-4 rounded-2xl border border-rose-200 bg-rose-50 px-3 py-2 text-left text-xs font-semibold leading-relaxed text-rose-700">
              {loginError}
            </div>
          ) : null}

          <button
            type="button"
            onClick={loginGoogle}
            disabled={loginLoading}
            className="relative z-50 mt-5 h-13 w-full rounded-[22px] bg-[#ffd91a] px-4 py-4 text-sm font-black text-blue-950 shadow-[0_16px_44px_rgba(245,158,11,0.24)] transition active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-70 pointer-events-auto"
          >
            {loginLoading ? 'Abrindo...' : 'Entrar com Google'}
          </button>

          <div className="mt-3 rounded-2xl border border-yellow-200 bg-yellow-50 px-3 py-2 text-xs font-bold leading-relaxed text-blue-950">
            Entrar com conta ajuda a proteger conversas, reputação e notificações.
          </div>

          <div className="mt-4 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-[11px] font-bold text-slate-500">
            <Link href="/termos" prefetch={false} className="transition-colors hover:text-blue-700">Termos</Link>
            <Link href="/privacidade" prefetch={false} className="transition-colors hover:text-blue-700">Privacidade</Link>
            <Link href="/seguranca" prefetch={false} className="transition-colors hover:text-blue-700">Segurança</Link>
          </div>
        </div>
      </main>
    )
  }

  return <SessionViewProvider key={uid}>{children}</SessionViewProvider>
}
