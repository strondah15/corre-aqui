import { createHash } from 'node:crypto'
import { clientOrderMatches, clientOrderSummary, CLIENT_ORDER_TABS, mergeClientOrderSummaries } from './clientOrderHistory.js'
import { orderMapLocations } from './mapDiscovery.js'

const PAGE_SIZE = 20
const SOURCES = [
  { kind: 'pedido', path: 'pedidos', owner: 'criador/id' },
  { kind: 'privateRequest', path: 'privateRequests', owner: 'clienteId' },
]
const validId = (id) => typeof id === 'string' && id.length > 0 && id.length <= 160
  && !/[.#$\[\]/]/.test(id) && ![...id].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)

function reject(code, status) {
  throw Object.assign(new Error(code), { code, status })
}

function cursorScope(uid, tab, search) {
  return createHash('sha256').update(JSON.stringify([uid, tab, search])).digest('base64url')
}

function decodeCursor(cursor, scope) {
  if (!cursor) return SOURCES.map(() => '')
  try {
    if (!/^[A-Za-z0-9_-]{1,580}$/.test(cursor)) throw new Error('format')
    const parts = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))
    if (!Array.isArray(parts) || parts.length !== SOURCES.length + 1 || parts[0] !== scope
      || !parts.slice(1).every((value) => value === null || validId(value))) throw new Error('scope')
    return parts.slice(1)
  } catch { reject('order_history_cursor_invalid', 400) }
}

async function readSource(database, uid, source, cursor) {
  if (cursor === null) return { rows: [], next: null }
  const ownerQuery = database.ref(source.path).orderByChild(source.owner).startAt(uid)
  const range = cursor ? ownerQuery.endBefore(uid, cursor) : ownerQuery.endAt(uid)
  const snapshot = await range.limitToLast(PAGE_SIZE + 1).get()
  const entries = []
  snapshot.forEach((child) => { entries.push(child) })
  const page = entries.slice(-PAGE_SIZE)
  return {
    rows: page.map((child) => clientOrderSummary(child.val(), source.kind, uid, child.key)).filter(Boolean),
    next: entries.length > PAGE_SIZE ? page[0].key : null,
  }
}

export async function listClientOrderHistory({ database, uid, tab = 'ativos', search = '', cursor = '' }) {
  if (!CLIENT_ORDER_TABS.some(([key]) => key === tab) || typeof search !== 'string' || search.length > 80) {
    reject('order_history_filters_invalid', 400)
  }
  const scope = cursorScope(uid, tab, search)
  const offsets = decodeCursor(cursor, scope)
  const pages = await Promise.all(SOURCES.map((source, index) => readSource(database, uid, source, offsets[index])))
  const items = pages.flatMap(({ rows }) => rows).filter((row) => clientOrderMatches(row, tab, search))
  const next = pages.map((page) => page.next)
  return {
    items: mergeClientOrderSummaries(items, []),
    cursor: next.some(Boolean) ? Buffer.from(JSON.stringify([scope, ...next])).toString('base64url') : null,
  }
}

export async function getClientOrderDetails({ database, uid, kind, id, withMap = false }) {
  const source = SOURCES.find((entry) => entry.kind === kind)
  if (!source || !validId(id)) reject('order_history_order_invalid', 400)
  const record = (await database.ref(`${source.path}/${id}`).get()).val()
  const summary = clientOrderSummary(record, kind, uid, id)
  if (!summary) reject('order_history_order_missing', 404)

  if (withMap) {
    if (!summary.canTrack || !validId(record.aceite?.id)) reject('order_tracking_unavailable', 404)
    const locations = orderMapLocations(record, uid, true)
    if (!locations.allowRoute || !locations.pedidoLocal) reject('order_tracking_unavailable', 404)
    const flags = await Promise.all([uid, record.aceite.id].map(async (participant) => (
      await database.ref(`users/${participant}/privacy/shareLocationDuringActiveJob`).get()
    ).val()))
    if (flags.includes(false)) reject('order_tracking_privacy', 403)
    return { ...locations, status: record.status, professionalId: record.aceite.id }
  }

  const description = typeof record.descricao === 'string' ? record.descricao.trim().slice(0, 1000) : ''
  return { ...summary, description, ...(summary.canChat && !summary.privateRequest ? { professionalId: record.aceite.id } : {}) }
}
