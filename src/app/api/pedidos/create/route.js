import crypto from 'crypto'
import { NextResponse } from 'next/server'
import { getAuthenticatedUid, getCommercialDatabase, safeText } from '@/lib/commercialServer'
import { createPublicationStamp } from '@/lib/pedidoPublication'
import { buildPublicRequest } from '@/lib/publicRequests'
import { NEGOTIATION_VERSION } from '@/lib/attendancePricing'
import { WORK_REQUEST_MESSAGES } from '@/lib/professionalAvailability'
import { resolveServiceLocation } from '@/lib/professionalAvailabilityServer'
import { publicOrderPosition } from '@/lib/serviceGeography'
import { classifyOrderWork, WORK_MODALITY_MESSAGES } from '@/lib/workModalities'
import { getCategoryById } from '@/constants/categories'
import {
  canCreateClientOrder,
  getClientSubscriptionStatus,
  isTerminalOrderStatus,
  validateNormalClientOrderRequest,
} from '@/lib/subscriptions'
import { defaultClientSubscription } from '@/lib/subscriptionServer'
import { getStagingHomologationAccess, STAGING_HOMOLOGATION_SOURCE } from '@/lib/stagingHomologationAccess'

export const runtime = 'nodejs'

const headers = { 'Cache-Control': 'private, no-store' }
const LOCK_TTL_MS = 30_000

function limitedText(value, maxLength) {
  return String(value || '').trim().slice(0, maxLength)
}

function safeNumber(value) {
  const number = Number(value)
  return Number.isFinite(number) ? number : null
}

function orderPayload({ input, id, uid, name, now, local, routing }) {
  const titulo = limitedText(input?.titulo || '(sem título)', 100) || '(sem título)'
  const descricao = limitedText(input?.descricao, 500)
  return {
    id,
    tipo: limitedText(input?.tipo || 'pedido', 80).toLowerCase(),
    modoPedido: routing.mode,
    titulo,
    descricao,
    destino: limitedText(input?.destino, 160),
    forma: limitedText(input?.forma, 80).toLowerCase(),
    valor: safeNumber(input?.valor),
    categoriaId: routing.category.id,
    categoriaLabel: routing.category.label,
    status: 'aberto',
    atendimento: { negociacao: { versao: NEGOTIATION_VERSION, revisao: 0 } },
    local,
    criador: { id: uid, nome: limitedText(name || 'Cliente', 80) || 'Cliente' },
    urgencia: limitedText(input?.urgencia || 'normal', 100).toLowerCase(),
    emergencia: input?.emergencia === true,
    destaque: false,
    prioridade: limitedText(input?.prioridade || 'normal', 100).toLowerCase(),
    boost: null,
    criadoEm: now,
    atualizadoEm: now,
    criadoEmServer: now,
    atualizadoEmServer: now,
  }
}

async function acquireLock(database, uid, requestId, now) {
  const lockRef = database.ref(`clientOrderCreationLocks/${uid}`)
  const result = await lockRef.transaction((current) => {
    if (current?.status === 'processing' && Number(current.createdAt || 0) > now - LOCK_TTL_MS) return undefined
    return { requestId, status: 'processing', createdAt: now, updatedAt: now }
  })
  if (!result.committed || result.snapshot.val()?.requestId !== requestId) {
    const error = new Error('order_creation_in_progress')
    error.status = 409
    throw error
  }
  return lockRef
}

