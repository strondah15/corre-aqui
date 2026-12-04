import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { registerHooks } from 'node:module'
import { commercialAuditKey } from '../src/lib/commercialAuditKey.js'
import {
  buildMercadoPagoSignatureDiagnostic,
  verifyMercadoPagoHmacSignature,
} from '../src/lib/mercadoPagoWebhookSignature.js'
import {
  subscriptionKindFromProduct,
  verifyAuthoritativeSubscriptionReturn,
} from '../src/lib/subscriptionReturn.js'
import {
  CLIENT_ANNUAL_PRICE_CENTS,
  CLIENT_ANNUAL_PRODUCT_ID,
  PROFESSIONAL_ANNUAL_PRICE_CENTS,
  PROFESSIONAL_ANNUAL_PRODUCT_ID,
  addCalendarMonths,
  canCreateClientDirectRequest,
  canReusePendingSubscriptionCheckout,
  canCreateClientOrder,
  getClientSubscriptionStatus,
  getProfessionalSubscriptionStatus,
  isSubscriptionSessionCurrent,
  validateNormalClientOrderRequest,
} from '../src/lib/subscriptions.js'

const now = Date.UTC(2026, 7, 30, 12)

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('@/')) {
      return {
        shortCircuit: true,
        url: new URL(`../src/${specifier.slice(2)}.js`, import.meta.url).href,
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  processApprovedCommercialPayment,
  referenceKey,
} = await import('../src/lib/commercialServer.js')

const webhookSecurityRouteSource = await readFile(new URL('../src/app/api/mercado-pago/webhook/route.js', import.meta.url), 'utf8')
const webhookSecret = 'test-only-webhook-secret'
const webhookRequestId = 'request-test-123'
const webhookTimestamp = '1704908010'
function signedWebhookHeaders(dataId, signatureOverride = '') {
  const manifest = `id:${dataId};request-id:${webhookRequestId};ts:${webhookTimestamp};`
  const signature = signatureOverride || crypto.createHmac('sha256', webhookSecret).update(manifest).digest('hex')
  return new Headers({
    'x-request-id': webhookRequestId,
    'x-signature': `ts=${webhookTimestamp},v1=${signature}`,
  })
}

function cloneValue(value) {
  return value === undefined ? undefined : structuredClone(value)
}

function createMemoryDatabase(initial = {}) {
  const state = cloneValue(initial)
  const pathParts = (path = '') => String(path).split('/').filter(Boolean)

  const read = (path = '') => {
    let current = state
    for (const part of pathParts(path)) {
      if (!current || typeof current !== 'object' || !(part in current)) return null
      current = current[part]
    }
    return cloneValue(current)
  }

  const write = (path, value) => {
    const parts = pathParts(path)
    if (!parts.length) throw new Error('memory_database_root_write_not_supported')
    let current = state
    for (const part of parts.slice(0, -1)) {
      if (!current[part] || typeof current[part] !== 'object') current[part] = {}
      current = current[part]
    }
    const key = parts.at(-1)
    if (value == null) delete current[key]
    else current[key] = cloneValue(value)
  }

  const snapshot = (value) => ({ val: () => cloneValue(value) })

  return {
    ref(path = '') {
      const basePath = pathParts(path).join('/')
      return {
        async get() {
          return snapshot(read(basePath))
        },
        async set(value) {
          write(basePath, value)
        },
        async update(values) {
          for (const [relativePath, value] of Object.entries(values || {})) {
            write([basePath, relativePath].filter(Boolean).join('/'), value)
          }
        },
        async transaction(updater) {
          const current = read(basePath)
          const next = updater(cloneValue(current))
          if (next === undefined) {
            return { committed: false, snapshot: snapshot(current) }
          }
          write(basePath, next)
          return { committed: true, snapshot: snapshot(next) }
        },
      }
    },
    read,
    remove(path) {
      write(path, null)
    },
  }
}

function commercialPaymentScenario({
  attemptId = 'attempt-client',
  userId = 'user-a',
  productId = CLIENT_ANNUAL_PRODUCT_ID,
  referenceUserId = userId,
  referenceProductId = productId,
  targetId = userId,
  referenceTargetId = targetId,
  paymentId = 'payment-client',
  status = 'approved',
  amountInCents = productId === PROFESSIONAL_ANNUAL_PRODUCT_ID
    ? PROFESSIONAL_ANNUAL_PRICE_CENTS
    : CLIENT_ANNUAL_PRICE_CENTS,
  currency = 'BRL',
  initial = {},
} = {}) {
  const externalReference = [
    referenceProductId,
    referenceUserId,
    referenceTargetId,
    attemptId,
    'nonce1234567890',
  ].join(':')
  const attempt = {
    id: attemptId,
    userId,
    productId,
    targetId,
    externalReference,
    amountInCents,
    currency: 'BRL',
    status: 'checkout_created',
  }
  const database = createMemoryDatabase({
    ...cloneValue(initial),
    commercialCheckoutAttempts: {
      ...(cloneValue(initial?.commercialCheckoutAttempts) || {}),
      [attemptId]: attempt,
    },
  })
  return {
    attempt,
    database,
    payment: {
      id: paymentId,
      status,
      external_reference: externalReference,
      transaction_amount: amountInCents / 100,
      currency_id: currency,
    },
  }
}

async function withFixedNow(timestamp, callback) {
  const originalNow = Date.now
  Date.now = () => timestamp
  try {
    return await callback()
  } finally {
    Date.now = originalNow
  }
}

const validWebhookDataId = '123456789'
const validWebhookSignature = verifyMercadoPagoHmacSignature({
  secret: webhookSecret,
  dataId: validWebhookDataId,
  headers: signedWebhookHeaders(validWebhookDataId),
})
assert.equal(validWebhookSignature.ok, true, 'data.id autoritativo da query valida a assinatura')
assert.equal(validWebhookSignature.paymentId, validWebhookDataId)

const validWebhookHash = signedWebhookHeaders(validWebhookDataId).get('x-signature').split('v1=')[1]
const normalizedSignatureParts = verifyMercadoPagoHmacSignature({
  secret: webhookSecret,
  dataId: validWebhookDataId,
  headers: new Headers({
    'x-request-id': webhookRequestId,
    'x-signature': ` V1 = ${validWebhookHash} , TS = ${webhookTimestamp} `,
  }),
})
assert.equal(normalizedSignatureParts.ok, true, 'parser normaliza caixa e espacos dos componentes ts/v1')
assert.equal(normalizedSignatureParts.paymentId, validWebhookDataId)

const legacyWebhookResource = 'https://api.mercadopago.com/v1/payments/123456'
const invalidWebhookAuditEventId = `webhook_received_${legacyWebhookResource}`
assert.match(
  invalidWebhookAuditEventId,
  /[.#$[\]\/]/,
  'resource URL reproduz o identificador invalido recebido pelo audit do webhook',
)
const safeWebhookAuditKey = commercialAuditKey(invalidWebhookAuditEventId)
assert.doesNotMatch(
  safeWebhookAuditKey,
  /[.#$[\]\/]/,
  'chave derivada do resource nao contem caracteres proibidos pelo RTDB',
)
assert.equal(
  commercialAuditKey(invalidWebhookAuditEventId),
  safeWebhookAuditKey,
  'mesmo evento preserva uma chave deterministica para o audit',
)
assert.notEqual(
  commercialAuditKey('webhook_received_https://api.mercadopago.com/v1/payments/123457'),
  safeWebhookAuditKey,
  'resources diferentes nao colidem na chave do audit',
)
assert.equal(
  commercialAuditKey('checkout_created_firebase-push-key'),
  'checkout_created_firebase-push-key',
  'event IDs internos ja validos permanecem inalterados',
)

const mismatchedBodyRequest = new Request(`https://preview.example/api/mercado-pago/webhook?data.id=${validWebhookDataId}`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ data: { id: 'body-id-forjado' } }),
})
const mismatchedBody = await mismatchedBodyRequest.clone().json()
const authoritativeQueryDataId = new URL(mismatchedBodyRequest.url).searchParams.get('data.id')
const mismatchedBodySignature = verifyMercadoPagoHmacSignature({
  secret: webhookSecret,
  dataId: authoritativeQueryDataId,
  headers: signedWebhookHeaders(authoritativeQueryDataId),
})
assert.notEqual(mismatchedBody.data.id, authoritativeQueryDataId)
assert.equal(mismatchedBodySignature.ok, true, 'ID divergente do body nao substitui o data.id assinado da query')
assert.equal(mismatchedBodySignature.paymentId, authoritativeQueryDataId)

