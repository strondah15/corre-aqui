import { ATENDIMENTO_STATUS } from './attendanceState.js'
import { agreedAttendanceProposal, attendanceStatus, isNegotiableAttendance, legacyAttendancePriceCents } from './attendancePricing.js'

const dateFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit',
})

function timestamp(value) {
  const ms = typeof value === 'number' ? value : typeof value === 'string' ? Date.parse(value) : Number(value?.seconds) * 1000
  return Number.isFinite(ms) && ms > 0 && ms <= 8_640_000_000_000_000 ? ms : 0
}

function scheduledAt(record) {
  const day = record?.data
  const hour = record?.hora
  return typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day)
    ? timestamp(`${day}T${/^\d{2}:\d{2}$/.test(hour) ? hour : '12:00'}:00-03:00`)
    : 0
}

function participants(record, kind) {
  return kind === 'pedido'
    ? { client: record?.criador?.id || record?.criador?.uid, provider: record?.aceite?.id || record?.aceite?.uid }
    : { client: record?.clienteId, provider: record?.profissionalId }
}

export function attendanceEarning(record, kind) {
  const { client, provider } = participants(record, kind)
  if (!client || !provider || client === provider) return null

  const finalized = attendanceStatus(record, kind) === ATENDIMENTO_STATUS.FINALIZADO
  const agreed = agreedAttendanceProposal(record)
  const hasNegotiation = record?.atendimento?.negociacao != null
  const confirmedAt = timestamp(record?.atendimento?.finalizadoEm || record?.finalizadoEm)
  const confirmedBy = record?.atendimento?.finalizadoPor?.id || record?.finalizadoPor?.id

  if (hasNegotiation) {
    if (!agreed || agreed.clienteId !== client || agreed.profissionalId !== provider) return null
    if (finalized && confirmedAt && confirmedBy === client) {
      return { state: 'realizado', amountCents: agreed.valorCentavos, date: confirmedAt }
    }
    if (isNegotiableAttendance(record, kind)) {
      return {
        state: 'previsto',
        amountCents: agreed.valorCentavos,
        date: scheduledAt(record) || timestamp(agreed.respondidaEm),
      }
    }
    return null
  }

  // Preserve exact historical values for records already using the legacy completion contract.
  if (!finalized) return null
  const amountCents = legacyAttendancePriceCents(record)
  if (!amountCents) return null
  return {
    state: 'realizado',
    amountCents,
    date: confirmedAt || timestamp(record.concluidoEm) || timestamp(record.atualizadoEm) || scheduledAt(record) || timestamp(record.criadoEm),
  }
}

export function collectAttendanceEarnings({ uid, pedidos = {}, privateRequests = {}, agendamentos = {} }) {
  const rows = []
  function add(records, kind) {
    for (const [id, record] of Object.entries(records)) {
      if (!record || participants(record, kind).provider !== uid) continue
      if (kind === 'agendamento' && (record.privateRequestId || record.pedidoId
        || Object.hasOwn(pedidos, id) || Object.hasOwn(privateRequests, id))) continue
      if (kind === 'pedido' && record.privateRequestId && Object.hasOwn(privateRequests, record.privateRequestId)) continue
      const earning = attendanceEarning(record, kind)
      if (!earning) continue
      rows.push({
        ...earning,
        id,
        kind,
        mode: kind !== 'pedido' || record.modoPedido === 'profissional' ? 'prof' : 'corre',
        title: String(record.servicoTitulo || record.titulo || record.servico || 'Serviço').slice(0, 140),
      })
    }
  }

  add(pedidos, 'pedido')
  add(privateRequests, 'privateRequest')
  add(agendamentos, 'agendamento')
  return rows.sort((a, b) => b.date - a.date)
}

function dateKey(value) {
  const parts = dateFormatter.formatToParts(value)
  return ['year', 'month', 'day'].map((type) => parts.find((part) => part.type === type).value).join('-')
}

export function summarizeAttendanceEarnings(rows, { period = 'total', mode = 'todos', now = Date.now() } = {}) {
  const today = dateKey(now)
  const monday = new Date(`${today}T12:00:00Z`)
  monday.setUTCDate(monday.getUTCDate() - (monday.getUTCDay() + 6) % 7)
  const nextMonday = new Date(monday)
  nextMonday.setUTCDate(monday.getUTCDate() + 7)
  const weekStart = monday.toISOString().slice(0, 10)
  const weekEnd = nextMonday.toISOString().slice(0, 10)

  const filtered = rows.filter((row) => {
    if (mode !== 'todos' && mode !== row.mode) return false
    if (period === 'total') return true
    if (!row.date) return false
    const day = dateKey(row.date)
    if (period === 'dia') return day === today
    if (period === 'semana') return day >= weekStart && day < weekEnd
    return day.slice(0, 7) === today.slice(0, 7)
  })

  return {
    rows: filtered,
    previsto: filtered.reduce((sum, row) => sum + (row.state === 'previsto' ? row.amountCents : 0), 0),
    realizado: filtered.reduce((sum, row) => sum + (row.state === 'realizado' ? row.amountCents : 0), 0),
  }
}
