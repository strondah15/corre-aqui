'use client'

import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { onAuthStateChanged } from 'firebase/auth'
import { onValue, serverTimestamp } from '@/lib/firebaseDebug'
import { auth, database } from '@/lib/firebase'
import { startPresence } from '@/lib/presence'
import { ATENDIMENTO_STATUS, transitionAtendimento } from '@/lib/atendimento'
import { notifyPublicRequestAccepted } from '@/lib/privateRequests'
import { createChatHref } from '@/lib/chatNavigation'
import { openOrderPageQuery, readOpenOrderPage, useOwnOrderPolicy } from '@/lib/publicOrderFeed'
import { classifyPublicOrderArea, ORDER_AREA_LABELS, ORDER_AREA_PRIORITY, publicOrderPosition } from '@/lib/serviceGeography'

export default function ListaPedidos() {
  const router = useRouter()
  const [page, setPage] = useState(null)
  const [list, setList] = useState(null)
  const [user, setUser] = useState(null)
  const [mensagem, setMensagem] = useState('')
  const acceptingIdsRef = useRef(new Set())
  const uid = user?.uid || ''
  const history = page?.uid === uid ? page.history : []
  const cursor = history.at(-1) || ''
  const current = uid && list?.uid === uid && list.cursor === cursor ? list : null
  const policy = useOwnOrderPolicy(uid)

  useEffect(() => {
    const off = onAuthStateChanged(auth, (authUser) => {
      setUser(authUser || null)
    })

    return () => off()
  }, [])

  useEffect(() => {
    if (!user?.uid) return undefined

    let nome = user.displayName || ''
    let fotoURL = user.photoURL || ''

    try {
      nome = localStorage.getItem('meuNome') || nome
      fotoURL = localStorage.getItem('fotoURL') || fotoURL
    } catch {}

    return startPresence(database, user, { nome, fotoURL, modoAtual: 'corre' })
  }, [user])

  useEffect(() => {
    if (!uid) return
    return onValue(openOrderPageQuery(database, cursor), (snapshot) => setList({ uid, cursor, ...readOpenOrderPage(snapshot) }),
      () => setList({ uid, cursor, orders: [], error: true }))
  }, [uid, cursor])

  const aceitarPedido = async (pedido) => {
    if (!user?.uid) {
      setMensagem('Entre no app para aceitar pedidos.')
      return
    }

    if (pedido?.criador?.id === user.uid) {
      setMensagem('Você não pode aceitar o próprio pedido.')
      return
    }

    const pedidoId = String(pedido?.id || '').trim()
    if (!pedidoId || acceptingIdsRef.current.has(pedidoId)) return

    acceptingIdsRef.current.add(pedidoId)
    let navigatingToChat = false

    try {
      const agora = Date.now()
      const nome = localStorage.getItem('meuNome') || user.displayName || 'Corre'

      await transitionAtendimento({
        database,
        pedidoId,
        actorUid: user.uid,
        expectedStatus: ATENDIMENTO_STATUS.ABERTO,
        nextStatus: ATENDIMENTO_STATUS.ACEITO,
        atendimentoPatch: { aceitoEm: agora, aceitoPor: { id: user.uid, nome } },
        topLevelPatch: {
          aceite: { id: user.uid, nome, local: null, aceitoEm: agora },
          conversaId: pedidoId,
          aceitoEm: agora,
          atualizadoEmServer: serverTimestamp(),
        },
      })

      await notifyPublicRequestAccepted({
        database,
        pedido: { ...pedido, id: pedidoId, conversaId: pedidoId },
        profissional: {
          uid: user.uid,
          nome,
          photoURL: localStorage.getItem('fotoURL') || user.photoURL || '',
        },
        aceitoEm: agora,
      })

      setMensagem('Pedido aceito com sucesso.')
      router.push(createChatHref(pedidoId, 'corre'))
      navigatingToChat = true
    } catch (error) {
      setMensagem(error?.message || 'Não foi possível aceitar o pedido agora.')
    } finally {
      if (!navigatingToChat) acceptingIdsRef.current.delete(pedidoId)
    }
  }

  const abertos = (current?.orders || []).map((order) => ({ ...order, coverage: classifyPublicOrderArea(policy?.orderArea, publicOrderPosition(order)) }))
    .sort((a, b) => ORDER_AREA_PRIORITY[a.coverage] - ORDER_AREA_PRIORITY[b.coverage] || Number(b.criadoEm || 0) - Number(a.criadoEm || 0))

  return (
    <main className="min-h-[100dvh] bg-[linear-gradient(135deg,#0b73ff_0%,#19b7c8_44%,#ffe36b_120%)] px-3 py-4 text-white md:px-6 md:py-7">
      <div className="mx-auto w-full max-w-5xl">
        <header className="rounded-[22px] border border-white/10 bg-white/[0.055] p-4 shadow-[0_22px_70px_rgba(0,0,0,0.32)] md:rounded-[30px] md:p-6">
          <div className="text-[10px] font-black uppercase tracking-[0.18em] text-cyan-200 md:text-xs">
            Corre Aqui
          </div>
          <div className="mt-1 flex items-end justify-between gap-3">
            <div>
              <h1 className="text-xl font-black md:text-3xl">Pedidos abertos</h1>
              <p className="mt-1 text-xs leading-relaxed text-slate-400 md:text-sm">
                Consulte os pedidos e a cobertura da sua área de atendimento.
              </p>
            </div>
            <div className="shrink-0 rounded-full border border-emerald-300/20 bg-emerald-400/10 px-3 py-1.5 text-xs font-black text-emerald-200 md:px-4 md:py-2">
              {abertos.length} nesta página
            </div>
          </div>
        </header>

        {mensagem ? (
          <p className="mt-3 rounded-2xl border border-blue-300/20 bg-blue-500/12 px-3 py-2.5 text-xs font-black text-blue-100 md:px-4 md:py-3 md:text-sm">
            {mensagem}
          </p>
        ) : null}

        <div className="mt-3 grid gap-2.5 md:mt-5 md:grid-cols-2 md:gap-4">
          {abertos.map((pedido) => (
            <div
              key={pedido.id}
              className="rounded-[20px] border border-white/10 bg-white/[0.965] p-3 text-slate-950 shadow-[0_16px_46px_rgba(0,0,0,0.22)] md:rounded-[26px] md:p-4"
            >
              <div className="flex items-start justify-between gap-3">
                <p className="line-clamp-2 text-lg font-black leading-tight md:text-xl">
                  {pedido.titulo || pedido.texto || 'Pedido sem título'}
                </p>
                <span className="shrink-0 rounded-full border border-emerald-300 bg-emerald-50 px-2 py-1 text-[10px] font-black uppercase tracking-[0.1em] text-emerald-700">
                  aberto
                </span>
              </div>

              <div className="mt-2 flex flex-wrap gap-1.5 text-[11px] font-bold text-slate-600 md:text-xs">
                <span className="rounded-full bg-slate-100 px-2 py-1">
                  {pedido.categoriaNome || pedido.categoria || 'Geral'}
                </span>
                {pedido.valor ? (
                  <span className="rounded-full bg-emerald-50 px-2 py-1 text-emerald-700">
                    R$ {pedido.valor}
                  </span>
                ) : null}
              </div>

              {ORDER_AREA_LABELS[pedido.coverage] ? <p className="mt-2 text-xs font-semibold text-slate-700">{ORDER_AREA_LABELS[pedido.coverage]}</p> : null}

              <button
                type="button"
                onClick={() => pedido.coverage === 'outside' ? router.push('/pedido/' + encodeURIComponent(pedido.id)) : aceitarPedido(pedido)}
                disabled={!user?.uid || pedido?.criador?.id === user.uid}
                className="mt-3 h-10 w-full rounded-2xl bg-emerald-600 px-4 text-sm font-black text-white transition hover:bg-emerald-500 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-60 md:h-11"
              >
                {pedido.coverage === 'outside' ? 'Ver pedido' : 'Aceitar pedido'}
              </button>
            </div>
          ))}

          {abertos.length === 0 && (
            <div className="rounded-[22px] border border-white/10 bg-white/[0.055] p-5 text-center text-sm font-bold text-slate-400 md:col-span-2">
              {current?.error ? 'Não foi possível consultar os pedidos.' : !uid ? 'Entre para consultar os pedidos.'
                : !current ? 'Carregando pedidos…' : 'Nenhum pedido aberto nesta página.'}
            </div>
          )}
        </div>
        {current && !current.error && (current.older || history.length) ? <nav aria-label="Páginas de pedidos" className="mt-3 flex flex-wrap justify-center gap-3">
          {history.length ? <button type="button" className="min-h-11 rounded-full bg-white px-3 font-bold text-blue-800" onClick={() => setPage({ uid, history: history.slice(0, -1) })}>Página mais recente</button> : null}
          {current.older ? <button type="button" className="min-h-11 rounded-full bg-white px-3 font-bold text-blue-800" onClick={() => setPage({ uid, history: [...history, current.older] })}>Pedidos anteriores</button> : null}
        </nav> : null}
      </div>
    </main>
  )
}