assert.deepEqual(
  verifyMercadoPagoHmacSignature({
    secret: webhookSecret,
    dataId: '',
    headers: signedWebhookHeaders(validWebhookDataId),
  }),
  { ok: false, reason: 'missing_signature_data_id' },
  'query data.id ausente falha fechado',
)
assert.equal(
  verifyMercadoPagoHmacSignature({
    secret: webhookSecret,
    dataId: validWebhookDataId,
    headers: signedWebhookHeaders(validWebhookDataId, '0'.repeat(64)),
  }).reason,
  'signature_mismatch',
  'assinatura incorreta e rejeitada',
)
assert.equal(
  verifyMercadoPagoHmacSignature({
    secret: webhookSecret,
    dataId: validWebhookDataId,
    headers: new Headers(),
  }).reason,
  'missing_signature_headers',
  'headers obrigatorios ausentes sao rejeitados',
)

const diagnosticSecretMarkers = {
  requestId: 'request-id-must-not-be-logged',
  signature: 'signature-must-not-be-logged',
  queryDataId: 'QUERY-ID-MUST-NOT-BE-LOGGED',
}
const safeSignatureDiagnostic = buildMercadoPagoSignatureDiagnostic({
  reason: 'signature_mismatch',
  headers: new Headers({
    'x-request-id': diagnosticSecretMarkers.requestId,
    'x-signature': `ts=${webhookTimestamp},v1=${diagnosticSecretMarkers.signature}`,
  }),
  queryDataId: diagnosticSecretMarkers.queryDataId,
  body: {
    type: 'payment',
    live_mode: false,
    data: { id: diagnosticSecretMarkers.queryDataId },
  },
})
assert.deepEqual(safeSignatureDiagnostic, {
  event: 'mercado_pago_webhook_signature_rejected',
  reason: 'signature_mismatch',
  hasSignatureHeader: true,
  hasRequestIdHeader: true,
  hasQueryDataId: true,
  hasTimestamp: true,
  hasV1: true,
  hasLegacyIdQuery: false,
  hasLegacyTopicQuery: false,
  hasBodyDataId: true,
  hasBodyResource: false,
  canCompareQueryAndBodyDataId: true,
  queryDataIdMatchesBodyDataId: true,
  queryDataIdNeedsLowercase: true,
  isPaymentNotification: true,
  isTestNotification: true,
  looksLegacyIpn: false,
})
const serializedSignatureDiagnostic = JSON.stringify(safeSignatureDiagnostic)
for (const sensitiveValue of Object.values(diagnosticSecretMarkers)) {
  assert.doesNotMatch(
    serializedSignatureDiagnostic,
    new RegExp(sensitiveValue),
    'diagnostico nao inclui valores de headers ou identificadores',
  )
}

const legacySignatureDiagnostic = buildMercadoPagoSignatureDiagnostic({
  reason: 'missing_signature_data_id',
  headers: new Headers(),
  queryDataId: '',
  legacyQueryId: 'legacy-id-must-not-be-logged',
  legacyQueryTopic: 'payment',
  body: { resource: 'resource-url-must-not-be-logged' },
})
assert.equal(legacySignatureDiagnostic.looksLegacyIpn, true, 'formato legado/IPN e identificado sem expor valores')
assert.equal(legacySignatureDiagnostic.hasLegacyIdQuery, true)
assert.equal(legacySignatureDiagnostic.hasLegacyTopicQuery, true)
assert.equal(legacySignatureDiagnostic.hasBodyResource, true)
assert.doesNotMatch(JSON.stringify(legacySignatureDiagnostic), /must-not-be-logged/)

const webhookConfigurationGuardAt = webhookSecurityRouteSource.indexOf('mercado_pago_webhook_unavailable')
const webhookSignatureGuardAt = webhookSecurityRouteSource.indexOf('if (!signature.ok)')
const webhookBodyParseAt = webhookSecurityRouteSource.indexOf('body = rawBody ? JSON.parse(rawBody) : {}')
const webhookDatabaseAt = webhookSecurityRouteSource.indexOf('const database = getCommercialDatabase()')
const webhookAuditAt = webhookSecurityRouteSource.indexOf('await writeCommercialAudit(database')
assert.ok(webhookConfigurationGuardAt >= 0, 'webhook bloqueia quando credenciais server-side estao ausentes')
assert.match(webhookSecurityRouteSource, /mercado_pago_webhook_unavailable[\s\S]{0,180}status:\s*503/, 'webhook indisponivel pede retry em vez de confirmar descarte')
assert.ok(
  webhookSignatureGuardAt >= 0
    && webhookBodyParseAt > webhookSignatureGuardAt
    && webhookDatabaseAt > webhookBodyParseAt
    && webhookAuditAt > webhookDatabaseAt,
  'webhook autentica antes de interpretar e persistir o evento',
)
const rejectedSignatureBlock = webhookSecurityRouteSource.slice(webhookSignatureGuardAt, webhookBodyParseAt)
assert.doesNotMatch(rejectedSignatureBlock, /getCommercialDatabase|writeCommercialAudit/, 'assinatura invalida nao toca a RTDB')
assert.match(webhookSecurityRouteSource, /readMercadoPagoResource\('\/v1\/payments', signature\.paymentId, signal\)/, 'consulta do pagamento usa o ID autenticado da query')

const paymentNow = Date.UTC(2026, 9, 3, 12)
const approvedClient = commercialPaymentScenario()
const approvedClientResult = await withFixedNow(paymentNow, () => processApprovedCommercialPayment({
  database: approvedClient.database,
  payment: approvedClient.payment,
}))
const activatedClientPlan = approvedClient.database.read('users/user-a/subscriptions/client')
assert.equal(approvedClientResult.ok, true, 'L: payment approved valido e processado')
assert.equal(approvedClientResult.activated, true, 'L: payment approved valido ativa assinatura')
assert.equal(activatedClientPlan.status, 'active')
assert.equal(activatedClientPlan.plan, 'annual')
assert.equal(activatedClientPlan.paymentId, approvedClient.payment.id)
assert.equal(activatedClientPlan.expiresAt, addCalendarMonths(paymentNow, 12))
assert.equal(
  approvedClient.database.read('users/user-a/subscriptions/professional'),
  null,
  'V: pagamento Cliente nao ativa Plano Profissional',
)

