'use client'

import { useEffect, useRef, useState } from 'react'
import { GoogleAuthProvider, reauthenticateWithPopup } from 'firebase/auth'
import { get, ref } from 'firebase/database'
import { auth, database } from '@/lib/firebase'
import { useFavoriteProfessionals } from '@/hooks/useFavoriteProfessionals'
import { fetchAccountData } from '@/lib/accountClient'
import { FAVORITE_LIMIT } from '@/lib/favoriteProfessionals'
import { canAppearInPublicDirectory, safePublicImageUrl } from '@/lib/publicWorkProfile'
import { AccountIcon, AccountRow } from './AccountNavigation'

const questions = [
  ['Como faço um pedido?', 'Entre no modo Cliente, toque em Pedir um Corre e informe o que precisa, o local e o valor proposto. Acompanhe o andamento em Meus pedidos.'],
  ['Qual é a diferença entre Corre e Profissional?', 'Corres aceitam pedidos disponíveis. Profissionais também podem publicar serviços no portfólio e receber solicitações diretas ou agendamentos.'],
  ['Onde confirmo um valor combinado?', 'Abra a conversa do atendimento. O profissional pode enviar uma proposta e o cliente precisa aceitá-la para registrar o novo valor.'],
  ['Como acompanho um agendamento?', 'Abra a Agenda para consultar solicitações e horários. Use a conversa vinculada ao atendimento para confirmar os detalhes.'],
  ['Como encerro ou cancelo um atendimento?', 'Abra o pedido e use as ações do atendimento. A conclusão depende da confirmação do cliente. O histórico da conversa continua disponível após o cancelamento.'],
  ['Onde vejo minha assinatura?', 'Acesse Perfil → Assinaturas e benefícios para consultar seu acesso e gerenciar a renovação quando disponível.'],
]

export const SUPPORT_TYPE_LABELS = { problem: 'Problema no app', suggestion: 'Sugestão', account_deletion: 'Solicitação de exclusão de conta' }

const supportErrors = {
  account_auth_required: 'Entre novamente para enviar a solicitação.',
  support_reauth_required: 'Confirme sua identidade novamente para enviar o pedido de exclusão.',
  support_invalid_message: 'Escreva uma mensagem de 10 a 1.000 caracteres.',
  support_rate_limited: 'Você atingiu o limite de solicitações. Tente novamente mais tarde.',
  'auth/popup-blocked': 'Libere a janela do Google e tente novamente.',
  'auth/popup-closed-by-user': 'A confirmação da conta foi interrompida.',
  'auth/user-mismatch': 'Escolha no Google a mesma conta com que entrou no Corre Aqui.',
}

export function SupportRequestForm({ uid, type, onCancel }) {
  const deletion = type === 'account_deletion'
  const [message, setMessage] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const [sending, setSending] = useState(false)
  const [ticket, setTicket] = useState('')
  const [error, setError] = useState('')
  const lastAttempt = useRef(null)
  const lock = useRef(false)

  async function send(event) {
    event.preventDefault()
    if (lock.current || (deletion && !confirmed)) return
    const user = auth.currentUser
    if (user?.uid !== uid) { setError(supportErrors.account_auth_required); return }
    lock.current = true
    setSending(true)
    setError('')
    try {
      const text = deletion ? '' : message.trim()
      if (lastAttempt.current?.text !== text) lastAttempt.current = { text, requestId: crypto.randomUUID() }
      if (deletion) {
        await reauthenticateWithPopup(user, new GoogleAuthProvider())
        if (auth.currentUser !== user) throw new Error('account_auth_required')
      }
      const response = await fetchAccountData(uid, '/api/account/support', {
        method: 'POST', refresh: deletion,
        body: { type, message: text, requestId: lastAttempt.current.requestId },
      })
      setTicket(response.data.reference)
    } catch (error) {
      setError(supportErrors[error?.code || error?.message] || 'Não foi possível enviar a solicitação. Tente novamente.')
    } finally { lock.current = false; setSending(false) }
  }

  if (ticket) return <div className="border-t border-slate-200 py-4" role="status">
    <p className="flex items-center gap-2 font-black text-blue-950"><AccountIcon name="check" />{deletion ? 'Pedido de exclusão recebido' : 'Solicitação recebida'}</p>
    <p className="mt-1 text-sm text-slate-700">Protocolo <strong>{ticket}</strong>. {deletion ? 'A conta continua ativa até a análise da equipe.' : 'Seu relato está disponível para a equipe de suporte.'}</p>
    <button type="button" onClick={onCancel} className="mt-2 min-h-11 px-1 text-sm font-black text-blue-800">Concluir</button>
  </div>

  return <form className="space-y-3 border-t border-slate-200 py-4" onSubmit={send}>
    <h2 className="text-base font-black text-blue-950">{SUPPORT_TYPE_LABELS[type]}</h2>
    {deletion ? (
      <>
        <p className="text-sm leading-relaxed text-slate-700">O suporte analisará o pedido e o tratamento dos dados da conta. Alguns registros de atendimentos e pagamentos podem precisar ser mantidos conforme a política de privacidade.</p>
        <label className="flex cursor-pointer items-start gap-3 py-2 text-sm font-semibold text-slate-800">
          <input required type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} className="mt-0.5 size-5 shrink-0 accent-blue-700" />
          Confirmo que quero solicitar a exclusão da minha conta.
        </label>
      </>
    ) : (
      <label className="block text-sm font-semibold text-slate-800">
        {type === 'problem' ? 'Conte o que aconteceu' : 'Conte sua sugestão'}
        <textarea name="message" value={message} onChange={(event) => setMessage(event.target.value)} required minLength={10} maxLength={1000}
          className="mt-2 min-h-28 w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-base outline-none focus:border-blue-700 focus:ring-2 focus:ring-blue-100" />
        <span className="mt-1 block text-xs font-normal text-slate-600">Evite incluir senhas, documentos ou dados de cartão.</span>
      </label>
    )}
    {error ? <p role="alert" className="text-sm text-rose-800">{error}</p> : null}
    <div className="flex flex-wrap items-center gap-2">
      <button type="submit" disabled={sending || (deletion && !confirmed)}
        className="min-h-11 rounded-full bg-blue-700 px-4 text-sm font-black text-white hover:bg-blue-800 disabled:opacity-50">
        {sending ? 'Enviando…' : deletion ? 'Confirmar pelo Google' : 'Enviar ao suporte'}
      </button>
      <button type="button" onClick={onCancel} disabled={sending} className="min-h-11 rounded-full px-3 text-sm font-bold text-slate-700">Voltar</button>
    </div>
  </form>
}

