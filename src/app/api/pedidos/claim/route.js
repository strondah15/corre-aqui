import { NextResponse } from 'next/server'
import { getFirebaseAdminAuth, getFirebaseAdminDatabase, isFirebaseAdminConfigured } from '@/lib/firebaseAdmin'
import { buildPublicRequest } from '@/lib/publicRequests'
import { assessAuthoritativeClaim, buildAuthoritativeClaimTransactionValue } from '@/lib/pedidoPublication'
import { ensureProfessionalFeatureAccess } from '@/lib/subscriptionServer'
import { acceptsImmediateWork } from '@/lib/accountPreferences'
import { WORK_REQUEST_MESSAGES } from '@/lib/professionalAvailability'
import { professionalCoverageArea, readProfessionalWorkPreferences } from '@/lib/professionalAvailabilityServer'
import { assessPublicOrderWorkArea, publicOrderPosition } from '@/lib/serviceGeography'
import { getPublicCategoryIdsForMode } from '@/lib/publicWorkProfile'
import { resolveLegacyAccountState } from '@/lib/legacyAccountState'
import { openOrderWorkBlock, WORK_MODALITY_MESSAGES } from '@/lib/workModalities'

export const runtime = 'nodejs'

function jsonError(error, status, reason = '') {
  return NextResponse.json({ ok: false, error, ...(reason ? { reason } : {}) }, { status })
}

function pedidoIdFrom(value) {
  const pedidoId = String(value || '').trim()
  return /^[A-Za-z0-9_-]{1,128}$/.test(pedidoId) ? pedidoId : ''
}

function displayName(account, decoded) {
  return String(account?.profile?.nome || account?.nome || account?.displayName || decoded?.name || 'Profissional').trim().slice(0, 80) || 'Profissional'
}

function claimError(reason) {
  if (WORK_MODALITY_MESSAGES[reason]) return WORK_MODALITY_MESSAGES[reason]
  if (WORK_REQUEST_MESSAGES[reason]) return WORK_REQUEST_MESSAGES[reason]
  if (reason === 'already_accepted') return 'Esse pedido já foi aceito por outro profissional.'
  if (reason === 'own_request') return 'Você não pode aceitar o próprio pedido.'
  if (reason === 'status_not_open') return 'Esse pedido não está mais aberto.'
  if (reason === 'publication_missing') return 'A publicação pública desse pedido não foi encontrada.'
  if (reason === 'publication_invalid') return 'A publicação pública desse pedido é inválida.'
  if (reason === 'private_request_missing') return 'O pedido privado não foi encontrado.'
  if (reason === 'creator_mismatch') return 'A identidade do criador do pedido é inconsistente.'
  if (reason === 'claim_conflict') return 'O pedido mudou durante a tentativa de aceite.'
  return 'Esse pedido não está disponível para aceite.'
}

function buildClaimDiagnostic({ assessment, pedido, publicRequest, privateRequest } = {}) {
  const privateCreatorId = String(pedido?.criador?.id || pedido?.criador?.uid || '').trim()
  const publicCreatorId = String(publicRequest?.criador?.id || publicRequest?.criador?.uid || '').trim()
  const marker = assessment?.publicationMarker || {}
  const publicationMarkerValid = marker.exists === true &&
    marker.pedidoIdMatches === true &&
    marker.creatorMatches === true &&
    marker.originMatches === true &&
    marker.versionMatches === true

  return {
    ...assessment,
    publicRequestExists: !!publicRequest && typeof publicRequest === 'object',
    privatePedidoExists: !!pedido && typeof pedido === 'object',
    privateRequestExists: !!privateRequest && typeof privateRequest === 'object',
    publicStatus: String(publicRequest?.status || ''),
    privateStatus: String(pedido?.status || ''),
    creatorIdMatches: !!privateCreatorId && !!publicCreatorId && privateCreatorId === publicCreatorId,
    publicationMarkerExists: marker.exists === true,
    publicationMarkerValid,
    publicRequestIdMatchesPath: !!publicRequest && String(publicRequest?.id || '').trim() === String(assessment?.pedidoId || ''),
    privatePedidoIdMatchesPath: !!pedido && String(pedido?.id || '').trim() === String(assessment?.pedidoId || ''),
    privateRequestIdMatchesPath: !!privateRequest && String(privateRequest?.id || privateRequest?.requestId || '').trim() === String(assessment?.pedidoId || ''),
    reason: assessment?.abortReason || '',
  }
}