const firstClientExpiry = activatedClientPlan.expiresAt
approvedClient.database.remove(
  `processedPaymentEvents/${referenceKey(`${approvedClient.payment.id}:approved`)}`,
)
const repeatedClientResult = await withFixedNow(paymentNow + 1_000, () => processApprovedCommercialPayment({
  database: approvedClient.database,
  payment: approvedClient.payment,
}))
assert.equal(repeatedClientResult.duplicate, true, 'M: transaction da assinatura reconhece paymentId repetido')
assert.equal(
  approvedClient.database.read('users/user-a/subscriptions/client/expiresAt'),
  firstClientExpiry,
  'M: mesmo paymentId nao amplia expiresAt mesmo se o lock precisar ser refeito',
)

for (const status of ['pending', 'rejected', 'cancelled']) {
  const scenario = commercialPaymentScenario({
    attemptId: `attempt-${status}`,
    paymentId: `payment-${status}`,
    status,
  })
  const result = await withFixedNow(paymentNow, () => processApprovedCommercialPayment({
    database: scenario.database,
    payment: scenario.payment,
  }))
  assert.equal(result.activated, false, `${status} nao ativa assinatura`)
  assert.equal(result.reason, 'payment_not_approved')
  assert.equal(scenario.database.read('users/user-a/subscriptions/client'), null)
}

const invalidProduct = commercialPaymentScenario({
  attemptId: 'attempt-invalid-product',
  paymentId: 'payment-invalid-product',
  productId: 'UNKNOWN_PRODUCT',
  referenceProductId: 'UNKNOWN_PRODUCT',
})
const invalidProductResult = await withFixedNow(paymentNow, () => processApprovedCommercialPayment({
  database: invalidProduct.database,
  payment: invalidProduct.payment,
}))
assert.equal(invalidProductResult.reason, 'invalid_product', 'Q: produto fora do catalogo nao ativa')
assert.equal(invalidProduct.database.read('users/user-a/subscriptions'), null)

const invalidAmount = commercialPaymentScenario({
  attemptId: 'attempt-invalid-amount',
  paymentId: 'payment-invalid-amount',
  amountInCents: CLIENT_ANNUAL_PRICE_CENTS + 1,
})
const invalidAmountResult = await withFixedNow(paymentNow, () => processApprovedCommercialPayment({
  database: invalidAmount.database,
  payment: invalidAmount.payment,
}))
assert.equal(invalidAmountResult.reason, 'invalid_amount_or_currency', 'R: valor divergente nao ativa')
assert.equal(invalidAmount.database.read('users/user-a/subscriptions/client'), null)

const invalidCurrency = commercialPaymentScenario({
  attemptId: 'attempt-invalid-currency',
  paymentId: 'payment-invalid-currency',
  currency: 'USD',
})
const invalidCurrencyResult = await withFixedNow(paymentNow, () => processApprovedCommercialPayment({
  database: invalidCurrency.database,
  payment: invalidCurrency.payment,
}))
assert.equal(invalidCurrencyResult.reason, 'invalid_amount_or_currency', 'S: moeda divergente nao ativa')
assert.equal(invalidCurrency.database.read('users/user-a/subscriptions/client'), null)

const invalidReferenceResult = await withFixedNow(paymentNow, () => processApprovedCommercialPayment({
  database: createMemoryDatabase(),
  payment: {
    id: 'payment-invalid-reference',
    status: 'approved',
    external_reference: 'invalid',
    transaction_amount: CLIENT_ANNUAL_PRICE_CENTS / 100,
    currency_id: 'BRL',
  },
}))
assert.equal(invalidReferenceResult.reason, 'invalid_external_reference', 'T: external_reference invalida nao ativa')

const missingAttemptResult = await withFixedNow(paymentNow, () => processApprovedCommercialPayment({
  database: createMemoryDatabase(),
  payment: {
    id: 'payment-missing-attempt',
    status: 'approved',
    external_reference: `${CLIENT_ANNUAL_PRODUCT_ID}:user-a:user-a:missing-attempt:nonce`,
    transaction_amount: CLIENT_ANNUAL_PRICE_CENTS / 100,
    currency_id: 'BRL',
  },
}))
assert.equal(missingAttemptResult.reason, 'attempt_not_found', 'attempt inexistente nao ativa')

const incompatibleUid = commercialPaymentScenario({
  attemptId: 'attempt-incompatible-uid',
  paymentId: 'payment-incompatible-uid',
  userId: 'user-a',
  referenceUserId: 'user-b',
})
const incompatibleUidResult = await withFixedNow(paymentNow, () => processApprovedCommercialPayment({
  database: incompatibleUid.database,
  payment: incompatibleUid.payment,
}))
assert.equal(incompatibleUidResult.reason, 'attempt_identity_mismatch', 'U: UID incompatível nao ativa')
assert.equal(incompatibleUid.database.read('users/user-a/subscriptions/client'), null)
const incompatibleUidLockPath = `processedPaymentEvents/${referenceKey(`${incompatibleUid.payment.id}:approved`)}`
assert.equal(
  incompatibleUid.database.read(`${incompatibleUidLockPath}/status`),
  'ignored',
  'U: mismatch anterior a ativacao nao e marcado falsamente como processed',
)
const repeatedIncompatibleUidResult = await withFixedNow(paymentNow + 1_000, () => processApprovedCommercialPayment({
  database: incompatibleUid.database,
  payment: incompatibleUid.payment,
}))
assert.equal(repeatedIncompatibleUidResult.duplicate, true, 'U: repeticao nao contorna a guarda de identidade')
assert.equal(incompatibleUid.database.read('users/user-a/subscriptions/client'), null)
assert.equal(incompatibleUid.database.read('users/user-b/subscriptions/client'), null)

const inverseIncompatibleUid = commercialPaymentScenario({
  attemptId: 'attempt-inverse-incompatible-uid',
  paymentId: 'payment-inverse-incompatible-uid',
  userId: 'user-b',
  targetId: 'user-b',
  referenceUserId: 'user-a',
  referenceTargetId: 'user-a',
})
const inverseIncompatibleUidResult = await withFixedNow(paymentNow, () => processApprovedCommercialPayment({
  database: inverseIncompatibleUid.database,
  payment: inverseIncompatibleUid.payment,
}))
assert.equal(inverseIncompatibleUidResult.reason, 'attempt_identity_mismatch', 'U: attempt UID B nao ativa external_reference UID A')
assert.equal(inverseIncompatibleUid.database.read('users/user-a/subscriptions/client'), null)
assert.equal(inverseIncompatibleUid.database.read('users/user-b/subscriptions/client'), null)
assert.equal(
  inverseIncompatibleUid.database.read(
    `processedPaymentEvents/${referenceKey(`${inverseIncompatibleUid.payment.id}:approved`)}/status`,
  ),
  'ignored',
  'U: mismatch inverso tambem permanece fail-closed',
)

const incompatibleTarget = commercialPaymentScenario({
  attemptId: 'attempt-incompatible-target',
  paymentId: 'payment-incompatible-target',
  referenceTargetId: 'user-b',
})
const incompatibleTargetResult = await withFixedNow(paymentNow, () => processApprovedCommercialPayment({
  database: incompatibleTarget.database,
  payment: incompatibleTarget.payment,
}))
assert.equal(incompatibleTargetResult.reason, 'attempt_identity_mismatch', 'U: target incompatível nao ativa')
assert.equal(incompatibleTarget.database.read('users/user-a/subscriptions/client'), null)

