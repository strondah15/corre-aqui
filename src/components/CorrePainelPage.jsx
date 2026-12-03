'use client'

import { useEffect, useRef, useState } from 'react'
import dynamic from 'next/dynamic'
import { useRouter, useSearchParams } from 'next/navigation'
import { onAuthStateChanged } from 'firebase/auth'
import { equalTo, onValue, orderByChild, query, ref } from '@/lib/firebaseDebug'
import { auth, database } from '@/lib/firebase'
import { reconcilePrivateRequestInbox } from '@/lib/privateRequests'
import { normalizePublicRequest } from '@/lib/publicRequests'
import { createChatHref, normalizeChatOrigin, prefetchChatRoute } from '@/lib/chatNavigation'
import { ListPanelSkeleton } from '@/components/LoadingSkeletons'
import { useNotificationFeed } from '@/components/NotificationFeedProvider'
import { AccountIcon } from '@/components/AccountNavigation'
import NotificationBadge from '@/components/NotificationBadge'

function AgendaPanelLoading() {
  return <ListPanelSkeleton label="Carregando agenda" rows={3} />
}

function InboxPanelLoading() {
  return <ListPanelSkeleton label="Carregando comunicação" rows={4} />
}

function LightPanelLoading() {
  return <ListPanelSkeleton label="Carregando conteúdo" rows={3} />
}

const AgendaProfissional = dynamic(() => import('@/components/AgendaProfissional'), { loading: AgendaPanelLoading })
const CentralNotificacoes = dynamic(() => import('@/components/CentralNotificacoes'), { loading: LightPanelLoading })
const ListaConversas = dynamic(() => import('@/components/ListaConversas'), { loading: InboxPanelLoading })
const CorreCommunicationCenter = dynamic(() => import('@/components/CorreCommunicationCenter'), { loading: InboxPanelLoading })
const PainelProblemasDenuncias = dynamic(() => import('@/components/PainelProblemasDenuncias'), { loading: LightPanelLoading })

const META = {
  inbox: {
    icon: '💬',
    eyebrow: 'Comunicação',
    title: 'Conversas e avisos',
    subtitle: 'Acompanhe mensagens e atualizações importantes em abas compactas.',
  },
  agenda: {
    icon: '📅',
    eyebrow: 'Agenda',
    title: 'Minha agenda',
    subtitle: 'Solicitações futuras, confirmações e recusas dos seus serviços.',
  },
  seguranca: {
    icon: '🛡️',
    eyebrow: 'Segurança',
    title: 'Problemas e denúncias',
    subtitle: 'Acompanhe registros ligados aos seus pedidos e conversas.',
  },
}

function ordenarPedidos(lista) {
  return [...lista].sort((a, b) => Number(b?.atualizadoEm || b?.criadoEm || 0) - Number(a?.atualizadoEm || a?.criadoEm || 0))
}

