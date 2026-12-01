import { createHash } from 'node:crypto'
import { consumeFixedWindowLimit } from './serverRateLimit.js'

export class AccountRequestError extends Error {
  constructor(status, code) { super(code); this.status = status; this.code = code }
}

async function assertSupportAdmin(database, uid) {
  if ((await database.ref(`admins/${uid}`).get()).val() !== true) throw new AccountRequestError(403, 'support_admin_required')
}

const supportTypes = new Set(['problem', 'suggestion', 'account_deletion'])
const supportRecordId = /^[-_A-Za-z0-9]{20}$/

export function parseSupportRequest(body, authTime, now) {
  if (!body || typeof body !== 'object' || Array.isArray(body)
    || !Object.keys(body).every((key) => ['type', 'message', 'requestId'].includes(key)) || !supportTypes.has(body.type)
    || typeof body.requestId !== 'string' || !/^[A-Za-z0-9_-]{16,80}$/.test(body.requestId)) {
    throw new AccountRequestError(400, 'support_invalid_request')
  }
  if (body.type === 'account_deletion') {
    if (!Number.isFinite(authTime) || authTime < now - 300_000 || authTime > now + 5_000) {
      throw new AccountRequestError(403, 'support_reauth_required')
    }
    return { type: body.type, requestId: body.requestId, message: '' }
  }
  const message = typeof body.message === 'string' ? body.message.trim() : ''
  if (message.length < 10 || message.length > 1_000) throw new AccountRequestError(400, 'support_invalid_message')
  return { type: body.type, requestId: body.requestId, message }
}

export async function createSupportRequest({ database, uid, authTime, body, now = Date.now() }) {
  const input = parseSupportRequest(body, authTime, now)
  const key = createHash('sha256').update(input.type === 'account_deletion' ? `${uid}:account_deletion` : `${uid}:${input.requestId}`).digest('hex')
  const reference = key.slice(0, 10).toUpperCase()
  const fingerprint = createHash('sha256').update(JSON.stringify([input.type, input.message])).digest('hex')
  const inbox = database.ref('supportRequests')
  const reservation = database.ref(`supportRequestReceipts/${key}`)
  let receipt = (await reservation.get()).val()
  if (!receipt) {
    const allowance = await consumeFixedWindowLimit({
      database, path: `serverUsage/support/${uid}`, now, windowMs: 24 * 60 * 60 * 1_000, maxRequests: 6,
    })
    if (!allowance.allowed) throw new AccountRequestError(429, 'support_rate_limited')
    const recordId = inbox.push().key
    // Reserve a sortable server-generated key so a retry after a write failure uses the same record.
    const result = await reservation.transaction((current) => current ? undefined : { recordId, fingerprint, createdAt: now })
    receipt = result.snapshot.val()
  }
  if (receipt?.fingerprint !== fingerprint || !supportRecordId.test(receipt.recordId)) throw new AccountRequestError(409, 'support_request_conflict')

  const result = await inbox.child(receipt.recordId).transaction((current) => {
    if (current) return undefined
    return { uid, type: input.type, message: input.message, createdAt: receipt.createdAt, reference, status: 'received' }
  })
  const previous = result.snapshot.val()
  if (previous?.uid !== uid || previous.type !== input.type || previous.message !== input.message) {
    throw new AccountRequestError(409, 'support_request_conflict')
  }
  return { reference, alreadyReceived: !result.committed }
}

export async function listSupportRequests({ database, uid }) {
  await assertSupportAdmin(database, uid)
  const rows = []
  const snapshot = await database.ref('supportRequests').orderByKey().limitToLast(50).get()
  snapshot.forEach((child) => {
    const item = child.val()
    if (item && supportTypes.has(item.type)) rows.push({
      id: child.key, reference: item.reference, uid: item.uid,
      type: item.type, message: item.message, status: item.status, createdAt: item.createdAt,
    })
  })
  return rows.reverse()
}

export async function acknowledgeSupportRequest({ database, uid, id, now = Date.now() }) {
  await assertSupportAdmin(database, uid)
  if (typeof id !== 'string' || !supportRecordId.test(id)) throw new AccountRequestError(400, 'support_invalid_request')
  // An uncached transaction can start at null and retry with the current server value.
  const result = await database.ref(`supportRequests/${id}`).transaction((item) => (
    item?.status === 'received' ? { ...item, status: 'reviewed', reviewedAt: now, reviewedBy: uid } : item
  ))
  if (!result.snapshot.val()) throw new AccountRequestError(404, 'support_not_found')
  return { acknowledged: true }
}

export async function accountReviewHistory({ database, uid, direction }) {
  const field = direction === 'received' ? 'avaliado' : direction === 'given' ? 'cliente' : ''
  if (!field) throw new AccountRequestError(400, 'review_direction_invalid')
  const counterpart = field === 'cliente' ? 'avaliado' : 'cliente'
  const snapshot = await database.ref('avaliacoes').orderByChild(`${field}/id`).equalTo(uid).limitToLast(60).get()
  const items = []
  snapshot.forEach((child) => {
    const item = child.val()
    const rating = Number(item?.nota)
    if (item?.[field]?.id !== uid || !Number.isInteger(rating) || rating < 1 || rating > 5) return
    items.push({
      id: child.key, rating, name: String(item?.[counterpart]?.nome || '').slice(0, 80),
      comment: String(item.comentario || '').slice(0, 500), createdAt: Number(item.criadoEmServer || item.criadoEm || 0),
    })
  })
  return items.sort((a, b) => b.createdAt - a.createdAt)
}

export async function readAccountRequest(request) {
  if (Number(request.headers.get('content-length') || 0) > 12_000) throw new AccountRequestError(413, 'support_request_too_large')
  const reader = request.body?.getReader()
  if (!reader) throw new AccountRequestError(400, 'support_invalid_request')
  const decoder = new TextDecoder()
  let length = 0
  let text = ''
  try {
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
      length += chunk.value.byteLength
      if (length > 12_000) {
        await reader.cancel().catch(() => {})
        throw new AccountRequestError(413, 'support_request_too_large')
      }
      text += decoder.decode(chunk.value, { stream: true })
    }
    text += decoder.decode()
  } finally { reader.releaseLock() }
  try { return JSON.parse(text) } catch { throw new AccountRequestError(400, 'support_invalid_request') }
}