const incompatibleAttemptId = commercialPaymentScenario({
  attemptId: 'attempt-incompatible-id',
  paymentId: 'payment-incompatible-attempt-id',
})
await incompatibleAttemptId.database.ref('commercialCheckoutAttempts/attempt-incompatible-id').update({
  id: 'different-attempt-id',
})
const incompatibleAttemptIdResult = await withFixedNow(paymentNow, () => processApprovedCommercialPayment({
  database: incompatibleAttemptId.database,
  payment: incompatibleAttemptId.payment,
}))
assert.equal(incompatibleAttemptIdResult.reason, 'attempt_identity_mismatch', 'U: attemptId incompatível nao ativa')
assert.equal(incompatibleAttemptId.database.read('users/user-a/subscriptions/client'), null)

const incompatibleProduct = commercialPaymentScenario({
  attemptId: 'attempt-incompatible-product',
  paymentId: 'payment-incompatible-product',
  productId: PROFESSIONAL_ANNUAL_PRODUCT_ID,
  referenceProductId: CLIENT_ANNUAL_PRODUCT_ID,
  amountInCents: PROFESSIONAL_ANNUAL_PRICE_CENTS,
})
const incompatibleProductResult = await withFixedNow(paymentNow, () => processApprovedCommercialPayment({
  database: incompatibleProduct.database,
  payment: incompatibleProduct.payment,
}))
assert.equal(incompatibleProductResult.reason, 'attempt_identity_mismatch', 'Q: produto incompatível com attempt nao ativa')
assert.equal(incompatibleProduct.database.read('users/user-a/subscriptions'), null)

const approvedProfessional = commercialPaymentScenario({
  attemptId: 'attempt-professional',
  paymentId: 'payment-professional',
  productId: PROFESSIONAL_ANNUAL_PRODUCT_ID,
})
const approvedProfessionalResult = await withFixedNow(paymentNow, () => processApprovedCommercialPayment({
  database: approvedProfessional.database,
  payment: approvedProfessional.payment,
}))
assert.equal(approvedProfessionalResult.activated, true, 'J/L: pagamento Profissional approved ativa')
assert.equal(
  approvedProfessional.database.read('users/user-a/subscriptions/professional/status'),
  'active',
)
assert.equal(
  approvedProfessional.database.read('users/user-a/subscriptions/client'),
  null,
  'W: pagamento Profissional nao ativa Plano Cliente',
)

const renewalBase = Date.UTC(2027, 9, 3, 12)
const earlyRenewal = commercialPaymentScenario({
  attemptId: 'attempt-early-renewal',
  paymentId: 'payment-early-renewal',
  initial: {
    users: {
      'user-a': {
        subscriptions: {
          client: {
            status: 'active',
            plan: 'annual',
            startedAt: paymentNow - 1_000,
            expiresAt: renewalBase,
            paymentId: 'previous-payment',
          },
        },
      },
    },
  },
})
const earlyRenewalResult = await withFixedNow(paymentNow, () => processApprovedCommercialPayment({
  database: earlyRenewal.database,
  payment: earlyRenewal.payment,
}))
assert.equal(earlyRenewalResult.activated, true)
assert.equal(
  earlyRenewal.database.read('users/user-a/subscriptions/client/expiresAt'),
  addCalendarMonths(renewalBase, 12),
  'X: renovacao antecipada soma do vencimento atual',
)

const pendingA = {
  uid: 'user-a',
  productId: 'CLIENT_ANNUAL',
  attemptId: 'attempt-a',
  createdAt: now - 1000,
}
assert.equal(canReusePendingSubscriptionCheckout(pendingA, 'user-a', now), true, 'mesmo UID pode retomar checkout')
assert.equal(canReusePendingSubscriptionCheckout(pendingA, 'user-b', now), false, 'UID B nao reutiliza checkout de A')
assert.equal(canReusePendingSubscriptionCheckout({ ...pendingA, uid: undefined }, 'user-a', now), false, 'pending legado sem UID falha fechado')
assert.equal(canReusePendingSubscriptionCheckout({ ...pendingA, attemptId: '' }, 'user-a', now), false, 'pending estruturalmente invalido falha fechado')
assert.equal(canReusePendingSubscriptionCheckout({ ...pendingA, productId: 'UNKNOWN' }, 'user-a', now), false, 'produto invalido nao restaura checkout')
assert.equal(canReusePendingSubscriptionCheckout({ ...pendingA, createdAt: now + 1 }, 'user-a', now), false, 'pending com data futura falha fechado')
assert.equal(canReusePendingSubscriptionCheckout({ ...pendingA, createdAt: now - (24 * 60 * 60 * 1000) - 1 }, 'user-a', now), false, 'pending expirado nao e reutilizado')
assert.equal(isSubscriptionSessionCurrent('user-a', 'user-b'), false, 'resposta async de A nao pertence a sessao B')
assert.equal(isSubscriptionSessionCurrent('user-a', ''), false, 'logout invalida operacao transitoria')

function statusResult(kind, plan, otherPlan = {}) {
  const otherKind = kind === 'client' ? 'professional' : 'client'
  return {
    subscriptions: {
      [kind]: plan,
      [otherKind]: otherPlan,
    },
  }
}

function testClock(initial = 0) {
  let current = initial
  return {
    now: () => current,
    wait: async (delay) => { current += delay },
  }
}

const checkoutCreatedAt = now - 5_000
let activeStatusReads = 0
const alreadyActiveReturn = await verifyAuthoritativeSubscriptionReturn({
  readStatus: async () => {
    activeStatusReads += 1
    return statusResult('client', { active: true, startedAt: now - 1_000, expiresAt: now + 31_536_000_000 })
  },
  expectedKind: 'client',
  checkoutCreatedAt,
  automatic: true,
})
assert.equal(alreadyActiveReturn.state, 'approved', 'approved + backend ativo confirma imediatamente')
assert.equal(activeStatusReads, 1, 'backend ja ativo exige uma unica consulta')

const delayedClock = testClock()
let delayedStatusReads = 0
const delayedReturn = await verifyAuthoritativeSubscriptionReturn({
  readStatus: async () => {
    delayedStatusReads += 1
    return statusResult(
      'professional',
      delayedStatusReads >= 3
        ? { active: true, startedAt: now, expiresAt: now + 31_536_000_000 }
        : { active: false },
      { active: true, startedAt: now, expiresAt: now + 31_536_000_000 },
    )
  },
  expectedKind: 'professional',
  checkoutCreatedAt,
  automatic: true,
  timeoutMs: 10_000,
  intervalMs: 1_000,
  requestTimeoutMs: 50,
  now: delayedClock.now,
  wait: delayedClock.wait,
})
assert.equal(delayedReturn.state, 'approved', 'webhook atrasado e reconhecido por polling autoritativo')
assert.equal(delayedStatusReads, 3, 'polling para quando o plano correto fica ativo')

