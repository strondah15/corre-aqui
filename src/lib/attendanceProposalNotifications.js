import { createHash } from 'node:crypto'
import { buildTrustedNotification } from './notificationPolicy.js'

export async function storeAttendanceProposalNotification(database, command, negotiation) {
  const { action, attendanceId, kind, proposalId } = command
  if (action !== 'propose' && action !== 'accept') return false
  const proposal = negotiation.propostas?.[proposalId]
  const isNew = action === 'propose'
  if (proposal?.status !== (isNew ? 'pendente' : 'aceita')) return false

  const { clienteId, profissionalId } = proposal
  const actorUid = isNew ? profissionalId : clienteId
  const toUid = isNew ? clienteId : profissionalId
  const now = isNew ? proposal.criadaEm : proposal.respondidaEm
  if (!actorUid || !toUid || actorUid === toUid || !Number.isSafeInteger(now)) return false

  const type = isNew ? 'proposta_enviada' : 'proposta_aceita'
  const id = `server_${type}_${createHash('sha256').update(JSON.stringify([kind, attendanceId, proposalId, toUid])).digest('hex')}`
  const notification = {
    ...buildTrustedNotification({
      event: {
        ok: true, type,
        title: isNew ? 'Nova proposta de valor' : 'Sua proposta foi aceita',
        body: isNew ? 'Abra a conversa para conferir a proposta.' : 'O valor acordado já está no atendimento.',
        action: { screen: 'chat', label: 'Abrir conversa' },
      },
      kind, sourceId: attendanceId, actorUid, toUid, now,
      record: kind === 'privateRequest'
        ? { clienteId, profissionalId }
        : { criador: { id: clienteId }, aceite: { id: profissionalId } },
    }),
    id, eventId: id, proposalId,
  }
  const stored = await database.ref(`notifications/${toUid}/${id}`).transaction((current) => current == null ? notification : undefined)
  return stored.committed
}
