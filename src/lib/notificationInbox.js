const MESSAGE_TYPES = new Set(['mensagem_chat', 'nova_mensagem', 'chamar_atencao_chat'])
const CHAT_TYPES = new Set([
  ...MESSAGE_TYPES, 'atendimento_iniciado', 'atendimento_a_caminho', 'atendimento_chegou',
  'pedido_direto_aceito', 'agendamento_aceito', 'proposta_enviada', 'proposta_aceita',
])
const ROOTS = ['notificacoes', 'notifications']

function text(...values) {
  return values.find((value) => typeof value === 'string' && value.trim())?.trim() || ''
}

export function notificationTimestamp(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0
  if (typeof value?.seconds === 'number') return value.seconds * 1000
  return typeof value === 'string' ? (Date.parse(value) || 0) : 0
}

function isRead(item) {
  return item.lida === true || item.read === true
}

export function mergeNotificationFeed(uid, legacy = [], modern = []) {
  const merged = new Map()
  if (!uid) return []
  const roots = [legacy, modern]
  roots.forEach((entries, index) => {
    for (const [firebaseId, value] of entries) {
      if (!value || typeof value !== 'object' || Array.isArray(value) || (value.toUid && value.toUid !== uid)) continue
      const id = text(value.eventId, value.id, firebaseId)
      if (!id) continue
      const previous = merged.get(id)
      const read = isRead(value) || previous?.read === true
      const time = notificationTimestamp(value.criadoEm || value.createdAt || value.aceitoEm)
      merged.set(id, {
        ...previous,
        ...value,
        id,
        eventId: id,
        read,
        lida: read,
        timestampMs: Math.max(time, previous?.timestampMs || 0),
        sources: [...(previous?.sources || []), { root: ROOTS[index], firebaseId, read: isRead(value) }],
      })
    }
  })
  return [...merged.values()].sort((a, b) => b.timestampMs - a.timestampMs || a.id.localeCompare(b.id))
}

function safeDatabaseKey(value) {
  return typeof value === 'string' && value.length > 0 && !/[.#$/\[\]]/.test(value)
}

export function notificationReadPatch(uid, items, timestamp) {
  const patch = {}
  if (!safeDatabaseKey(uid)) return patch
  for (const item of items) {
    for (const { root, firebaseId, read } of item.sources) {
      if (read || !ROOTS.includes(root) || !safeDatabaseKey(firebaseId)) continue
      const path = root + '/' + uid + '/' + firebaseId + '/'
      patch[path + 'lida'] = true
      patch[path + 'read'] = true
      patch[path + 'lidaEm'] = timestamp
      patch[path + 'vistoEm'] = timestamp
    }
  }
  return patch
}

export function isChatNotificationFor(item, chatId) {
  return Boolean(chatId) && MESSAGE_TYPES.has(text(item.tipo, item.type).toLowerCase())
    && text(item.pedidoId, item.conversaId, item.privateRequestId, item.action?.id) === chatId
}

export function notificationTarget(item) {
  const type = text(item.tipo, item.type).toLowerCase()
  const screen = text(item.action?.screen, item.acao).toLowerCase()
  const id = [item.action?.id, item.pedidoId, item.conversaId, item.privateRequestId, item.solicitacaoId, item.agendamentoId]
    .find((value) => typeof value === 'string' && /^[A-Za-z0-9_-]+$/.test(value)) || ''

  if (screen === 'agenda' || type === 'agendamento_criado' || type === 'agendamento_solicitado') return { screen: 'agenda', id }
  if (screen === 'privaterequestdetails' || type === 'pedido_direto_criado') return id ? { screen: 'privateRequestDetails', id } : null
  if (screen === 'portfolio' || type === 'pedido_direto_recusado' || type === 'agendamento_recusado') return { screen: 'portfolio', id }
  if (screen === 'myorders' || screen === 'ver_historico' || screen === 'avaliar_pedido') return { screen: 'myorders', id }
  if (screen === 'avaliacoes' || type === 'avaliacao_recebida') return { screen: 'professionalReviews', id }
  if (screen === 'notifications') return item.subscriptionKind ? { screen: 'subscriptions', id: '' } : null
  if (id && (screen === 'chat' || screen === 'abrir_chat' || CHAT_TYPES.has(type))) return { screen: 'chat', id }
  if (id) return { screen: 'pedido', id }
  return null
}