const timeoutClock = testClock()
let timeoutStatusReads = 0
const timedOutReturn = await verifyAuthoritativeSubscriptionReturn({
  readStatus: async () => {
    timeoutStatusReads += 1
    return statusResult('client', { active: false })
  },
  expectedKind: 'client',
  checkoutCreatedAt,
  automatic: true,
  timeoutMs: 3_000,
  intervalMs: 1_000,
  requestTimeoutMs: 50,
  now: timeoutClock.now,
  wait: timeoutClock.wait,
})
assert.equal(timedOutReturn.state, 'pending', 'webhook nunca confirmado termina em estado recuperavel')
assert.equal(timedOutReturn.reason, 'confirmation_timeout')
assert.equal(timedOutReturn.timedOut, true)
assert.equal(timeoutStatusReads, 3, 'polling possui limite deterministico')

const networkErrorReturn = await verifyAuthoritativeSubscriptionReturn({
  readStatus: async () => { throw new Error('network unavailable') },
  expectedKind: 'client',
  checkoutCreatedAt,
})
assert.equal(networkErrorReturn.state, 'pending', 'erro de status sai do loading')
assert.equal(networkErrorReturn.reason, 'status_error')

const hangingStatusReturn = await verifyAuthoritativeSubscriptionReturn({
  readStatus: () => new Promise(() => {}),
  expectedKind: 'client',
  checkoutCreatedAt,
  requestTimeoutMs: 5,
})
assert.equal(hangingStatusReturn.state, 'pending', 'status pendurado nao deixa spinner infinito')
assert.equal(hangingStatusReturn.reason, 'status_timeout')

const recoveredAfterError = await verifyAuthoritativeSubscriptionReturn({
  readStatus: async () => statusResult('client', { active: true, startedAt: now, expiresAt: now + 31_536_000_000 }),
  expectedKind: 'client',
  checkoutCreatedAt,
})
assert.equal(recoveredAfterError.state, 'approved', 'verificar novamente consulta status e recupera depois de erro')

const refreshPending = { ...pendingA }
const refreshClock = testClock()
const beforeRefresh = await verifyAuthoritativeSubscriptionReturn({
  readStatus: async () => statusResult('client', { active: false }),
  expectedKind: 'client',
  checkoutCreatedAt,
  automatic: true,
  timeoutMs: 1_000,
  intervalMs: 500,
  requestTimeoutMs: 50,
  now: refreshClock.now,
  wait: refreshClock.wait,
})
assert.equal(beforeRefresh.state, 'pending')
assert.equal(canReusePendingSubscriptionCheckout(refreshPending, 'user-a', now), true, 'refresh preserva tentativa valida do mesmo UID')
const afterRefresh = await verifyAuthoritativeSubscriptionReturn({
  readStatus: async () => statusResult('client', { active: true, startedAt: now, expiresAt: now + 31_536_000_000 }),
  expectedKind: 'client',
  checkoutCreatedAt,
})
assert.equal(afterRefresh.state, 'approved', 'nova montagem pode confirmar tentativa preservada')

let obsoleteStatusReads = 0
const obsoleteReturn = await verifyAuthoritativeSubscriptionReturn({
  readStatus: async () => {
    obsoleteStatusReads += 1
    return statusResult('client', { active: true, startedAt: now, expiresAt: now + 31_536_000_000 })
  },
  expectedKind: 'client',
  checkoutCreatedAt,
  shouldContinue: () => false,
})
assert.equal(obsoleteReturn.state, 'cancelled', 'retorno duplicado obsoleto e cancelado')
assert.equal(obsoleteStatusReads, 0, 'execucao obsoleta nao consulta nem sobrescreve estado')

let switchedSessionReads = 0
const switchedSessionReturn = await verifyAuthoritativeSubscriptionReturn({
  readStatus: async () => {
    switchedSessionReads += 1
    return statusResult('client', { active: true, startedAt: now, expiresAt: now + 31_536_000_000 })
  },
  expectedKind: 'client',
  checkoutCreatedAt,
  shouldContinue: () => isSubscriptionSessionCurrent('user-a', 'user-b'),
})
assert.equal(switchedSessionReturn.state, 'cancelled', 'A para B cancela confirmacao de A')
assert.equal(switchedSessionReads, 0, 'B nunca consulta ou aplica retorno pendente de A')

assert.equal(subscriptionKindFromProduct('CLIENT_ANNUAL'), 'client')
assert.equal(subscriptionKindFromProduct('PROFESSIONAL_ANNUAL'), 'professional')
const independentPlansReturn = await verifyAuthoritativeSubscriptionReturn({
  readStatus: async () => statusResult(
    'client',
    { active: false },
    { active: true, startedAt: now, expiresAt: now + 31_536_000_000 },
  ),
  expectedKind: 'client',
  checkoutCreatedAt,
})
assert.equal(independentPlansReturn.state, 'pending', 'Profissional ativo nao confirma checkout Cliente')

const earlyRenewalBaseline = now + 31_536_000_000
const earlyRenewalReturn = await verifyAuthoritativeSubscriptionReturn({
  readStatus: async () => statusResult('client', {
    active: true,
    startedAt: now - 31_536_000_000,
    expiresAt: earlyRenewalBaseline + 31_536_000_000,
  }),
  expectedKind: 'client',
  baselineExpiresAt: earlyRenewalBaseline,
  checkoutCreatedAt,
})
assert.equal(earlyRenewalReturn.state, 'approved', 'renovacao antecipada confirma somente quando validade aumenta')

const redirectOnlyReturn = await verifyAuthoritativeSubscriptionReturn({
  readStatus: async () => ({
    collection_status: 'approved',
    subscriptions: { client: { active: false } },
  }),
  expectedKind: 'client',
  checkoutCreatedAt,
})
assert.equal(redirectOnlyReturn.state, 'pending', 'redirect approved sozinho nunca ativa assinatura no frontend')

assert.equal(canCreateClientOrder({}, { now, hasExistingOrder: false }).reason, 'first_free_order')
assert.equal(canCreateClientDirectRequest({}, { now }).allowed, false, 'A/B: primeiro pedido gratis nao libera agendamento direto')
assert.equal(canCreateClientOrder({ clientFreeOrderUsed: true }, { now, hasOpenOrder: true }).reason, 'free_order_in_progress')
assert.equal(canCreateClientOrder({ clientFreeOrderUsed: true }, { now }).reason, 'client_subscription_required')
assert.equal(canCreateClientDirectRequest({ clientFreeOrderUsed: true }, { now }).allowed, false, 'C/D: uso do pedido gratis nao muda o bloqueio direto')

const activeUser = {
  clientFreeOrderUsed: true,
  subscriptions: { client: { status: 'active', plan: 'annual', expiresAt: now + 1000 } },
}
assert.equal(getClientSubscriptionStatus(activeUser, now).active, true)
assert.equal(canCreateClientOrder(activeUser, { now, hasExistingOrder: true }).allowed, true)
assert.equal(canCreateClientDirectRequest(activeUser, { now }).allowed, true, 'E: Plano Cliente anual ativo libera agendamento')
assert.equal(canCreateClientDirectRequest({
  subscriptions: { client: { status: 'active', plan: 'annual', expiresAt: now - 1 } },
}, { now }).allowed, false, 'F: Plano Cliente vencido bloqueia novo agendamento')
assert.equal(canCreateClientDirectRequest({
  subscriptions: { client: { status: 'active', plan: 'professional', expiresAt: now + 10_000 } },
}, { now }).allowed, false, 'produto/plano diferente nao libera contratacao Cliente')