export async function POST(request) {
  let lastDiagnostic = null
  try {
    if (!isFirebaseAdminConfigured()) return jsonError('Serviço de autorização indisponível.', 503)

    const authorization = request.headers.get('authorization') || ''
    const idToken = authorization.startsWith('Bearer ') ? authorization.slice(7).trim() : ''
    if (!idToken) return jsonError('Autenticação necessária.', 401)

    let decoded
    try {
      decoded = await getFirebaseAdminAuth().verifyIdToken(idToken, true)
    } catch {
      return jsonError('Sessão expirada.', 401)
    }

    const body = await request.json().catch(() => ({}))
    const pedidoId = pedidoIdFrom(body?.pedidoId)
    if (!pedidoId) return jsonError('Pedido inválido.', 400)

    const uid = String(decoded.uid || '')
    const database = getFirebaseAdminDatabase()
    try {
      await ensureProfessionalFeatureAccess(database, uid)
    } catch (subscriptionError) {
      return jsonError('Assine o plano trimestral para aceitar novos pedidos.', subscriptionError?.status || 402, 'professional_subscription_required')
    }
    const [pedidoSnapshot, publicSnapshot, privateRequestSnapshot, accountSnapshot, workPreferences, profileSnapshot] = await Promise.all([
      database.ref('pedidos/' + pedidoId).get(),
      database.ref('publicRequests/' + pedidoId).get(),
      database.ref('privateRequests/' + pedidoId).get(),
      database.ref('users/' + uid).get(),
      readProfessionalWorkPreferences(database, uid),
      database.ref('publicProfiles/' + uid).get(),
    ])
    const account = accountSnapshot.val() || {}
    const profile = profileSnapshot.val() || {}
    if (!acceptsImmediateWork(account)) {
      return jsonError('Novos atendimentos estão pausados. Retome a disponibilidade em Configurações.', 409, 'professional_work_paused')
    }
    const pedido = pedidoSnapshot.val()
    const publicRequest = publicSnapshot.val()
    const privateRequest = privateRequestSnapshot.val()
    lastDiagnostic = buildClaimDiagnostic({
      assessment: assessAuthoritativeClaim({ pedido, pedidoId, actorUid: uid, publicRequest }),
      pedido,
      publicRequest,
      privateRequest,
    })
    if (lastDiagnostic.abortReason) {
      return jsonError(claimError(lastDiagnostic.abortReason), 409, lastDiagnostic.abortReason)
    }
    const provider = {
      ...resolveLegacyAccountState({ uid, sources: [account, profile] }),
      professionalCategories: getPublicCategoryIdsForMode(profile, 'profissional', account),
    }
    const workReason = openOrderWorkBlock(pedido, provider)
    if (workReason) return jsonError(claimError(workReason), 409, workReason)
    const area = professionalCoverageArea(workPreferences)
    const areaReason = assessPublicOrderWorkArea(area, publicOrderPosition(pedido))
    if (areaReason) return jsonError(claimError(areaReason), 409, areaReason)

    const now = Date.now()
    const actorName = displayName(account, decoded)
    const result = await database.ref('pedidos/' + pedidoId).transaction((current) => {
      if (current && (openOrderWorkBlock(current, provider) || assessPublicOrderWorkArea(area, publicOrderPosition(current)))) return undefined
      return buildAuthoritativeClaimTransactionValue({
        pedido: current,
        pedidoId,
        actorUid: uid,
        actorName,
        actorLocation: body?.local,
        now,
      })
    })
    const claimedPedido = result.snapshot.val()
    if (!result.committed || !claimedPedido || typeof claimedPedido !== 'object') {
      lastDiagnostic = buildClaimDiagnostic({
        assessment: assessAuthoritativeClaim({
          pedido: claimedPedido,
          pedidoId,
          actorUid: uid,
          publicRequest,
        }),
        pedido: claimedPedido,
        publicRequest,
        privateRequest,
      })
      if (!lastDiagnostic.abortReason) {
        const reason = openOrderWorkBlock(claimedPedido, provider)
          || assessPublicOrderWorkArea(area, publicOrderPosition(claimedPedido)) || 'claim_conflict'
        lastDiagnostic.abortReason = reason
        lastDiagnostic.reason = reason
      }
      return jsonError(claimError(lastDiagnostic.abortReason), 409, lastDiagnostic.abortReason)
    }

    await database.ref('publicRequests/' + pedidoId).set(buildPublicRequest({ ...claimedPedido, id: pedidoId }))
    return NextResponse.json({ ok: true, reason: 'success', pedido: claimedPedido })
  } catch (error) {
    return jsonError(error?.message || 'Não foi possível aceitar este pedido.', error?.status || 500, 'other_reason')
  }
}
