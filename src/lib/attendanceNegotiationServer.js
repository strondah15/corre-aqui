import { attendanceNegotiation, isNegotiableAttendance, NEGOTIATION_VERSION } from './attendancePricing.js'
import { describeConversationContext, isValidConversationId, readConversationContext } from './conversationActivityServer.js'
import { isServicePriceCents } from './servicePricing.js'

const PROPOSAL_ID = /^[A-Za-z0-9_-]{16,80}$/
const MAX_PROPOSALS = 100
const DECISIONS = { accept: 'aceita', reject: 'recusada' }

export class AttendanceNegotiationError extends Error {
  constructor(code, status) {
    super(code)
    this.code = code
    this.status = status
  }
}

export function validateAttendanceNegotiationCommand(command) {
  if (!command || !isValidConversationId(command.attendanceId)
    || !['pedido', 'privateRequest'].includes(command.kind)
    || !['propose', 'accept', 'reject'].includes(command.action)
    || typeof command.proposalId !== 'string' || !PROPOSAL_ID.test(command.proposalId)
    || !Number.isSafeInteger(command.expectedRevision) || command.expectedRevision < 0) {
    throw new AttendanceNegotiationError('invalid_negotiation_request', 400)
  }
  if (command.action === 'propose' && !isServicePriceCents(command.amountCents)) {
    throw new AttendanceNegotiationError('invalid_service_amount', 422)
  }
  if (command.action !== 'propose' && Object.hasOwn(command, 'amountCents')) {
    throw new AttendanceNegotiationError('invalid_negotiation_request', 400)
  }
}

function nextNegotiation(record, command, participants, now) {
  const stored = attendanceNegotiation(record)
  if (record.atendimento?.negociacao != null && !stored) {
    throw new AttendanceNegotiationError('negotiation_state_invalid', 409)
  }

  const { action, proposalId, expectedRevision, amountCents, kind } = command
  const { clienteId, profissionalId } = participants
  const current = stored || { versao: NEGOTIATION_VERSION, revisao: 0 }
  const proposals = current.propostas || {}
  const existing = Object.hasOwn(proposals, proposalId) ? proposals[proposalId] : null
  const bound = existing?.profissionalId === profissionalId && existing?.clienteId === clienteId

  if (action === 'propose' && existing) {
    if (bound && existing.valorCentavos === amountCents && existing.revisaoOrigem === expectedRevision) return null
    throw new AttendanceNegotiationError('proposal_id_conflict', 409)
  }
  if (bound && existing.status === DECISIONS[action] && existing.revisaoResposta === expectedRevision) return null

  if (!isNegotiableAttendance(record, kind)) {
    throw new AttendanceNegotiationError('attendance_closed_for_negotiation', 409)
  }
  if (current.revisao !== expectedRevision) throw new AttendanceNegotiationError('negotiation_changed', 409)

  const next = { ...current, revisao: current.revisao + 1, propostas: { ...proposals } }
  if (action === 'propose') {
    if (Object.keys(proposals).length >= MAX_PROPOSALS) throw new AttendanceNegotiationError('proposal_limit', 409)
    if (current.pendenteId) {
      const previous = proposals[current.pendenteId]
      if (previous?.status !== 'pendente') throw new AttendanceNegotiationError('negotiation_state_invalid', 409)
      next.propostas[current.pendenteId] = { ...previous, status: 'substituida', substituidaEm: now }
    }
    next.pendenteId = proposalId
    next.propostas[proposalId] = {
      id: proposalId,
      valorCentavos: amountCents,
      profissionalId,
      clienteId,
      criadaEm: now,
      revisaoOrigem: expectedRevision,
      status: 'pendente',
    }
    return next
  }

  if (current.pendenteId !== proposalId || existing?.status !== 'pendente' || !bound) {
    throw new AttendanceNegotiationError('proposal_no_longer_pending', 409)
  }
  next.propostas[proposalId] = {
    ...existing,
    status: DECISIONS[action],
    respondidaEm: now,
    revisaoResposta: expectedRevision,
  }
  delete next.pendenteId
  if (action === 'accept') next.acordoId = proposalId
  return next
}

export async function changeAttendanceNegotiation({ database, uid, command, now = Date.now() }) {
  validateAttendanceNegotiationCommand(command)
  if (!uid) throw new AttendanceNegotiationError('negotiation_not_authorized', 403)

  const { attendanceId, kind, action } = command
  const context = await readConversationContext(database, attendanceId, { kind, participantUid: uid })
  if (!context.ok || (kind === 'privateRequest' && !context.privateResponseAuthorized)) {
    throw new AttendanceNegotiationError('negotiation_not_authorized', 403)
  }
  const identity = describeConversationContext(context)
  const allowedUid = action === 'propose' ? identity.profissionalId : identity.clienteId
  if (uid !== allowedUid || !identity.clienteId || !identity.profissionalId || identity.clienteId === identity.profissionalId) {
    throw new AttendanceNegotiationError('negotiation_not_authorized', 403)
  }

  const path = kind === 'pedido' ? `pedidos/${attendanceId}` : `privateRequests/${attendanceId}`
  let abort
  let duplicate = false
  const transaction = await database.ref(path).transaction((record) => {
    abort = null
    duplicate = false
    // The SDK may call the updater with an empty local cache on its first pass.
    if (record == null) return null
    const currentIdentity = describeConversationContext({ kind, record })
    if (currentIdentity.clienteId !== identity.clienteId || currentIdentity.profissionalId !== identity.profissionalId) {
      abort = new AttendanceNegotiationError('negotiation_not_authorized', 403)
      return undefined
    }

    try {
      const next = nextNegotiation(record, command, identity, now)
      if (!next) {
        duplicate = true
        return undefined
      }
      return { ...record, atendimento: { ...record.atendimento, negociacao: next } }
    } catch (error) {
      if (!(error instanceof AttendanceNegotiationError)) throw error
      abort = error
      return undefined
    }
  })

  if (abort) throw abort
  const negotiation = attendanceNegotiation(transaction.snapshot.val())
  if (!(transaction.committed || duplicate) || !negotiation) {
    throw new AttendanceNegotiationError('negotiation_changed', 409)
  }
  return { negotiation, duplicate }
}