const trialEndsAt = addCalendarMonths(now, 3)
assert.equal(
  addCalendarMonths(Date.UTC(2024, 0, 31, 12), 1),
  Date.UTC(2024, 1, 29, 12),
  'mes de calendario preserva o ultimo dia valido',
)
assert.equal(
  addCalendarMonths(Date.UTC(2024, 1, 29, 12), 12),
  Date.UTC(2025, 1, 28, 12),
  'ano de calendario trata corretamente ano bissexto',
)
const currentAnnualExpiry = Date.UTC(2027, 7, 30, 12)
assert.equal(
  addCalendarMonths(currentAnnualExpiry, 12),
  Date.UTC(2028, 7, 30, 12),
  'renovacao antecipada acrescenta um ano ao vencimento atual',
)
const trial = getProfessionalSubscriptionStatus({
  subscriptions: { professional: { status: 'trial', trialStartedAt: now, trialEndsAt } },
}, now + 1000)
assert.equal(trial.canUseProfessionalFeatures, true)
assert.equal(trial.status, 'trial')

const activeProfessional = getProfessionalSubscriptionStatus({
  subscriptions: { professional: { status: 'active', plan: 'annual', expiresAt: now + 10_000 } },
}, now)
assert.equal(activeProfessional.status, 'active', 'J: Profissional ativo permanece liberado')
assert.equal(activeProfessional.canUseProfessionalFeatures, true)

const expired = getProfessionalSubscriptionStatus({
  subscriptions: { professional: { status: 'trial', trialStartedAt: now - 1000, trialEndsAt: now - 1 } },
}, now)
assert.equal(expired.status, 'expired')
assert.equal(expired.canUseProfessionalFeatures, false)

const expiredProfessional = getProfessionalSubscriptionStatus({
  subscriptions: { professional: { status: 'active', plan: 'annual', expiresAt: now - 1 } },
}, now)
assert.equal(expiredProfessional.status, 'expired', 'K: Profissional vencido deixa de poder iniciar novas ações protegidas')
assert.equal(expiredProfessional.canUseProfessionalFeatures, false)

assert.equal(
  validateNormalClientOrderRequest({ order: { tipo: 'pedido', modoPedido: 'geral' } }).allowed,
  true,
  'A: pedido normal canonico permanece permitido pela validacao semantica',
)
assert.equal(
  validateNormalClientOrderRequest({ order: { tipo: 'oferta', modoPedido: 'profissional' } }).allowed,
  true,
  'A: modo publico legado profissional continua sendo pedido publico, nao contratacao direta',
)
for (const directType of ['pedido_direto', 'agendamento', 'direto', 'privado']) {
  assert.equal(
    validateNormalClientOrderRequest({ order: { tipo: directType, modoPedido: 'geral' } }).allowed,
    false,
    `B/C: tipo ${directType} nao usa a gratuidade de pedido normal`,
  )
}
for (const directMode of ['pedido_direto', 'agendamento', 'direto', 'private']) {
  assert.equal(
    validateNormalClientOrderRequest({ order: { tipo: 'pedido', modoPedido: directMode } }).allowed,
    false,
    `B/C: modo ${directMode} nao usa a gratuidade de pedido normal`,
  )
}
for (const directField of ['profissionalId', 'profissional', 'agendamento', 'servico', 'aceite']) {
  assert.equal(
    validateNormalClientOrderRequest({
      order: { tipo: 'pedido', modoPedido: 'geral', [directField]: directField.endsWith('Id') ? 'worker-b' : {} },
    }).allowed,
    false,
    `C/D: campo ${directField} de contratacao direcionada e rejeitado`,
  )
}
assert.equal(
  validateNormalClientOrderRequest({
    profissionalId: 'worker-b',
    tipo: 'pedido_direto',
    order: { tipo: 'pedido', modoPedido: 'geral' },
  }).allowed,
  false,
  'D: envelope com profissional especifico nao e transformado silenciosamente em pedido normal',
)
assert.equal(
  validateNormalClientOrderRequest({ order: { tipo: 'pedido', modoPedido: 'modo-desconhecido' } }).allowed,
  false,
  'E: modo inesperado nao transforma pedido normal em outro produto comercial',
)
assert.equal(
  validateNormalClientOrderRequest({ order: { tipo: 'pedido', modoPedido: 'geral', campoInofensivo: 'ignorado' } }).allowed,
  true,
  'E: campo sem semantica comercial nao altera o produto',
)