export function AccountHelp({ uid, onAssistant, onClientTutorial, onWorkerTutorial }) {
  const [form, setForm] = useState('')
  return (
    <main className="mx-auto max-w-3xl px-3 pb-[max(2rem,env(safe-area-inset-bottom))] sm:px-6" data-account-help="true">
      <section className="divide-y divide-slate-100">
        <AccountRow icon="chat" title="Assistente Corre Aqui" description="Abra dicas e guias do app." onClick={onAssistant} />
        <AccountRow icon="play" title="Tutorial Cliente" onClick={onClientTutorial} />
        <AccountRow icon="play" title="Tutorial Corre e Profissional" onClick={onWorkerTutorial} />
      </section>
      <details className="group border-y border-slate-200">
        <summary className="flex min-h-13 cursor-pointer list-none items-center gap-3 px-2 text-sm font-black text-blue-950 focus-visible:outline-2 focus-visible:outline-blue-700 [&::-webkit-details-marker]:hidden"><AccountIcon name="book" className="size-5 shrink-0 text-blue-700" />Como funciona o Corre Aqui<AccountIcon name="down" className="ml-auto size-4 text-blue-700 group-open:rotate-180" /></summary>
        <p className="px-3 pb-4 text-sm leading-relaxed text-slate-700">Clientes publicam pedidos ou escolhem serviços no portfólio. Corres e profissionais combinam valor, horário e detalhes pelo chat. Use Meus pedidos ou a Agenda para acompanhar as etapas.</p>
      </details>
      <section className="border-b border-slate-200 pb-2">
        <h2 className="mt-4 border-l-[3px] border-[#ffd21a] pl-2 text-sm font-black text-blue-950">Perguntas frequentes</h2>
        <div className="mt-1 divide-y divide-slate-100">
          {questions.map(([question, answer]) => (
            <details key={question} className="group">
              <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 px-2 py-2 text-sm font-bold text-slate-900 focus-visible:outline-2 focus-visible:outline-blue-700 [&::-webkit-details-marker]:hidden">{question}<AccountIcon name="down" className="size-4 shrink-0 text-blue-700 group-open:rotate-180" /></summary>
              <p className="px-2 pb-3 text-sm leading-relaxed text-slate-700">{answer}</p>
            </details>
          ))}
        </div>
      </section>
      <section className="divide-y divide-slate-100">
        <AccountRow icon="flag" title="Relatar um problema" onClick={() => setForm(form === 'problem' ? '' : 'problem')} />
        <AccountRow icon="bulb" title="Enviar sugestões" onClick={() => setForm(form === 'suggestion' ? '' : 'suggestion')} />
        {form ? <SupportRequestForm key={form} uid={uid} type={form} onCancel={() => setForm('')} /> : null}
        <AccountRow icon="list" title="Termos de uso" href="/termos" />
        <AccountRow icon="shield" title="Política de privacidade" href="/privacidade" />
      </section>
    </main>
  )
}