export default function CorrePainelPage({ tipo = 'inbox' }) {
  const router = useRouter()
  const searchParams = useSearchParams()
  const meta = META[tipo] || META.inbox
  const [user, setUser] = useState(null)
  const [pedidos, setPedidos] = useState([])
  const [privateRequests, setPrivateRequests] = useState([])
  const [noticesOpen, setNoticesOpen] = useState(false)
  const [privateRequestsStatus, setPrivateRequestsStatus] = useState({ contextKey: '', loading: false, error: '' })
  const navigationLockRef = useRef('')
  const chatPrefetchesRef = useRef(new Set())
  const uid = user?.uid || ''
  const { feed } = useNotificationFeed(uid)
  const focusRequestId = String(searchParams.get('requestId') || '').trim()
  const privateRequestsContextKey = uid && tipo === 'agenda' ? `${uid}:agenda` : ''
  const privateRequestsLoading = Boolean(privateRequestsContextKey)
    && (privateRequestsStatus.contextKey !== privateRequestsContextKey || privateRequestsStatus.loading)
  const privateRequestsError = privateRequestsStatus.contextKey === privateRequestsContextKey
    ? privateRequestsStatus.error
    : ''

  useEffect(() => {
    navigationLockRef.current = ''
    chatPrefetchesRef.current.clear()
    setNoticesOpen(false)
  }, [uid])

  useEffect(() => {
    const off = onAuthStateChanged(auth, (authUser) => {
      setUser(authUser || null)
    })

    return () => off()
  }, [])

  useEffect(() => {
    if (!uid || (tipo !== 'inbox' && tipo !== 'seguranca')) {
      setPedidos([])
      return undefined
    }

    setPedidos([])
    const byParticipant = [null, null]
    const off = ['criador/id', 'aceite/id'].map((participant, index) => onValue(
      query(ref(database, 'publicRequests'), orderByChild(participant), equalTo(uid)),
      (snap) => {
        byParticipant[index] = snap.val()
        const raw = { ...byParticipant[0], ...byParticipant[1] }
        setPedidos(ordenarPedidos(Object.entries(raw).map(([id, pedido]) => normalizePublicRequest(id, pedido))))
      },
    ))

    return () => off.forEach((stop) => stop())
  }, [tipo, uid])

  useEffect(() => {
    if (!privateRequestsContextKey) {
      setPrivateRequests([])
      setPrivateRequestsStatus({ contextKey: '', loading: false, error: '' })
      return undefined
    }

    let cancelled = false
    setPrivateRequestsStatus({ contextKey: privateRequestsContextKey, loading: true, error: '' })
    const off = onValue(ref(database, `privateRequestInbox/${uid}`), (snap) => {
      const raw = snap.val() || {}
      const lista = Object.entries(raw)
        .map(([id, value]) => ({ id, ...(value || {}) }))
        .sort((a, b) => Number(b?.atualizadoEm || b?.criadoEm || 0) - Number(a?.atualizadoEm || a?.criadoEm || 0))

      void reconcilePrivateRequestInbox({ database, uid, entries: lista })
        .then(({ valid }) => {
          if (cancelled) return
          setPrivateRequests(valid)
          setPrivateRequestsStatus({ contextKey: privateRequestsContextKey, loading: false, error: '' })
        })
        .catch((error) => {
          if (cancelled) return
          console.warn('[PRIVATE_REQUESTS] erro reconciliando inbox', error)
          setPrivateRequests([])
          setPrivateRequestsStatus({
            contextKey: privateRequestsContextKey,
            loading: false,
            error: 'Não foi possível carregar os pedidos diretos agora.',
          })
        })
    }, (error) => {
      if (cancelled) return
      console.warn('[PRIVATE_REQUESTS] erro lendo inbox', error)
      setPrivateRequests([])
      setPrivateRequestsStatus({
        contextKey: privateRequestsContextKey,
        loading: false,
        error: 'Não foi possível carregar os pedidos diretos agora.',
      })
    })

    return () => {
      cancelled = true
      off()
    }
  }, [privateRequestsContextKey, uid])

  const meusPedidos = uid ? pedidos.filter((p) => p?.criador?.id === uid || p?.aceite?.id === uid) : []

  const navigateOnce = (href, { replace = false } = {}) => {
    if (!href || navigationLockRef.current) return false
    navigationLockRef.current = href
    if (replace) router.replace(href)
    else router.push(href)
    window.setTimeout(() => {
      if (navigationLockRef.current === href) navigationLockRef.current = ''
    }, 1200)
    return true
  }

  const abrirChat = (pedido) => {
    const pedidoId = pedido?.id || pedido?.pedidoId
    if (!pedidoId) return false
    const origin = normalizeChatOrigin(tipo, 'corre')
    return navigateOnce(createChatHref(pedidoId, origin))
  }

  const preloadChat = (pedido) => {
    const pedidoId = pedido?.id || pedido?.pedidoId || pedido?.privateRequestId
    if (!pedidoId) return ''
    const origin = normalizeChatOrigin(tipo, 'corre')
    return prefetchChatRoute(router, chatPrefetchesRef.current, pedidoId, origin)
  }

  const abrirAcaoNotificacao = ({ screen, id }) => {
    setNoticesOpen(false)
    if (screen === 'chat' && id) {
      abrirChat({ id })
      return
    }
    if (screen === 'pedido' && id) {
      navigateOnce(`/pedido/${encodeURIComponent(String(id))}?voltar=${normalizeChatOrigin(tipo, 'corre')}`)
      return
    }
    if (screen === 'agenda' || screen === 'privateRequestDetails') {
      navigateOnce(id ? `/corre/agenda?requestId=${encodeURIComponent(String(id))}` : '/corre/agenda')
      return
    }
    if (screen === 'myorders') {
      navigateOnce(id ? createChatHref(id, normalizeChatOrigin(tipo, 'corre'), { detalhes: true }) : '/cliente?painel=meusPedidos')
    }
    if (screen === 'professionalReviews') navigateOnce('/corre?painel=avaliacoes')
    if (screen === 'subscriptions') navigateOnce('/corre?painel=assinaturas')
    if (screen === 'portfolio') navigateOnce('/cliente')
  }

  const voltarCorre = () => {
    navigateOnce('/corre', { replace: true })
  }

  return (
    <main className={tipo === 'agenda' ? 'flex h-[100dvh] flex-col overflow-hidden bg-white text-slate-950' : 'min-h-[100dvh] overflow-hidden bg-white text-slate-950'}>
      <div className="relative shrink-0 bg-[linear-gradient(135deg,#0b73ff_0%,#16b8d1_48%,#ffdf2e_100%)] px-3 pb-5 pt-3 text-white md:px-6 md:pb-8 md:pt-6">
        <div className="pointer-events-none absolute -left-20 -top-24 h-72 w-72 rounded-full bg-blue-500/24 md:h-96 md:w-96" />
        <div className="pointer-events-none absolute -right-16 top-2 h-72 w-56 rotate-12 rounded-[70px] bg-yellow-100/40 md:h-[28rem] md:w-80" />
        <div className="pointer-events-none absolute bottom-4 right-8 h-28 w-48 rotate-12 rounded-[44px] bg-blue-700/22 md:h-48 md:w-72" />

        <header className="relative mx-auto w-full max-w-5xl">
          <div className="flex items-center gap-3 rounded-[28px] border border-white/30 bg-white/14 p-3 shadow-[0_22px_70px_rgba(37,99,235,0.24)] backdrop-blur-2xl md:rounded-[36px] md:p-5">
            <button
              type="button"
              onClick={voltarCorre}
              className="grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-white text-lg font-black text-blue-950 shadow-[0_12px_30px_rgba(15,23,42,0.18)] transition active:scale-[0.97] md:h-12 md:w-12"
              aria-label="Voltar"
            >
              ↩
            </button>

            <div className="min-w-0 flex-1">
              <div className="inline-flex rounded-full bg-[#ffd91a] px-2.5 py-1 text-[10px] font-black uppercase tracking-[0.18em] text-blue-950 md:px-3">
                Corre Aqui · {meta.eyebrow}
              </div>
              <h1 className="mt-2 truncate text-2xl font-black leading-tight text-white drop-shadow-sm md:text-4xl">
                <span className="mr-2">{meta.icon}</span>
                {meta.title}
              </h1>
              <p className="mt-1 line-clamp-2 text-xs font-bold leading-snug text-white/82 md:text-sm">
                {meta.subtitle}
              </p>
            </div>
            {tipo === 'agenda' ? (
              <button type="button" aria-label="Notificações" data-notification-bell onClick={() => setNoticesOpen(true)}
                className="relative grid size-11 shrink-0 place-items-center rounded-2xl bg-white text-blue-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white">
                <AccountIcon name="bell" />
                <NotificationBadge count={feed.unreadCount} floating />
              </button>
            ) : null}
          </div>
        </header>
      </div>

      <div className={['relative -mt-5 rounded-t-[34px] bg-white px-3 pt-5 shadow-[0_-18px_60px_rgba(15,23,42,0.10)] md:-mt-7 md:rounded-t-[44px] md:px-6 md:pt-7', tipo === 'agenda' ? 'flex min-h-0 flex-1 flex-col pb-2' : 'pb-[calc(env(safe-area-inset-bottom)+1.5rem)]'].join(' ')}>
        <section className={['mx-auto w-full max-w-5xl', tipo === 'agenda' ? 'min-h-0 flex-1' : ''].join(' ')}>
          {tipo === 'inbox' || noticesOpen ? (
            <CorreCommunicationCenter
              key={uid}
              meuId={uid}
              initialTab={noticesOpen ? 'notices' : 'conversations'}
              onClose={noticesOpen ? () => setNoticesOpen(false) : undefined}
              conversations={(
                <ListaConversas
                  key={`conversations:${uid}`}
                  meuId={uid}
                  onAbrirChat={(pedidoId) => abrirChat({ id: pedidoId })}
                  onPreloadChat={(pedidoId) => preloadChat({ id: pedidoId })}
                />
              )}
              notices={(
                <CentralNotificacoes meuId={uid} onNavigate={abrirAcaoNotificacao} />
              )}
            />
          ) : null}

          {tipo === 'agenda' ? (
            <AgendaProfissional
              key={`agenda:${uid}`}
              uid={uid}
              nome={user?.displayName || ''}
              fotoURL={user?.photoURL || ''}
              privateRequests={privateRequests}
              privateRequestsLoading={privateRequestsLoading}
              privateRequestsError={privateRequestsError}
              focusRequestId={focusRequestId}
              onAbrirChat={abrirChat}
              onPreloadChat={preloadChat}
            />
          ) : null}

          {tipo === 'seguranca' ? (
            <PainelProblemasDenuncias
              meuId={uid}
              corres={meusPedidos}
              onAbrirChat={abrirChat}
              onAbrirPedido={voltarCorre}
            />
          ) : null}
        </section>
      </div>
    </main>
  )
}