export async function POST(request) {
  const requestId = crypto.randomUUID()
  let lockRef = null
  try {
    const uid = await getAuthenticatedUid(request)
    const body = await request.json().catch(() => ({}))
    const inputValidation = validateNormalClientOrderRequest(body)
    if (!inputValidation.allowed) {
      return NextResponse.json({
        ok: false,
        error: inputValidation.reason,
        reason: inputValidation.reason,
        message: 'Contratações diretas e agendamentos devem usar o fluxo protegido de contratação.',
      }, { status: 400, headers })
    }
    const input = body?.order || {}
    const category = getCategoryById(limitedText(input.categoriaId, 100)) || getCategoryById('servicos_gerais')
    const routing = classifyOrderWork({
      categoriaId: category.id,
      modoPedido: input.modoPedido,
      titulo: limitedText(input.titulo, 100),
      descricao: limitedText(input.descricao, 500),
    })
    if (routing.requiresQualification) {
      const reason = 'work_qualification_unavailable'
      return NextResponse.json({ ok: false, error: reason, message: WORK_MODALITY_MESSAGES[reason] }, { status: 409, headers })
    }
    const database = getCommercialDatabase()
    const selectedLocation = Object.hasOwn(input, 'serviceLocation')
    const local = selectedLocation ? await resolveServiceLocation(database, uid, input.serviceLocation) : publicOrderPosition(input)
    if (selectedLocation && !local) {
      return NextResponse.json({ ok: false, error: 'work_address_required', message: WORK_REQUEST_MESSAGES.work_address_required }, { status: 400, headers })
    }
    const now = Date.now()
    lockRef = await acquireLock(database, uid, requestId, now)

    const homologation = await getStagingHomologationAccess(database, uid)
    const [accountSnapshot, ordersSnapshot, homologationOrders] = await Promise.all([
      database.ref(`users/${uid}`).get(),
      homologation.allowed ? null : database.ref('pedidos').orderByChild('criador/id').equalTo(uid).get(),
      homologation.staging && !homologation.allowed ? database.ref(`stagingHomologationOrders/${uid}`).get() : null,
    ])
    const account = accountSnapshot.val() || {}
    // Keep test orders out of first-free eligibility even after access is removed.
    const testOrders = homologationOrders?.val() || {}
    const orders = Object.entries(ordersSnapshot?.val() || {})
      .filter(([orderId, order]) => order && testOrders[orderId] !== true)
      .map(([, order]) => order)
    const hasOpenOrder = orders.some((order) => !isTerminalOrderStatus(order?.status))
    const access = homologation.allowed ? { allowed: true, reason: STAGING_HOMOLOGATION_SOURCE } : canCreateClientOrder(account, {
      now,
      hasExistingOrder: orders.length > 0,
      hasOpenOrder,
    })
    if (!access.allowed) {
      await database.ref().update({
        [`users/${uid}/clientFreeOrderUsed`]: true,
        [`users/${uid}/subscriptions/client`]: defaultClientSubscription(account?.subscriptions?.client || {}),
        [`clientOrderCreationLocks/${uid}`]: {
          requestId,
          status: 'denied',
          reason: access.reason,
          updatedAt: Date.now(),
        },
      })
      const status = access.reason === 'free_order_in_progress' ? 409 : 402
      return NextResponse.json({
        ok: false,
        error: access.reason,
        reason: access.reason,
        message: access.reason === 'free_order_in_progress'
          ? 'Seu primeiro pedido ainda está aberto. Finalize-o antes de criar outro sem assinatura.'
          : 'Seu primeiro pedido grátis já foi utilizado. Assine o plano trimestral para continuar criando pedidos.',
        subscription: access.subscription,
      }, { status, headers })
    }

    const id = database.ref('pedidos').push().key
    const name = safeText(account?.profile?.nome || account?.nome || account?.displayName || 'Cliente')
    const payload = orderPayload({ input, id, uid, name, now, local, routing })
    const publication = buildPublicRequest(payload)
    const stamp = createPublicationStamp({ pedido: payload, pedidoId: id, now })
    payload.publicacao = stamp

    const commercialUpdate = homologation.allowed
      ? { [`stagingHomologationOrders/${uid}/${id}`]: true }
      : {
          [`users/${uid}/clientFreeOrderUsed`]: true,
          [`users/${uid}/subscriptions/client`]: defaultClientSubscription(account?.subscriptions?.client || {}),
        }
    const updates = {
      [`pedidos/${id}`]: payload,
      [`publicRequests/${id}`]: publication,
      ...commercialUpdate,
      [`clientOrderCreationLocks/${uid}`]: {
        requestId,
        status: 'completed',
        pedidoId: id,
        accessReason: access.reason,
        updatedAt: now,
      },
    }
    await database.ref().update(updates)

    return NextResponse.json({
      ok: true,
      order: payload,
      accessReason: access.reason,
      subscription: getClientSubscriptionStatus(homologation.allowed ? account : { ...account, clientFreeOrderUsed: true }),
    }, { headers })
  } catch (error) {
    if (lockRef) {
      await lockRef.set({ requestId, status: 'failed', reason: error?.message || 'unknown', updatedAt: Date.now() }).catch(() => {})
    }
    return NextResponse.json({
      ok: false,
      error: error?.message || 'order_creation_failed',
    }, { status: error?.status || 500, headers })
  }
}