export function AccountReviews({ uid, direction }) {
  const [state, setState] = useState({ loading: true, items: [] })
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    setState({ loading: true, items: [] })
    fetchAccountData(uid, `/api/account/reviews?direction=${direction}`, { signal: controller.signal })
      .then(({ items }) => { if (!controller.signal.aborted) setState({ items }) })
      .catch(() => { if (!controller.signal.aborted) setState({ error: true, items: [] }) })
    return () => controller.abort()
  }, [uid, direction, retry])
  return <section className="mx-auto max-w-3xl px-3 py-2 sm:px-6" aria-label={direction === 'given' ? 'Avaliações enviadas' : 'Avaliações recebidas'}>
    {state.loading ? <p role="status" className="py-4 text-sm text-slate-600">Carregando avaliações…</p> : null}
    {state.error ? <p role="alert" className="py-3 text-sm text-rose-800">Não foi possível carregar as avaliações. <button type="button" className="min-h-11 font-bold underline" onClick={() => setRetry((n) => n + 1)}>Tentar novamente</button></p> : null}
    {!state.loading && !state.error && !state.items.length ? <p className="py-4 text-sm text-slate-600">{direction === 'given' ? 'Você ainda não avaliou um atendimento.' : 'Você ainda não recebeu avaliações.'}</p> : null}
    <ul className="divide-y divide-slate-200">
      {state.items.map((item) => <li key={item.id} className="py-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm font-black text-slate-950">{item.name || 'Participante do atendimento'}</p>
          <span className="inline-flex items-center gap-1 text-xs font-black text-amber-800"><AccountIcon name="star" className="size-4" />{item.rating} de 5</span>
        </div>
        {item.comment ? <p className="mt-1 break-words text-sm text-slate-700">{item.comment}</p> : null}
        {item.createdAt > 0 ? <p className="mt-1 text-xs text-slate-600">{new Date(item.createdAt).toLocaleDateString('pt-BR')}</p> : null}
      </li>)}
    </ul>
  </section>
}

export function AccountFavorites({ uid, onPick }) {
  const favorites = useFavoriteProfessionals(uid)
  const { user, loading } = favorites
  const [profiles, setProfiles] = useState(null)
  const profileReads = useRef(null)
  const ids = favorites.ids.slice(0, FAVORITE_LIMIT)
  const key = ids.join(',')
  const visibleProfiles = profiles?.user === user ? profiles?.byId : null
  const rows = visibleProfiles ? ids.map((id) => visibleProfiles.get(id)).filter(Boolean) : []
  const loadingProfiles = loading || rows.length !== ids.length

  useEffect(() => {
    if (!user || loading) return
    const ids = key ? key.split(',') : []
    if (profileReads.current?.user !== user) profileReads.current = { user, byId: new Map() }
    const { byId } = profileReads.current
    const nextIds = new Set(ids)
    for (const id of byId.keys()) if (!nextIds.has(id)) byId.delete(id)

    let active = true
    Promise.all(ids.map((id) => {
      if (!byId.has(id)) {
        byId.set(id, get(ref(database, `publicProfiles/${id}`))
          .then((snapshot) => {
            const value = snapshot.val()
            return { id, profile: canAppearInPublicDirectory(value) ? { ...value, id, uid: id } : null }
          })
          .catch(() => ({ id, profile: null })))
      }
      return byId.get(id)
    })).then((items) => {
      if (active && auth.currentUser === user) setProfiles({ user, byId: new Map(items.map((item) => [item.id, item])) })
    })
    return () => { active = false }
  }, [key, loading, user])

  return <main className="mx-auto max-w-3xl px-3 py-2 sm:px-6">
    {!favorites.readError && loadingProfiles && !rows.length ? <p role="status" className="py-4 text-sm text-slate-600">Carregando favoritos…</p> : null}
    {(favorites.readError || favorites.mutationError) ? <p role="alert" className="py-4 text-sm text-rose-800">{favorites.readError || favorites.mutationError.message}</p> : null}
    {!favorites.readError && !loadingProfiles && !rows.length ? <p className="py-4 text-sm text-slate-600">Toque no coração do perfil de um profissional para encontrá-lo aqui.</p> : null}
    <ul className="divide-y divide-slate-200">
      {rows.map(({ id, profile }) => {
        const photo = safePublicImageUrl(profile?.fotoURL || profile?.photoURL)
        return <li key={id} className="flex items-center gap-2 py-1">
          <button type="button" onClick={() => onPick(profile)} disabled={!profile || !onPick}
            className="flex min-h-14 min-w-0 flex-1 items-center gap-3 text-left enabled:hover:bg-slate-50">
            <span className="grid size-10 shrink-0 place-items-center rounded-full bg-blue-50 bg-cover bg-center text-blue-800"
              style={photo ? { backgroundImage: `url(${JSON.stringify(photo)})` } : undefined}>{photo ? null : <AccountIcon name="user" />}</span>
            <span className="min-w-0 flex-1 truncate text-sm font-bold text-slate-900">{profile?.nome || 'Perfil indisponível'}</span>
            {profile && onPick ? <AccountIcon name="next" className="size-4 text-blue-700" /> : null}
          </button>
          <button type="button" aria-label={`Remover ${profile?.nome || 'perfil'} dos favoritos`}
            aria-busy={favorites.pending?.target === id}
            disabled={Boolean(favorites.pending || favorites.readError)}
            className="grid size-11 shrink-0 place-items-center rounded-full text-blue-800 hover:bg-blue-50 disabled:opacity-50"
            onClick={() => favorites.change(id, false)}><AccountIcon name="heart" className="size-5 fill-blue-200" /></button>
        </li>
      })}
    </ul>
  </main>
}