const commercialSource = await readFile(new URL('../src/lib/commercialServer.js', import.meta.url), 'utf8')
const commercialRuntimeConfigSource = await readFile(new URL('../src/lib/commercialRuntimeConfig.js', import.meta.url), 'utf8')
const checkoutRouteSource = await readFile(new URL('../src/app/api/planos/checkout/route.js', import.meta.url), 'utf8')
const boostCheckoutRouteSource = await readFile(new URL('../src/app/api/request-boost/checkout/route.js', import.meta.url), 'utf8')
const statusRouteSource = await readFile(new URL('../src/app/api/subscriptions/status/route.js', import.meta.url), 'utf8')
const webhookRouteSource = await readFile(new URL('../src/app/api/mercado-pago/webhook/route.js', import.meta.url), 'utf8')
const orderCreateRouteSource = await readFile(new URL('../src/app/api/pedidos/create/route.js', import.meta.url), 'utf8')
assert.match(commercialSource, /processedPaymentEvents/)
assert.match(
  commercialSource,
  /const id = eventId[\s\S]*?commercialAuditKey\(eventId\)[\s\S]*?commercialAuditLogs\/\$\{id\}/,
  'audit usa chave RTDB segura para eventId externo',
)
assert.match(
  commercialSource,
  /eventId: eventId \|\| id/,
  'audit preserva o identificador original como valor rastreavel',
)
assert.match(commercialSource, /referenceKey\(`\$\{paymentId\}:\$\{status \|\| 'unknown'\}`\)/)
assert.match(commercialSource, /PAYMENT_EVENT_LEASE_MS/)
assert.match(commercialSource, /lockStatus === 'failed'/)
assert.match(commercialSource, /status: 'failed',[\s\S]*?reason: 'processing_error'/)
assert.match(commercialSource, /safeText\(plan\.paymentId\) === paymentId/)
assert.match(commercialSource, /currentExpiresAt > now[\s\S]*?currentExpiresAt[\s\S]*?: now/)
assert.match(checkoutRouteSource, /getAuthenticatedIdentity\(request\)/, 'checkout usa identidade do token')
assert.match(checkoutRouteSource, /CLIENT_QUARTERLY_PRODUCT_ID[\s\S]*PROFESSIONAL_QUARTERLY_PRODUCT_ID/, 'checkout aceita somente os produtos trimestrais canonicos')
assert.match(checkoutRouteSource, /invalid_plan/, 'produto invalido e rejeitado')
assert.doesNotMatch(checkoutRouteSource, /body\?\.(?:uid|userId|amount|amountInCents|price|preco)/, 'checkout nao confia em UID ou preco do body')
assert.match(checkoutRouteSource, /getMercadoPagoCheckoutReadiness\(\)/, 'checkout anual faz preflight fail-closed')
assert.match(checkoutRouteSource, /createMercadoPagoCheckout\(/, 'checkout anual usa o gateway unico')
assert.match(boostCheckoutRouteSource, /getMercadoPagoCheckoutReadiness\(\)/, 'checkout de impulso faz preflight fail-closed')
assert.match(boostCheckoutRouteSource, /createMercadoPagoCheckout\(/, 'checkout de impulso usa o gateway unico')
assert.doesNotMatch(checkoutRouteSource, /createCommercialCheckoutAttempt|maybeCreateMercadoPagoPreference/)
assert.doesNotMatch(boostCheckoutRouteSource, /createCommercialCheckoutAttempt|maybeCreateMercadoPagoPreference/)
assert.match(commercialRuntimeConfigSource, /MERCADO_PAGO_WEBHOOK_SECRET/, 'gate exige webhook secret')
assert.match(commercialRuntimeConfigSource, /MERCADO_PAGO_CREDENTIAL_ENV/, 'gate exige declaracao server-side do ambiente da credencial')
assert.doesNotMatch(commercialRuntimeConfigSource, /startsWith\(['"](?:TEST-|APP_USR-)/, 'gate nao infere ambiente pelo prefixo do token')
assert.match(commercialRuntimeConfigSource, /FIREBASE_ADMIN_DATABASE_URL/, 'gate exige RTDB server-side')
assert.match(commercialRuntimeConfigSource, /corre-aqui-3f9ec[\s\S]*corre-aqui-staging/, 'gate conhece os projetos canonicos')
assert.match(commercialSource, /function createMercadoPagoPreference/, 'criacao bruta de Preference e privada')
assert.doesNotMatch(commercialSource, /export async function (?:createCommercialCheckoutAttempt|maybeCreateMercadoPagoPreference)/)
assert.match(commercialSource, /unit_price: product\.amountInCents \/ 100/, 'preco da Preference vem do catalogo backend')
assert.match(webhookRouteSource, /verifyMercadoPagoSignature/, 'webhook valida assinatura')
assert.match(
  webhookRouteSource,
  /console\.warn\(JSON\.stringify\(signatureDiagnostic\)\)/,
  'rejeicao registra somente diagnostico seguro serializado',
)
assert.match(webhookRouteSource, /const query = request\.nextUrl\.searchParams\s+const signatureDataId = query\.get\('data\.id'\)/, 'webhook le o data.id autoritativo da query')
assert.match(webhookRouteSource, /dataId:\s*signatureDataId/, 'webhook passa explicitamente o data.id da query para validacao')
assert.match(webhookRouteSource, /readMercadoPagoResource\('\/v1\/payments',/, 'webhook consulta o pagamento no Mercado Pago')
assert.ok(
  commercialSource.indexOf("if (status !== 'approved')") < commercialSource.indexOf('const activation = isRecurringSubscriptionProduct'),
  'pagamento pendente ou rejeitado nao chega a ativacao',
)
assert.match(commercialSource, /activateAnnualSubscription\(\{ database, attempt, payment \}\)/, 'aprovado ativa somente pelo backend')
assert.match(statusRouteSource, /readSubscriptionAccessSummary\(database, uid\)/, 'frontend confirma pelo status backend')
assert.match(statusRouteSource, /capabilities: summary\.capabilities/, 'status expõe capacidades calculadas pelo backend')
assert.match(
  orderCreateRouteSource,
  /const commercialUpdate = homologation\.allowed[\s\S]*?stagingHomologationOrders\/\$\{uid\}\/\$\{id\}[\s\S]*?users\/\$\{uid\}\/clientFreeOrderUsed/,
  'homologação grava um marcador separado e preserva o consumo comercial fora da homologação',
)
assert.match(
  orderCreateRouteSource,
  /const updates = \{[\s\S]*?pedidos\/\$\{id\}[\s\S]*?publicRequests\/\$\{id\}[\s\S]*?\.\.\.commercialUpdate[\s\S]*?\}[\s\S]*?await database\.ref\(\)\.update\(updates\)/,
  'B/C: pedido, publicação e consumo da gratuidade usam um único update multipath atômico',
)
assert.ok(
  orderCreateRouteSource.indexOf('await database.ref().update(updates)')
    < orderCreateRouteSource.indexOf('ok: true'),
  'B/C: sucesso só é devolvido depois da criação atômica que consome a gratuidade',
)
assert.doesNotMatch(
  orderCreateRouteSource,
  /ref\([^\n]*clientFreeOrderUsed[^\n]*\)\.(?:set|update)\(/,
  'B: não existe escrita isolada capaz de consumir gratuidade antes de criar o pedido',
)
assert.ok(
  orderCreateRouteSource.indexOf('validateNormalClientOrderRequest(body)')
    < orderCreateRouteSource.indexOf('const database = getCommercialDatabase()'),
  'B-F: payload comercial incompatível e rejeitado antes de obter database, lock ou consumir gratuidade',
)
assert.ok(
  orderCreateRouteSource.indexOf('validateNormalClientOrderRequest(body)')
    < orderCreateRouteSource.indexOf('lockRef = await acquireLock(database, uid, requestId, now)'),
  'F: rejeição semântica acontece antes do lock e de qualquer escrita',
)
assert.match(
  orderCreateRouteSource,
  /if \(!inputValidation\.allowed\) \{[\s\S]*?return NextResponse\.json\([\s\S]*?status: 400/,
  'B-E: /api/pedidos/create falha fechado para payload que representa contratação direta',
)

const subscriptionServerSource = await readFile(new URL('../src/lib/subscriptionServer.js', import.meta.url), 'utf8')
assert.match(subscriptionServerSource, /hasPaidSubscriptionHistory/)
assert.match(subscriptionServerSource, /canCreateClientDirectRequest/)
assert.match(subscriptionServerSource, /client_direct_subscription_required/)

const subscriptionPaywallSource = await readFile(new URL('../src/components/SubscriptionPaywallHost.jsx', import.meta.url), 'utf8')
const subscriptionReturnSource = await readFile(new URL('../src/lib/subscriptionReturn.js', import.meta.url), 'utf8')
assert.match(subscriptionPaywallSource, /Seu primeiro pedido foi grátis\./)
assert.match(subscriptionPaywallSource, /Seu período gratuito de 90 dias terminou\./)
assert.match(subscriptionPaywallSource, /Pagamento confirmado!/)
assert.match(subscriptionPaywallSource, /Estamos confirmando seu pagamento/)
assert.match(subscriptionPaywallSource, /Pagamento em processamento/)
assert.match(subscriptionPaywallSource, /Para agendar diretamente com um profissional, ative o Plano Cliente\./)
assert.match(subscriptionPaywallSource, /verifyAuthoritativeSubscriptionReturn\(/)
assert.match(subscriptionPaywallSource, /readStatus: \(options\) => getSubscriptionStatus\(\{ \.\.\.options, reconcile: true, kind: expectedKind \}\)/)
assert.match(subscriptionPaywallSource, /onAuthStateChanged\(auth/)
assert.match(subscriptionPaywallSource, /readPendingSubscriptionCheckout\(sessionUid\)/)
assert.match(subscriptionPaywallSource, /isSubscriptionSessionCurrent\(expectedUid, auth\.currentUser\?\.uid\)/)
assert.match(subscriptionPaywallSource, /verificationAbortRef\.current\?\.abort\(\)/, 'troca de execucao aborta consulta anterior')
assert.match(subscriptionPaywallSource, /replaceState\(window\.history\.state/, 'limpeza da URL preserva estado do router')
assert.match(subscriptionPaywallSource, /cleanCheckoutParams\(url\)[\s\S]*clearPendingSubscriptionCheckout\(\)[\s\S]*state: outcome\.state/, 'confirmacao limpa URL antes do pending')
const scheduledAuthorization = {
  subscriptions: {
    professional: { checkoutAttemptId: 'matching-attempt', autoRenew: true, active: false, nextPaymentDate: now + 86400000 },
  },
}
const scheduledReturn = await verifyAuthoritativeSubscriptionReturn({
  readStatus: async () => scheduledAuthorization,
  expectedKind: 'professional',
  checkoutAttemptId: 'matching-attempt',
})
assert.equal(scheduledReturn.state, 'authorized')
assert.equal(scheduledReturn.expiresAt, undefined)
assert.equal((await verifyAuthoritativeSubscriptionReturn({
  readStatus: async () => scheduledAuthorization,
  expectedKind: 'professional',
  checkoutAttemptId: 'other-attempt',
})).state, 'pending')
assert.doesNotMatch(subscriptionPaywallSource, /if \(!nextUid\) clearPendingSubscriptionCheckout\(\)/, 'auth null transitorio nao apaga tentativa vinculada ao UID')
assert.doesNotMatch(subscriptionPaywallSource, /set\([^\n]*subscriptions/)
assert.doesNotMatch(subscriptionReturnSource, /collection_status|payment_id|external_reference/, 'redirect nao participa da confirmacao autoritativa')
assert.doesNotMatch(subscriptionReturnSource, /planos\/checkout|startAnnualSubscriptionCheckout/, 'verificacao nunca cria nova cobranca')

const subscriptionStatusCardSource = await readFile(new URL('../src/components/SubscriptionStatusCard.jsx', import.meta.url), 'utf8')
assert.match(subscriptionStatusCardSource, /Válida até:/)
assert.match(subscriptionStatusCardSource, /dias restantes/)
assert.match(subscriptionStatusCardSource, /Cancelar renovação automática/)
assert.match(subscriptionStatusCardSource, /professional\.renewalStatus === 'canceled'[^\n]*Renovação automática cancelada/)
assert.match(subscriptionStatusCardSource, /Se autorizar a renovação,[^\n]*após o período grátis/)
assert.doesNotMatch(subscriptionStatusCardSource, /Primeira cobrança em \{dateLabel\(professional\.trialEndsAt\)\}/)

const subscriptionClientSource = await readFile(new URL('../src/lib/subscriptionClient.js', import.meta.url), 'utf8')
assert.match(subscriptionClientSource, /baselineExpiresAt/)
assert.match(subscriptionClientSource, /uid: checkoutUid/)
assert.match(subscriptionClientSource, /canReusePendingSubscriptionCheckout\(value, expectedUid\)/)
assert.match(subscriptionClientSource, /isSubscriptionSessionCurrent\(checkoutUid, auth\.currentUser\?\.uid\)/)
assert.match(subscriptionClientSource, /\/api\/subscriptions\/status/)
assert.match(subscriptionClientSource, /signal: options\.signal/, 'consulta de status suporta cancelamento')
assert.match(subscriptionClientSource, /ensureClientDirectRequestAccess/)
assert.match(subscriptionClientSource, /capabilities\?\.clientDirectRequests === true/, 'preflight aceita a capacidade validada pelo backend')
assert.doesNotMatch(subscriptionClientSource, /update\([^\n]*subscriptions/)

const privateCreateRouteSource = await readFile(new URL('../src/app/api/private-requests/create/route.js', import.meta.url), 'utf8')
const claimRouteSource = await readFile(new URL('../src/app/api/pedidos/claim/route.js', import.meta.url), 'utf8')
const privateRespondRouteSource = await readFile(new URL('../src/app/api/private-requests/respond/route.js', import.meta.url), 'utf8')
const privateRequestsSource = await readFile(new URL('../src/lib/privateRequests.js', import.meta.url), 'utf8')
const mapSource = await readFile(new URL('../src/components/Mapadinamico.jsx', import.meta.url), 'utf8')
for (const existingFlowRoute of [
  '../src/app/api/private-requests/respond/route.js',
  '../src/app/api/private-requests/transition/route.js',
  '../src/app/api/private-requests/conversation/route.js',
  '../src/app/api/private-requests/rating/route.js',
]) {
  const source = await readFile(new URL(existingFlowRoute, import.meta.url), 'utf8')
  assert.doesNotMatch(source, /ensureClientDirectRequestAccess/, `G: ${existingFlowRoute} nao bloqueia solicitacao existente apos vencimento`)
}
assert.match(privateCreateRouteSource, /getAuthenticatedUid\(request\)/, 'H: chamada direta exige autenticacao backend')
assert.match(privateCreateRouteSource, /ensureClientDirectRequestAccess\(database, uid, now\)/, 'H: chamada direta sem assinatura e bloqueada')
assert.match(privateCreateRouteSource, /claimedClientUid && claimedClientUid !== uid/, 'I: UID C nao cria em nome de A')
assert.match(privateCreateRouteSource, /database\.ref\(\)\.update\(\{[\s\S]*privateRequests[\s\S]*privateRequestInbox/, 'criacao permitida grava principal e indices atomicamente')
assert.match(claimRouteSource, /ensureProfessionalFeatureAccess\(database, uid\)/, 'I/K: claim novo exige trial ou Plano Profissional válido')
assert.match(privateRespondRouteSource, /ensureProfessionalFeatureAccess\(database, actorUid\)/, 'I/K: novo aceite privado exige trial ou Plano Profissional válido')
assert.match(privateRequestsSource, /fetch\('\/api\/private-requests\/create'/, 'cliente nao cria privateRequest pelo SDK Firebase')
assert.doesNotMatch(privateRequestsSource, /update\(ref\(database, requestPath\), request\)/, 'frontend nao possui writer direto antigo')
assert.match(mapSource, /criarPedidoDiretoPortfolio[\s\S]*confirmarAcessoContratacaoDireta/, 'J: pedido direto do perfil/portfolio possui preflight')
assert.match(mapSource, /abrirAgendaCliente[\s\S]*confirmarAcessoContratacaoDireta/, 'J: botao Agendar possui preflight antes do formulario')

const rules = JSON.parse(await readFile(new URL('../database.rules.json', import.meta.url), 'utf8')).rules
assert.match(rules.users.$uid['.write'], /newData\.child\('subscriptions'\)\.exists\(\) === data\.child\('subscriptions'\)\.exists\(\)/)
assert.equal(rules.users.$uid.subscriptions['.validate'], false)
assert.equal(rules.stagingSubscriptionFixtures['.read'], false)
assert.equal(rules.stagingSubscriptionFixtures['.write'], false)
assert.match(rules.users.$uid['.write'], /newData\.child\('clientFreeOrderUsed'\)\.val\(\) === data\.child\('clientFreeOrderUsed'\)\.val\(\)/)
assert.doesNotMatch(rules.pedidos.$pedidoId['.write'], /!data\.exists\(\) && newData\.exists\(\)/)
assert.equal(rules.privateRequests.$requestId.status['.write'], false)
assert.doesNotMatch(rules.privateRequests.$requestId['.write'], /!data\.exists\(\) && newData\.exists\(\)/, 'Rules fecham bypass de criacao client-side')
assert.match(rules.agendamentos.$agendamentoId['.write'], /subscriptions\/professional\/trialEndsAt/)

console.log('subscription/payment/direct-request policy tests passed')
