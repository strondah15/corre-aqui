import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
} from '@firebase/rules-unit-testing'
import {
  endAt,
  endBefore,
  equalTo,
  get,
  limitToFirst,
  limitToLast,
  onValue,
  orderByChild,
  query,
  ref,
  remove,
  runTransaction,
  serverTimestamp,
  set,
  startAt,
  update,
} from 'firebase/database'
import { deleteApp as deleteAdminApp, initializeApp as initializeAdminApp } from 'firebase-admin/app'
import { getDatabase as getAdminDatabase } from 'firebase-admin/database'
import {
  ProfessionalServiceServerError,
  createProfessionalService,
  deleteProfessionalService,
  editProfessionalService,
  getProfessionalService,
  listProfessionalServices,
} from '../src/lib/professionalServicesServer.js'
import {
  buildProfessionalServiceContractSnapshot,
  listPublicProfessionalServices,
  resolveAuthoritativeProfessionalService,
} from '../src/lib/professionalServiceCatalog.js'
import {
  disablePushDevice,
  getPushDeviceState,
  listRegisteredPushDevices,
  registerPushDevice,
} from '../src/lib/pushDeviceRegistryServer.js'
import { acceptsImmediateWork, buildAccountPreferenceUpdates } from '../src/lib/accountPreferences.js'
import { accountReviewHistory, acknowledgeSupportRequest, createSupportRequest, listSupportRequests } from '../src/lib/accountSupportServer.js'
import { readProfessionalWorkPreferences, professionalCoverageArea, publicWorkAvailability, updateProfessionalWorkPreferences, validateNewProfessionalWorkRequest } from '../src/lib/professionalAvailabilityServer.js'
import { WORK_DAYS } from '../src/lib/professionalAvailability.js'
import { municipalServiceRegion } from '../src/lib/municipalServiceRegions.js'
import { changeAttendanceNegotiation } from '../src/lib/attendanceNegotiationServer.js'
import { attendanceEarning } from '../src/lib/attendanceEarnings.js'
import { storeAttendanceProposalNotification } from '../src/lib/attendanceProposalNotifications.js'
import { approximateServiceBase, assessPublicOrderWorkArea } from '../src/lib/serviceGeography.js'
import { createFavoriteSession, favoriteProfessionalIds, FAVORITE_LIMIT } from '../src/lib/favoriteProfessionals.js'
import { getClientOrderDetails, listClientOrderHistory } from '../src/lib/clientOrderHistoryServer.js'

const PROJECT_ID = 'demo-corre-aqui-security'
const rawHost = String(process.env.FIREBASE_DATABASE_EMULATOR_HOST || '')
const hostMatch = rawHost.match(/^(localhost|127\.0\.0\.1):(\d+)$/)
if (!hostMatch) {
  throw new Error('Execute este teste pelo script test:rules:emulator; somente um Emulator local é aceito.')
}
if (String(process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_PROJECT || PROJECT_ID) !== PROJECT_ID) {
  throw new Error('Projeto inesperado. O teste de Rules exige o projeto isolado demo-corre-aqui-security.')
}

const rulesFile = process.env.CORRE_AQUI_EMULATOR_RULES_FILE || new URL('../database.rules.json', import.meta.url)
const rules = await readFile(rulesFile, 'utf8')
const testEnv = await initializeTestEnvironment({
  projectId: PROJECT_ID,
  database: {
    host: hostMatch[1],
    port: Number(hostMatch[2]),
    rules,
  },
})
const adminApp = initializeAdminApp({
  projectId: PROJECT_ID,
  databaseURL: `http://${hostMatch[1]}:${hostMatch[2]}?ns=${PROJECT_ID}`,
}, 'professional-services-emulator-tests')
const adminDatabase = getAdminDatabase(adminApp)

const CLIENT = 'client-A'
const WORKER = 'worker-B'
const OUTSIDER = 'outsider-C'
const LIMIT_OWNER = 'limit-owner'
const LEGACY_OWNER = 'legacy-owner'
const V2_EMPTY_OWNER = 'v2-empty-owner'
const baseTime = Date.now() - 10_000
const actor = (id, nome) => ({ id, nome })
const acceptedOrder = (id, status = 'aceito') => ({
  id,
  titulo: 'Instalação de suporte',
  descricao: 'Pedido de teste local',
  status,
  criador: actor(CLIENT, 'Cliente A'),
  aceite: { ...actor(WORKER, 'Profissional B'), aceitoEm: baseTime },
  criadoEm: baseTime - 1_000,
  criadoEmServer: baseTime - 1_000,
  atualizadoEm: baseTime,
  atualizadoEmServer: baseTime,
})
const message = (uid, name, now = Date.now()) => ({
  tipo: 'texto',
  texto: 'Mensagem de teste',
  autor: name,
  autorNome: name,
  userId: uid,
  hora: now,
  criadoEm: now,
  criadoEmServer: now,
})
const professionalService = (id, overrides = {}) => ({
  schemaVersion: 2,
  id,
  nome: 'Reparos residenciais',
  descricao: 'Serviço canônico para teste local.',
  categoriaId: 'reparos',
  categoriaNome: 'Reparos',
  faixaPreco: 'A partir de R$ 80',
  tempoMedio: '1 hora',
  regiao: 'São Paulo',
  atendeDomicilio: true,
  urgente: false,
  ativo: true,
  fotos: { 0: `https://images.example.test/${id}.webp` },
  createdAt: baseTime - 1_000,
  updatedAt: baseTime,
  revision: 1,
  ...overrides,
})
const newProfessionalService = (id, overrides = {}) => professionalService(id, {
  createdAt: serverTimestamp(),
  updatedAt: serverTimestamp(),
  ...overrides,
})
const professionalServiceInput = (overrides = {}) => ({
  nome: 'Reparos residenciais',
  descricao: 'Serviço criado exclusivamente no Emulator local.',
  categoriaId: 'reparos',
  categoriaNome: 'Reparos',
  faixaPreco: 'A partir de R$ 80',
  tempoMedio: '1 hora',
  regiao: 'São Paulo',
  atendeDomicilio: true,
  urgente: false,
  ativo: true,
  fotos: { 0: 'https://images.example.test/service.webp' },
  ...overrides,
})
const seededLimitServices = Object.fromEntries(
  Array.from({ length: 11 }, (_, index) => {
    const id = `limit-service-${String(index + 1).padStart(2, '0')}`
    return [id, professionalService(id)]
  })
)

async function expectProfessionalServiceError(operation, expectedCode) {
  try {
    await operation
    assert.fail(`esperava erro ${expectedCode}`)
  } catch (error) {
    assert.ok(error instanceof ProfessionalServiceServerError, `erro inesperado: ${error?.message}`)
    assert.equal(error.code, expectedCode)
    return error
  }
}

try {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const database = context.database()
    await set(ref(database), {
      pedidos: {
        'order-open': {
          id: 'order-open',
          titulo: 'Pedido aberto',
          descricao: 'Descrição inicial',
          valor: 100,
          status: 'aberto',
          criador: actor(CLIENT, 'Cliente A'),
          criadoEm: baseTime - 1_000,
          criadoEmServer: baseTime - 1_000,
          atualizadoEm: baseTime,
          atualizadoEmServer: baseTime,
        },
        'order-flow': acceptedOrder('order-flow'),
        'order-cancel': acceptedOrder('order-cancel'),
        'order-final': {
          ...acceptedOrder('order-final', 'finalizado'),
          finalizadoEm: baseTime,
          finalizadoPor: actor(CLIENT, 'Cliente A'),
          atendimento: {
            finalizadoEm: baseTime,
            finalizadoPor: actor(CLIENT, 'Cliente A'),
          },
        },
        'order-chat': acceptedOrder('order-chat'),
      },
      notifications: {
        [CLIENT]: {
          'server-existing': {
            id: 'server-existing',
            eventId: 'server-existing',
            serverGenerated: true,
            tipo: 'pedido_aceito',
            titulo: 'Seu pedido foi aceito',
            mensagem: 'Mensagem do servidor',
            pedidoId: 'order-flow',
            fromUid: WORKER,
            toUid: CLIENT,
            lida: false,
            read: false,
            criadoEm: baseTime,
          },
        },
      },
      notificacoes: {
        [CLIENT]: {
          'server-existing': {
            id: 'server-existing',
            eventId: 'server-existing',
            serverGenerated: true,
            tipo: 'pedido_aceito',
            titulo: 'Seu pedido foi aceito',
            mensagem: 'Mensagem do servidor',
            pedidoId: 'order-flow',
            fromUid: WORKER,
            toUid: CLIENT,
            lida: false,
            read: false,
            criadoEm: baseTime,
          },
        },
      },
      users: {
        [CLIENT]: {
          nome: 'Cliente A',
          online: false,
          portfolioSchemaVersion: 2,
          xp: 0,
          moedas: 0,
          servicosCorre: 0,
          servicosProf: 0,
          patenteCorre: 0,
          patenteProf: 0,
          patenteAtualizadaEm: baseTime,
          missaoAtualizadaEm: baseTime,
        },
        [WORKER]: {
          nome: 'Profissional B',
          online: false,
          xp: 90,
          moedas: 7,
          servicosCorre: 4,
          servicosProf: 2,
          patenteCorre: 1,
          patenteProf: 1,
          patenteAtualizadaEm: baseTime,
          missaoAtualizadaEm: baseTime,
          portfolio: {
            'legacy-private': {
              id: 'legacy-private',
              nome: 'Serviço legado preservado',
              ativo: true,
              descricao: 'Formato anterior ainda acessível ao proprietário.',
            },
          },
        },
        'repeat-owner': {
          nome: 'Profissional de repetição',
          online: false,
        },
        [LIMIT_OWNER]: {
          nome: 'Profissional no limite',
          online: false,
        },
        [LEGACY_OWNER]: {
          nome: 'Profissional legado',
          online: false,
          portfolio: {
            'legacy-service': {
              id: 'legacy-service',
              nome: 'Serviço legado ativo',
              categoriaId: 'reparos',
              categoriaNome: 'Reparos',
              faixaPreco: 'R$ 70',
              ativo: true,
            },
          },
        },
        [V2_EMPTY_OWNER]: {
          nome: 'Profissional v2 vazio',
          online: false,
          portfolioSchemaVersion: 2,
          portfolio: {
            resurrected: {
              id: 'resurrected',
              nome: 'Não pode ressuscitar',
              ativo: true,
            },
          },
        },
      },
      professionalServices: {
        [WORKER]: {
          'service-active': professionalService('service-active'),
          'service-inactive': professionalService('service-inactive', { ativo: false }),
        },
        [LIMIT_OWNER]: seededLimitServices,
      },
      publicProfiles: {
        [WORKER]: {
          uid: WORKER,
          id: WORKER,
          nome: 'Profissional B',
          createdAt: baseTime - 10_000,
          updatedAt: baseTime,
          atualizadoEm: baseTime,
          servicosCorre: 4,
          servicosProf: 2,
          servicosConcluidos: 6,
          completedServices: 6,
          reputation: { rating: 5, reviewCount: 1, completedServices: 6 },
        },
        [LEGACY_OWNER]: {
          uid: LEGACY_OWNER,
          id: LEGACY_OWNER,
          nome: 'Profissional legado',
          isProfissional: true,
          profTitulo: 'Reparos legados',
          profCategorias: ['reparos'],
          createdAt: baseTime - 10_000,
          updatedAt: baseTime,
          atualizadoEm: baseTime,
        },
        [V2_EMPTY_OWNER]: {
          uid: V2_EMPTY_OWNER,
          id: V2_EMPTY_OWNER,
          nome: 'Profissional v2 vazio',
          isProfissional: true,
          portfolioSchemaVersion: 2,
          profTitulo: 'Não ressuscitar legado',
          profCategorias: ['reparos'],
          portfolio: {
            resurrected: {
              id: 'resurrected',
              nome: 'Não pode ressuscitar',
              ativo: true,
            },
          },
          createdAt: baseTime - 10_000,
          updatedAt: baseTime,
          atualizadoEm: baseTime,
        },
      },
      publicPortfolio: {
        [LEGACY_OWNER]: {
          'legacy-service': {
            id: 'legacy-service',
            nome: 'Serviço legado ativo',
            titulo: 'Serviço legado ativo',
            descricao: 'Compatibilidade sem gravação duplicada.',
            categoriaId: 'reparos',
            categoriaNome: 'Reparos',
            categoria: 'Reparos',
            preco: 'R$ 70',
            faixaPreco: 'R$ 70',
            valor: 'R$ 70',
            tempoMedio: '1 hora',
            fotoURL: '',
            regiao: 'São Paulo',
            atendeDomicilio: true,
            urgente: false,
            ativo: true,
            createdAt: baseTime - 2_000,
            updatedAt: baseTime,
            profissionalId: LEGACY_OWNER,
            uid: LEGACY_OWNER,
            profissionalNome: 'Profissional legado',
            providerName: 'Profissional legado',
            profissionalFotoURL: '',
            providerFotoURL: '',
            cidade: 'São Paulo',
            isCorre: false,
            isProfissional: true,
          },
        },
      },
      missoes: {
        [WORKER]: {
          '2026-10-18': {
            aceitou: 1,
            entregou: 1,
            boostou: 0,
            xp: 10,
            moedas: 4,
            updatedAt: baseTime,
          },
        },
      },
      attendanceRewardGrants: {
        'server-grant': {
          version: 1,
          pedidoId: 'server-grant',
          beneficiaryUid: WORKER,
          status: 'completed',
        },
      },
      stagingSubscriptionFixtures: {
        [CLIENT]: {
          client: {
            version: 1,
            kind: 'client',
            source: 'staging_subscription_fixture_v1',
            accountType: 'dedicated_test',
            subjectUid: CLIENT,
            testAccountId: 'test-client-a',
            status: 'active',
            issuedAt: baseTime,
            expiresAt: baseTime + 60_000,
            updatedAt: baseTime,
            revision: 1,
            lastOperationId: 'operation-seed-01',
            operations: {
              'operation-seed-01': { type: 'grant' },
            },
          },
        },
      },
      privateRequests: {
        'private-final': {
          id: 'private-final',
          tipo: 'agendamento',
          status: 'finalizado',
          clienteId: CLIENT,
          profissionalId: WORKER,
          criadoEm: baseTime - 1_000,
          criadoEmServer: baseTime - 1_000,
          atendimento: {},
        },
      },
    })
  })

  const clientDb = testEnv.authenticatedContext(CLIENT).database()
  const workerDb = testEnv.authenticatedContext(WORKER).database()
  const outsiderDb = testEnv.authenticatedContext(OUTSIDER).database()
  const limitOwnerDb = testEnv.authenticatedContext(LIMIT_OWNER).database()
  const anonymousDb = testEnv.unauthenticatedContext().database()

  const ownerServices = await assertSucceeds(get(ref(workerDb, `professionalServices/${WORKER}`)))
  assert.deepEqual(
    Object.keys(ownerServices.val() || {}).sort(),
    ['service-active', 'service-inactive'],
    'proprietário lista serviços ativos e inativos sem query pública',
  )
  await assertFails(get(ref(outsiderDb, `professionalServices/${WORKER}`)), 'terceiro não enumera serviços sem filtro')
  await assertFails(get(ref(anonymousDb, `professionalServices/${WORKER}`)), 'anônimo não enumera serviços')
  await assertFails(get(ref(outsiderDb, 'professionalServices')), 'raiz global não pode ser enumerada')
  await assertSucceeds(get(ref(outsiderDb, `professionalServices/${WORKER}/service-active`)))
  await assertFails(get(ref(outsiderDb, `professionalServices/${WORKER}/service-inactive`)))
  await assertFails(get(ref(anonymousDb, `professionalServices/${WORKER}/service-active`)))

  const activeQuery = query(
    ref(outsiderDb, `professionalServices/${WORKER}`),
    orderByChild('ativo'),
    equalTo(true),
    limitToFirst(12),
  )
  const activeQuerySnapshot = await assertSucceeds(get(activeQuery))
  assert.deepEqual(Object.keys(activeQuerySnapshot.val() || {}), ['service-active'])
  await assertSucceeds(get(query(
    ref(outsiderDb, `professionalServices/${WORKER}`),
    orderByChild('ativo'),
    equalTo(true),
    limitToLast(12),
  )))
  await assertFails(get(query(
    ref(outsiderDb, `professionalServices/${WORKER}`),
    orderByChild('ativo'),
    equalTo(true),
  )), 'consulta pública sem limite é negada')
  await assertFails(get(query(
    ref(outsiderDb, `professionalServices/${WORKER}`),
    orderByChild('ativo'),
    equalTo(true),
    limitToFirst(13),
  )), 'consulta pública acima do limite é negada')
  await assertFails(get(query(
    ref(outsiderDb, `professionalServices/${WORKER}`),
    orderByChild('ativo'),
    equalTo(false),
    limitToFirst(12),
  )), 'terceiro não consulta serviços inativos')
  await assertFails(get(query(
    ref(anonymousDb, `professionalServices/${WORKER}`),
    orderByChild('ativo'),
    equalTo(true),
    limitToFirst(12),
  )), 'anônimo não usa nem a consulta pública limitada')

  const catalogBeforeMarker = await listPublicProfessionalServices({
    database: adminDatabase,
    professionalId: WORKER,
    now: baseTime + 20_000,
  })
  assert.equal(catalogBeforeMarker.source, 'none')
  assert.equal(catalogBeforeMarker.portfolioSchemaVersion, 1)
  assert.deepEqual(catalogBeforeMarker.services, [], 'coleção v2 sem marcador não ativa o catálogo')
  const legacyCatalog = await listPublicProfessionalServices({
    database: adminDatabase,
    professionalId: LEGACY_OWNER,
    now: baseTime + 20_000,
  })
  assert.equal(legacyCatalog.source, 'legacy')
  assert.deepEqual(legacyCatalog.services.map(({ id }) => id), ['legacy-service'])
  const legacyResolved = await resolveAuthoritativeProfessionalService({
    database: adminDatabase,
    professionalId: LEGACY_OWNER,
    serviceId: 'legacy-service',
    now: baseTime + 20_000,
  })
  assert.equal(legacyResolved.source, 'legacy')
  const emptyV2Catalog = await listPublicProfessionalServices({
    database: adminDatabase,
    professionalId: V2_EMPTY_OWNER,
    now: baseTime + 20_000,
  })
  assert.equal(emptyV2Catalog.source, 'canonical')
  assert.deepEqual(emptyV2Catalog.services, [], 'marcador v2 impede ressurreição do array legado')
  await assert.rejects(
    resolveAuthoritativeProfessionalService({
      database: adminDatabase,
      professionalId: V2_EMPTY_OWNER,
      serviceId: 'resurrected',
      now: baseTime + 20_000,
    }),
    (error) => error?.code === 'professional_service_not_found',
  )

  await assertSucceeds(get(ref(workerDb, `users/${WORKER}/portfolio/legacy-private`)))
  await assertSucceeds(update(ref(workerDb, `users/${WORKER}/portfolio/legacy-private`), {
    descricao: 'Legado continua compatível enquanto o v2 é aditivo.',
  }))
  await assertFails(set(
    ref(workerDb, `professionalServices/${WORKER}/legacy-shape`),
    { id: 'legacy-shape', nome: 'Formato incompleto', ativo: true },
  ), 'shape legado incompleto não é aceito na raiz v2')

  const blockedClientPath = `professionalServices/${WORKER}/service-client-bypass`
  await assertFails(set(ref(workerDb, blockedClientPath), newProfessionalService('service-client-bypass')))
  await assertFails(update(ref(workerDb, `professionalServices/${WORKER}/service-active`), {
    descricao: 'Tentativa direta do proprietário.',
    updatedAt: serverTimestamp(),
    revision: 2,
  }))
  await assertFails(remove(ref(workerDb, `professionalServices/${WORKER}/service-active`)))
  await assertFails(set(ref(outsiderDb, `professionalServices/${WORKER}/service-forged`), newProfessionalService('service-forged')))
  await assertFails(set(ref(anonymousDb, `professionalServices/${WORKER}/service-anonymous`), newProfessionalService('service-anonymous')))
  await assertFails(set(ref(workerDb, `professionalServices/${OUTSIDER}/service-cross-uid`), newProfessionalService('service-cross-uid')))
  await assertFails(get(ref(workerDb, `professionalServiceOperations/${WORKER}`)))
  await assertFails(set(ref(workerDb, `professionalServiceOperations/${WORKER}/forged-operation`), {
    status: 'completed',
  }))

  const backendNow = Date.now()
  const createResult = await createProfessionalService({
    database: adminDatabase,
    uid: WORKER,
    operationId: 'backend-create-0001',
    input: professionalServiceInput(),
    now: backendNow,
  })
  assert.equal(createResult.revision, 1)
  assert.equal(createResult.service.createdAt, backendNow)
  assert.equal(createResult.service.updatedAt, backendNow)
  assert.equal(createResult.idempotent, false)
  assert.equal((await adminDatabase.ref(`users/${WORKER}/portfolioSchemaVersion`).get()).val(), 2)
  assert.equal((await adminDatabase.ref(`publicProfiles/${WORKER}/portfolioSchemaVersion`).get()).val(), 2)
  const canonicalCatalog = await listPublicProfessionalServices({
    database: adminDatabase,
    professionalId: WORKER,
    now: backendNow + 1,
  })
  assert.equal(canonicalCatalog.source, 'canonical')
  assert.equal(canonicalCatalog.portfolioSchemaVersion, 2)
  assert.ok(canonicalCatalog.services.some(({ id }) => id === 'service-active'))
  assert.ok(canonicalCatalog.services.some(({ id }) => id === createResult.serviceId))
  assert.equal(canonicalCatalog.services.some(({ id }) => id === 'service-inactive'), false)
  await assertFails(set(ref(workerDb, `users/${WORKER}/portfolioSchemaVersion`), 1))
  await assertFails(remove(ref(workerDb, `users/${WORKER}/portfolioSchemaVersion`)))
  await assertFails(set(ref(workerDb, `publicProfiles/${WORKER}/portfolioSchemaVersion`), 1))
  await assertFails(remove(ref(workerDb, `publicProfiles/${WORKER}/portfolioSchemaVersion`)))

  const duplicateCreate = await createProfessionalService({
    database: adminDatabase,
    uid: WORKER,
    operationId: 'backend-create-0001',
    input: professionalServiceInput(),
    now: backendNow + 1,
  })
  assert.equal(duplicateCreate.serviceId, createResult.serviceId)
  assert.equal(duplicateCreate.revision, 1)
  assert.equal(duplicateCreate.idempotent, true)
  assert.deepEqual(duplicateCreate.service.fotos, { 0: 'https://images.example.test/service.webp' })
  await expectProfessionalServiceError(createProfessionalService({
    database: adminDatabase,
    uid: WORKER,
    operationId: 'backend-create-0001',
    input: professionalServiceInput({ nome: 'Outro conteúdo' }),
    now: backendNow + 2,
  }), 'professional_service_idempotency_conflict')

  await adminDatabase.ref(`professionalServiceOperations/${WORKER}/backend-create-0001`).remove()
  const recoveredCreate = await createProfessionalService({
    database: adminDatabase,
    uid: WORKER,
    operationId: 'backend-create-0001',
    input: professionalServiceInput(),
    now: backendNow + 3,
  })
  assert.equal(recoveredCreate.serviceId, createResult.serviceId)
  assert.equal(recoveredCreate.idempotent, true, 'retry recupera criação confirmada antes do ledger')

  const simultaneousRetries = await Promise.all([
    createProfessionalService({
      database: adminDatabase,
      uid: 'repeat-owner',
      operationId: 'backend-same-operation',
      input: professionalServiceInput({ nome: 'Repetição simultânea' }),
      now: backendNow + 3,
    }),
    createProfessionalService({
      database: adminDatabase,
      uid: 'repeat-owner',
      operationId: 'backend-same-operation',
      input: professionalServiceInput({ nome: 'Repetição simultânea' }),
      now: backendNow + 3,
    }),
  ])
  assert.equal(simultaneousRetries[0].serviceId, simultaneousRetries[1].serviceId)
  assert.equal(Object.keys((await adminDatabase.ref('professionalServices/repeat-owner').get()).val() || {}).length, 1)

  await expectProfessionalServiceError(createProfessionalService({
    database: adminDatabase,
    uid: WORKER,
    operationId: 'backend-invalid-url-01',
    input: professionalServiceInput({ fotos: { 0: 'blob:https://app.example.test/preview' } }),
    now: backendNow + 4,
  }), 'professional_service_validation_failed')
  await expectProfessionalServiceError(createProfessionalService({
    database: adminDatabase,
    uid: WORKER,
    operationId: 'backend-client-time-01',
    input: { ...professionalServiceInput(), createdAt: 1 },
    now: backendNow + 5,
  }), 'professional_service_managed_or_unknown_field')

  const edited = await editProfessionalService({
    database: adminDatabase,
    uid: WORKER,
    serviceId: createResult.serviceId,
    operationId: 'backend-edit-0001',
    expectedRevision: 1,
    input: { descricao: 'Descrição editada pelo backend.' },
    now: backendNow + 10,
  })
  assert.equal(edited.revision, 2)
  assert.equal(edited.service.createdAt, backendNow)
  const contractSnapshot = buildProfessionalServiceContractSnapshot(createResult.service, {
    professionalId: WORKER,
    capturedAt: backendNow + 9,
  })
  assert.equal(contractSnapshot.sourceRevision, 1)
  assert.equal(contractSnapshot.descricao, createResult.service.descricao)
  assert.notEqual(contractSnapshot.descricao, edited.service.descricao, 'snapshot histórico não acompanha edição posterior')
  await adminDatabase.ref(`professionalServiceOperations/${WORKER}/backend-edit-0001`).update({
    status: 'processing',
    result: null,
    completedAt: null,
    updatedAt: backendNow + 10,
  })
  const duplicateEdit = await editProfessionalService({
    database: adminDatabase,
    uid: WORKER,
    serviceId: createResult.serviceId,
    operationId: 'backend-edit-0001',
    expectedRevision: 1,
    input: { descricao: 'Descrição editada pelo backend.' },
    now: backendNow + 11,
  })
  assert.equal(duplicateEdit.revision, 2)
  assert.equal(duplicateEdit.idempotent, true)
  await expectProfessionalServiceError(editProfessionalService({
    database: adminDatabase,
    uid: WORKER,
    serviceId: createResult.serviceId,
    operationId: 'backend-edit-new-operation',
    expectedRevision: 1,
    input: { descricao: 'Descrição editada pelo backend.' },
    now: backendNow + 12,
  }), 'professional_service_stale_revision')

  const concurrentEdits = await Promise.allSettled([
    editProfessionalService({
      database: adminDatabase,
      uid: WORKER,
      serviceId: createResult.serviceId,
      operationId: 'backend-edit-race-a',
      expectedRevision: 2,
      input: { descricao: 'Atualização concorrente A' },
      now: backendNow + 20,
    }),
    editProfessionalService({
      database: adminDatabase,
      uid: WORKER,
      serviceId: createResult.serviceId,
      operationId: 'backend-edit-race-b',
      expectedRevision: 2,
      input: { descricao: 'Atualização concorrente B' },
      now: backendNow + 21,
    }),
  ])
  assert.equal(concurrentEdits.filter(({ status }) => status === 'fulfilled').length, 1)
  assert.equal(concurrentEdits.filter(({ status }) => status === 'rejected').length, 1)
  const rejectedEdit = concurrentEdits.find(({ status }) => status === 'rejected')
  assert.equal(rejectedEdit.reason.code, 'professional_service_stale_revision')

  const afterRace = await getProfessionalService({
    database: adminDatabase,
    actorUid: WORKER,
    targetUid: WORKER,
    serviceId: createResult.serviceId,
    now: backendNow + 30,
  })
  assert.equal(afterRace.service.revision, 3)
  await expectProfessionalServiceError(deleteProfessionalService({
    database: adminDatabase,
    uid: WORKER,
    serviceId: createResult.serviceId,
    operationId: 'backend-delete-stale',
    expectedRevision: 2,
    now: backendNow + 31,
  }), 'professional_service_stale_revision')

  const deleted = await deleteProfessionalService({
    database: adminDatabase,
    uid: WORKER,
    serviceId: createResult.serviceId,
    operationId: 'backend-delete-0001',
    expectedRevision: 3,
    now: backendNow + 32,
  })
  assert.equal(deleted.deleted, true)
  await adminDatabase.ref(`professionalServiceOperations/${WORKER}/backend-delete-0001`).update({
    status: 'processing',
    result: null,
    completedAt: null,
    updatedAt: backendNow + 32,
  })
  const duplicateDelete = await deleteProfessionalService({
    database: adminDatabase,
    uid: WORKER,
    serviceId: createResult.serviceId,
    operationId: 'backend-delete-0001',
    expectedRevision: 3,
    now: backendNow + 33,
  })
  assert.equal(duplicateDelete.deleted, true)
  assert.equal(duplicateDelete.idempotent, true)

  const deleteRaceService = await createProfessionalService({
    database: adminDatabase,
    uid: WORKER,
    operationId: 'backend-delete-race-create',
    input: professionalServiceInput({ nome: 'Serviço para exclusão concorrente' }),
    now: backendNow + 34,
  })
  const concurrentDeletes = await Promise.allSettled([
    deleteProfessionalService({
      database: adminDatabase,
      uid: WORKER,
      serviceId: deleteRaceService.serviceId,
      operationId: 'backend-delete-race-a',
      expectedRevision: 1,
      now: backendNow + 35,
    }),
    deleteProfessionalService({
      database: adminDatabase,
      uid: WORKER,
      serviceId: deleteRaceService.serviceId,
      operationId: 'backend-delete-race-b',
      expectedRevision: 1,
      now: backendNow + 36,
    }),
  ])
  assert.equal(concurrentDeletes.filter(({ status }) => status === 'fulfilled').length, 1)
  assert.equal(concurrentDeletes.filter(({ status }) => status === 'rejected').length, 1)
  assert.equal(concurrentDeletes.find(({ status }) => status === 'rejected').reason.code, 'professional_service_stale_revision')

  const ownerList = await listProfessionalServices({
    database: adminDatabase,
    actorUid: WORKER,
    targetUid: WORKER,
    now: backendNow + 40,
  })
  assert.equal(ownerList.owner, true)
  assert.equal(ownerList.services.some(({ ativo }) => ativo === false), true)
  const publicList = await listProfessionalServices({
    database: adminDatabase,
    actorUid: OUTSIDER,
    targetUid: WORKER,
    now: backendNow + 40,
  })
  assert.equal(publicList.owner, false)
  assert.equal(publicList.services.every(({ ativo }) => ativo === true), true)
  await expectProfessionalServiceError(getProfessionalService({
    database: adminDatabase,
    actorUid: OUTSIDER,
    targetUid: WORKER,
    serviceId: 'service-inactive',
    now: backendNow + 40,
  }), 'professional_service_not_found')

  await assertFails(set(
    ref(limitOwnerDb, `professionalServices/${LIMIT_OWNER}/client-bypass`),
    newProfessionalService('client-bypass'),
  ))
  const limitResults = await Promise.allSettled([
    createProfessionalService({
      database: adminDatabase,
      uid: LIMIT_OWNER,
      operationId: 'backend-limit-race-a',
      input: professionalServiceInput({ nome: 'Décimo segundo A' }),
      now: backendNow + 50,
    }),
    createProfessionalService({
      database: adminDatabase,
      uid: LIMIT_OWNER,
      operationId: 'backend-limit-race-b',
      input: professionalServiceInput({ nome: 'Décimo segundo B' }),
      now: backendNow + 51,
    }),
  ])
  assert.equal(
    limitResults.filter(({ status }) => status === 'fulfilled').length,
    1,
    'somente uma criação concorrente ocupa a 12ª vaga',
  )
  assert.equal(
    limitResults.filter(({ status }) => status === 'rejected').length,
    1,
    'a outra criação concorrente é rejeitada pelo limite autoritativo',
  )
  const limitRejection = limitResults.find(({ status }) => status === 'rejected')
  assert.equal(limitRejection.reason.code, 'professional_service_limit_reached')
  const limitedCollection = (await adminDatabase.ref(`professionalServices/${LIMIT_OWNER}`).get()).val()
  assert.equal(Object.keys(limitedCollection || {}).length, 12, 'duas criações simultâneas nunca ultrapassam 12')
  const limitWinner = limitResults.find(({ status }) => status === 'fulfilled').value
  const duplicateLimitWinner = await createProfessionalService({
    database: adminDatabase,
    uid: LIMIT_OWNER,
    operationId: limitWinner.service.nome.endsWith('A') ? 'backend-limit-race-a' : 'backend-limit-race-b',
    input: professionalServiceInput({ nome: limitWinner.service.nome }),
    now: backendNow + 52,
  })
  assert.equal(duplicateLimitWinner.serviceId, limitWinner.serviceId)
  assert.equal(Object.keys((await adminDatabase.ref(`professionalServices/${LIMIT_OWNER}`).get()).val() || {}).length, 12)
  const loserIndex = limitResults.findIndex(({ status }) => status === 'rejected')
  await expectProfessionalServiceError(createProfessionalService({
    database: adminDatabase,
    uid: LIMIT_OWNER,
    operationId: loserIndex === 0 ? 'backend-limit-race-a' : 'backend-limit-race-b',
    input: professionalServiceInput({ nome: loserIndex === 0 ? 'Décimo segundo A' : 'Décimo segundo B' }),
    now: backendNow + 53,
  }), 'professional_service_limit_reached')
  assert.equal(Object.keys((await adminDatabase.ref(`professionalServices/${LIMIT_OWNER}`).get()).val() || {}).length, 12)

  await assertSucceeds(update(ref(workerDb, `users/${WORKER}`), {
    online: true,
    lastSeen: Date.now(),
  }), 'perfil preserva escrita legítima não relacionada a recompensas')
  await assertFails(update(ref(workerDb, `users/${WORKER}`), { xp: 9_999 }))
  await assertFails(update(ref(workerDb, `users/${WORKER}`), { moedas: 9_999 }))
  await assertFails(update(ref(workerDb, `users/${WORKER}`), { servicosCorre: 999 }))
  await assertFails(update(ref(workerDb, `users/${WORKER}`), { patente: 5 }))
  await assertFails(update(ref(workerDb, `users/${WORKER}`), { patenteCorre: 5 }))
  await assertFails(update(ref(workerDb, `users/${WORKER}`), { patenteProf: 5 }))
  await assertFails(remove(ref(workerDb, `users/${WORKER}/xp`)), 'campo protegido não pode ser removido')
  await assertFails(set(ref(workerDb, `users/${WORKER}/attendanceRewardClaims/order-forged`), {
    version: 1,
    pedidoId: 'order-forged',
    mode: 'corre',
  }))
  await assertFails(update(ref(workerDb, `publicProfiles/${WORKER}`), {
    servicosCorre: 999,
    completedServices: 999,
  }), 'cliente antigo não altera a contagem pública de serviços')
  await assertFails(update(ref(workerDb, `publicProfiles/${WORKER}`), {
    'reputation/completedServices': 999,
  }), 'cliente antigo não altera a reputação pública')
  await assertFails(update(ref(workerDb, `missoes/${WORKER}/2026-10-18`), {
    entregou: 999,
    xp: 9_999,
    moedas: 9_999,
  }))
  await assertFails(set(ref(workerDb, `missoes/${WORKER}/2026-10-19`), {
    entregou: 1,
    xp: 10,
    moedas: 4,
  }))
  await assertFails(set(
    ref(workerDb, 'pedidos/order-final/atendimento/recompensasContabilizadas'),
    true,
  ))
  await assertFails(set(
    ref(workerDb, 'pedidos/order-final/atendimento/recompensasContabilizadasEm'),
    Date.now(),
  ))
  await assertFails(set(
    ref(clientDb, 'privateRequests/private-final/atendimento/recompensasContabilizadas'),
    true,
  ), 'cliente não marca pedido privado como contabilizado')
  await assertFails(update(ref(clientDb, 'pedidos/order-flow'), {
    criadoEmServer: Date.now(),
  }), 'cliente não altera o timestamp server-side de criação')
  await assertFails(update(ref(workerDb, 'pedidos/order-flow'), {
    criadoEmServer: Date.now(),
  }), 'profissional não antecipa a elegibilidade alterando o timestamp server-side')
  await assertFails(get(ref(workerDb, 'attendanceRewardGrants/server-grant')))
  await assertFails(get(ref(clientDb, `stagingSubscriptionFixtures/${CLIENT}/client`)))
  await assertFails(get(ref(workerDb, `stagingSubscriptionFixtures/${CLIENT}/client`)))
  await assertFails(get(ref(anonymousDb, `stagingSubscriptionFixtures/${CLIENT}/client`)))
  await assertFails(set(ref(clientDb, `stagingSubscriptionFixtures/${CLIENT}/client/status`), 'active'))
  await assertFails(set(ref(workerDb, `stagingSubscriptionFixtures/${WORKER}/client`), {
    status: 'active',
    expiresAt: Date.now() + 60_000,
  }))

  await assertSucceeds(get(ref(clientDb, 'pedidos/order-flow')))
  await assertSucceeds(get(ref(workerDb, 'pedidos/order-flow')))
  await assertFails(get(ref(outsiderDb, 'pedidos/order-flow')))
  await assertFails(get(ref(clientDb, 'pedidos')), 'usuário comum não enumera pedidos privados')

  await assertFails(set(ref(clientDb, 'pedidos/client-created'), {
    id: 'client-created',
    status: 'aberto',
    criador: actor(CLIENT, 'Cliente A'),
  }))
  for (const orderId of ['order-open', 'order-flow', 'order-final']) {
    await assertFails(remove(ref(clientDb, `pedidos/${orderId}`)), `cliente não exclui ${orderId}`)
    await assertFails(remove(ref(workerDb, `pedidos/${orderId}`)), `profissional não exclui ${orderId}`)
  }

  const openEditTime = Date.now()
  await assertSucceeds(update(ref(clientDb, 'pedidos/order-open'), {
    titulo: 'Pedido aberto editado',
    descricao: 'Descrição permitida',
    valor: 120,
    atualizadoEm: openEditTime,
    atualizadoEmServer: openEditTime,
  }))
  await assertFails(update(ref(workerDb, 'pedidos/order-open'), { titulo: 'alteração indevida' }))
  await assertFails(update(ref(clientDb, 'pedidos/order-flow'), { titulo: 'não edita após aceite' }))
  await assertFails(update(ref(clientDb, 'pedidos/order-flow'), { 'criador/id': OUTSIDER }))
  await assertFails(update(ref(workerDb, 'pedidos/order-flow'), { 'aceite/id': OUTSIDER }))
  await assertFails(update(ref(clientDb, 'pedidos/order-flow'), { campoInesperado: true }))
  await assertFails(update(ref(clientDb, 'pedidos/order-flow'), { status: 'finalizado' }))

  const chatTime = Date.now()
  await assertSucceeds(set(ref(clientDb, 'chats/order-chat/message-client'), message(CLIENT, 'Cliente A', chatTime)))
  await assertSucceeds(set(ref(workerDb, 'chats/order-chat/message-worker'), message(WORKER, 'Profissional B', chatTime + 1)))
  await assertFails(set(ref(outsiderDb, 'chats/order-chat/message-outsider'), message(OUTSIDER, 'Terceiro', chatTime + 2)))
  await assertFails(set(ref(clientDb, 'chats/order-chat/message-spoof'), message(WORKER, 'Profissional B', chatTime + 3)))

  const voiceMessage = {
    ...message(CLIENT, 'Cliente A', chatTime), tipo: 'audio', texto: '', duracao: 2,
    anexo: { tipo: 'audio', url: 'data:audio/webm;base64,GkXfo0KChHdlYm0=', nome: 'audio.webm', mime: 'audio/webm', tamanho: 11, storage: 'database_mvp' },
  }
  const voicePath = 'chats/order-chat/voice-client'
  await assertSucceeds(set(ref(clientDb, voicePath), voiceMessage))
  assert.equal((await assertSucceeds(get(ref(workerDb, voicePath)))).val().anexo.url, voiceMessage.anexo.url)
  await assertFails(get(ref(outsiderDb, voicePath)))
  await assertFails(get(ref(anonymousDb, voicePath)))
  await assertFails(set(ref(outsiderDb, 'chats/order-chat/voice-outsider'), { ...voiceMessage, userId: OUTSIDER }))
  await assertFails(set(ref(workerDb, 'chats/order-chat/voice-spoof'), voiceMessage))
  await assertFails(set(ref(clientDb, voicePath), { ...voiceMessage, duracao: 3 }))
  for (const anexo of [
    { ...voiceMessage.anexo, url: 'https://example.com/audio.webm' },
    { ...voiceMessage.anexo, url: 'blob:https://example.com/audio-id' },
    { ...voiceMessage.anexo, tamanho: 921601 },
  ]) await assertFails(set(ref(clientDb, 'chats/order-chat/invalid-voice'), { ...voiceMessage, anexo }))

  const negotiationPath = 'pedidos/order-flow/atendimento/negociacao'
  const changePrice = (uid, command) => changeAttendanceNegotiation({ database: adminDatabase, uid, command })
  const offer = (proposalId, amountCents, overrides = {}) => ({
    attendanceId: 'order-flow', kind: 'pedido', action: 'propose', expectedRevision: 0, proposalId, amountCents, ...overrides,
  })
  const decision = (command, action, expectedRevision) => ({
    attendanceId: command.attendanceId, kind: command.kind, proposalId: command.proposalId, action, expectedRevision,
  })
  const lead = offer('price_proposal_first_A', 10590)
  const other = offer('price_proposal_first_B', 11099)
  await adminDatabase.ref(negotiationPath).set({ versao: 1, revisao: 0 })
  await assert.rejects(changePrice(OUTSIDER, lead), { code: 'negotiation_not_authorized' })
  await assert.rejects(changePrice(CLIENT, lead), { code: 'negotiation_not_authorized' })
  await assert.rejects(changePrice(WORKER, { ...lead, amountCents: 10.59 }), { code: 'invalid_service_amount' })
  const concurrentOffers = await Promise.allSettled([changePrice(WORKER, lead), changePrice(WORKER, other)])
  assert.equal(concurrentOffers.filter((result) => result.status === 'fulfilled').length, 1)
  assert.equal(concurrentOffers.find((result) => result.status === 'rejected').reason.code, 'negotiation_changed')
  const winningOffer = concurrentOffers[0].status === 'fulfilled' ? lead : other
  const pendingPrice = (await assertSucceeds(get(ref(clientDb, negotiationPath)))).val()
  assert.equal(pendingPrice.pendenteId, winningOffer.proposalId)
  assert.deepEqual(Object.keys(pendingPrice.propostas), [winningOffer.proposalId])
  assert.equal((await changePrice(WORKER, winningOffer)).duplicate, true)
  assert.equal(attendanceEarning((await adminDatabase.ref('pedidos/order-flow').get()).val(), 'pedido'), null)
  await assertFails(get(ref(outsiderDb, negotiationPath)))
  await assertFails(get(ref(anonymousDb, negotiationPath)))
  await assertFails(remove(ref(clientDb, negotiationPath)))
  await assertFails(set(ref(workerDb, `${negotiationPath}/acordoId`), winningOffer.proposalId))
  await assertFails(update(ref(clientDb), {
    [`${negotiationPath}/propostas/${winningOffer.proposalId}/status`]: 'aceita',
    'pedidos/order-flow/atualizadoEm': Date.now(),
  }))

  const accept = decision(winningOffer, 'accept', 1)
  await assert.rejects(changePrice(WORKER, accept), { code: 'negotiation_not_authorized' })
  const concurrentAcceptances = await Promise.all([changePrice(CLIENT, accept), changePrice(CLIENT, accept)])
  assert.deepEqual(concurrentAcceptances.map((result) => result.duplicate).sort(), [false, true])
  assert.equal(concurrentAcceptances[0].negotiation.revisao, 2)
  const proposalWrites = await Promise.all(concurrentAcceptances.map((result) =>
    storeAttendanceProposalNotification(adminDatabase, accept, result.negotiation),
  ))
  assert.deepEqual(proposalWrites.sort(), [false, true])
  const professionalNotices = (await adminDatabase.ref(`notifications/${WORKER}`).get()).val()
  const savedProposals = Object.entries(professionalNotices).filter(([, item]) =>
    item.tipo === 'proposta_aceita' && item.proposalId === winningOffer.proposalId,
  )
  assert.equal(savedProposals.length, 1)
  const [proposalNoticeId, proposalNotice] = savedProposals[0]
  assert.equal(proposalNotice.action.screen, 'chat')
  assert.equal(proposalNotice.fromUid, CLIENT)
  assert.equal(proposalNotice.toUid, WORKER)
  assert.equal(proposalNotice.criadoEm, concurrentAcceptances[0].negotiation.propostas[winningOffer.proposalId].respondidaEm)
  const proposalNoticePath = `notifications/${WORKER}/${proposalNoticeId}`
  await assertFails(get(ref(outsiderDb, proposalNoticePath)))
  await assertFails(set(ref(clientDb, `notifications/${WORKER}/forged-proposal`), { ...proposalNotice, id: 'forged-proposal', eventId: 'forged-proposal' }))
  await adminDatabase.ref(proposalNoticePath).child('read').set(true)
  assert.equal(await storeAttendanceProposalNotification(adminDatabase, accept, concurrentAcceptances[0].negotiation), false)
  assert.equal((await adminDatabase.ref(proposalNoticePath).get()).val().read, true)

  const soundPreferencePath = `users/${WORKER}/settings/ui/notificationSoundEnabled`
  await assertSucceeds(set(ref(workerDb, soundPreferencePath), false))
  await assertFails(set(ref(outsiderDb, soundPreferencePath), true))
  await assertFails(get(ref(outsiderDb, soundPreferencePath)))
  assert.equal((await assertSucceeds(get(ref(workerDb, soundPreferencePath)))).val(), false)
  const effectsPath = `users/${WORKER}/settings/ui/chatEffectsEnabled`
  await assertSucceeds(set(ref(workerDb, effectsPath), false))
  await assertFails(set(ref(outsiderDb, effectsPath), true))
  await assertFails(get(ref(outsiderDb, effectsPath)))
  assert.equal((await assertSucceeds(get(ref(workerDb, effectsPath)))).val(), false)
  assert.equal(attendanceEarning((await adminDatabase.ref('pedidos/order-flow').get()).val(), 'pedido').amountCents, winningOffer.amountCents)
  const amendment = offer('price_proposal_update_A', 15000, { expectedRevision: 2 })
  await changePrice(WORKER, amendment)
  const replacement = offer('price_proposal_update_B', 17000, { expectedRevision: 3 })
  await changePrice(WORKER, replacement)
  await assert.rejects(changePrice(CLIENT, decision(amendment, 'accept', 3)), { code: 'negotiation_changed' })
  const refused = (await changePrice(CLIENT, decision(replacement, 'reject', 4))).negotiation
  assert.equal(refused.propostas[amendment.proposalId].status, 'substituida')
  assert.equal(refused.propostas[replacement.proposalId].status, 'recusada')
  assert.equal(refused.acordoId, winningOffer.proposalId)
  const finalOffer = offer('price_proposal_update_C', 16501, { expectedRevision: 5 })
  await changePrice(WORKER, finalOffer)
  const revisedAgreement = (await changePrice(CLIENT, decision(finalOffer, 'accept', 6))).negotiation
  assert.equal(revisedAgreement.acordoId, finalOffer.proposalId)
  assert.equal(revisedAgreement.propostas[winningOffer.proposalId].valorCentavos, winningOffer.amountCents)
  assert.equal(revisedAgreement.propostas[winningOffer.proposalId].status, 'aceita')

  const schedulePath = 'privateRequests/private-price'
  await adminDatabase.ref(schedulePath).set({
    id: 'private-price', tipo: 'agendamento', status: 'agendado', clienteId: CLIENT, profissionalId: WORKER, data: '2026-12-10', hora: '09:00',
    privado: true, publico: false, valor: 'Sob orçamento', atendimento: { negociacao: { versao: 1, revisao: 0 } },
  })
  const scheduledVoice = 'chats/private-price/voice-worker'
  const mp4Message = {
    ...voiceMessage, ...message(WORKER, 'Profissional B'), tipo: 'audio', duracao: 2,
    anexo: { ...voiceMessage.anexo, mime: 'audio/mp4', url: 'data:audio/mp4;base64,AAAAEGZ0eXBNNEEgAAAAAA==', nome: 'audio.m4a', tamanho: 16 },
  }
  await assertSucceeds(set(ref(workerDb, scheduledVoice), mp4Message))
  assert.equal((await assertSucceeds(get(ref(clientDb, scheduledVoice)))).val().anexo.mime, 'audio/mp4')
  await assertFails(get(ref(outsiderDb, scheduledVoice)))
  const scheduleOffer = offer('price_proposal_private_A', 12500, { attendanceId: 'private-price', kind: 'privateRequest' })
  await assert.rejects(changePrice(WORKER, scheduleOffer), { code: 'negotiation_not_authorized' })
  await adminDatabase.ref('privateRequestResponses/private-price').set({
    requestId: 'private-price', status: 'agendado', previousStatus: 'pendente', clienteId: CLIENT, profissionalId: WORKER, committed: true, respondedBy: WORKER,
  })
  await changePrice(WORKER, scheduleOffer)
  await changePrice(CLIENT, decision(scheduleOffer, 'accept', 1))
  const savedSchedule = (await assertSucceeds(get(ref(clientDb, schedulePath)))).val()
  await assertFails(get(ref(outsiderDb, `${schedulePath}/atendimento/negociacao`)))
  await assertFails(set(ref(workerDb, `${schedulePath}/atendimento/negociacao/revisao`), 99))
  assert.deepEqual(attendanceEarning(savedSchedule, 'privateRequest'), {
    state: 'previsto', amountCents: 12500, date: Date.parse('2026-12-10T09:00:00-03:00'),
  })

  const pricedService = await createProfessionalService({
    database: adminDatabase, uid: WORKER, operationId: 'priced-service-emulator-A',
    input: professionalServiceInput({ modalidadePreco: 'estimado', precoCentavos: 13501 }),
  })
  assert.equal(pricedService.service.precoCentavos, 13501)
  const pricedPath = `professionalServices/${WORKER}/${pricedService.service.id}`
  assert.equal((await assertSucceeds(get(ref(outsiderDb, pricedPath)))).val().modalidadePreco, 'estimado')
  await assertFails(set(ref(workerDb, `${pricedPath}/precoCentavos`), 2))
  const quoteService = await editProfessionalService({
    database: adminDatabase, uid: WORKER, serviceId: pricedService.service.id, expectedRevision: 1,
    operationId: 'priced-service-emulator-B', input: { modalidadePreco: 'sob_orcamento' },
  })
  assert.equal(quoteService.service.faixaPreco, 'Sob orçamento')
  assert.equal(quoteService.service.precoCentavos, undefined)

  const enRouteTime = Date.now()
  const enRouteActor = actor(WORKER, 'Profissional B')
  await assertFails(update(ref(workerDb), {
    'pedidos/order-flow/status': 'a_caminho',
    'pedidos/order-flow/atualizadoEm': enRouteTime,
  }))
  await assertSucceeds(update(ref(workerDb), {
    'pedidos/order-flow/status': 'a_caminho',
    'pedidos/order-flow/atendimento/aCaminhoEm': enRouteTime,
    'pedidos/order-flow/atendimento/aCaminhoPor': enRouteActor,
    'pedidos/order-flow/aCaminhoEm': enRouteTime,
    'pedidos/order-flow/aCaminhoPor': enRouteActor,
    'pedidos/order-flow/atualizadoEm': enRouteTime,
    'pedidos/order-flow/atualizadoEmServer': enRouteTime,
  }))
  await assertFails(update(ref(clientDb), {
    'pedidos/order-flow/status': 'chegou',
    'pedidos/order-flow/atendimento/chegouEm': enRouteTime + 1,
    'pedidos/order-flow/atendimento/chegouPor': actor(CLIENT, 'Cliente A'),
    'pedidos/order-flow/chegouEm': enRouteTime + 1,
    'pedidos/order-flow/chegouPor': actor(CLIENT, 'Cliente A'),
  }))

  const arrivedTime = enRouteTime + 2
  await assertSucceeds(update(ref(workerDb), {
    'pedidos/order-flow/status': 'chegou',
    'pedidos/order-flow/atendimento/chegouEm': arrivedTime,
    'pedidos/order-flow/atendimento/chegouPor': enRouteActor,
    'pedidos/order-flow/chegouEm': arrivedTime,
    'pedidos/order-flow/chegouPor': enRouteActor,
    'pedidos/order-flow/atualizadoEm': arrivedTime,
    'pedidos/order-flow/atualizadoEmServer': arrivedTime,
  }))

  const requestedTime = arrivedTime + 2
  await assertSucceeds(update(ref(workerDb), {
    'pedidos/order-flow/status': 'aguardando_confirmacao',
    'pedidos/order-flow/atendimento/finalizacaoSolicitadaEm': requestedTime,
    'pedidos/order-flow/atendimento/finalizacaoSolicitadaPor': enRouteActor,
    'pedidos/order-flow/finalizacaoSolicitadaEm': requestedTime,
    'pedidos/order-flow/finalizacaoSolicitadaPor': enRouteActor,
    'pedidos/order-flow/atualizadoEm': requestedTime,
    'pedidos/order-flow/atualizadoEmServer': requestedTime,
  }))
  await assertFails(update(ref(workerDb), {
    'pedidos/order-flow/status': 'finalizado',
    'pedidos/order-flow/atendimento/finalizadoEm': requestedTime + 1,
    'pedidos/order-flow/atendimento/finalizadoPor': enRouteActor,
    'pedidos/order-flow/finalizadoEm': requestedTime + 1,
    'pedidos/order-flow/finalizadoPor': enRouteActor,
    'pedidos/order-flow/avaliacaoPendente': true,
  }))

  const finalizedTime = requestedTime + 2
  const clientActor = actor(CLIENT, 'Cliente A')
  await assertSucceeds(update(ref(clientDb), {
    'pedidos/order-flow/status': 'finalizado',
    'pedidos/order-flow/atendimento/finalizadoEm': finalizedTime,
    'pedidos/order-flow/atendimento/finalizadoPor': clientActor,
    'pedidos/order-flow/finalizadoEm': finalizedTime,
    'pedidos/order-flow/finalizadoPor': clientActor,
    'pedidos/order-flow/avaliacaoPendente': true,
    'pedidos/order-flow/atualizadoEm': finalizedTime,
    'pedidos/order-flow/atualizadoEmServer': finalizedTime,
  }))
  await assertFails(update(ref(clientDb, 'pedidos/order-flow'), { descricao: 'mutação após finalização' }))
  await assertFails(remove(ref(clientDb, 'pedidos/order-flow')))
  const completedPrice = (await assertSucceeds(get(ref(workerDb, 'pedidos/order-flow')))).val()
  assert.equal(completedPrice.status, 'finalizado')
  assert.deepEqual(completedPrice.atendimento.negociacao, revisedAgreement)
  assert.deepEqual(attendanceEarning(completedPrice, 'pedido'), {
    state: 'realizado', amountCents: finalOffer.amountCents, date: finalizedTime,
  })
  await assert.rejects(changePrice(WORKER, offer('price_proposal_closed_A', 11000, { expectedRevision: 7 })), {
    code: 'attendance_closed_for_negotiation',
  })

  const cancelOffer = offer('price_proposal_cancel_A', 10900, { attendanceId: 'order-cancel' })
  await changePrice(WORKER, cancelOffer)
  const cancelTime = Date.now()
  await assertFails(update(ref(outsiderDb), {
    'pedidos/order-cancel/status': 'cancelado',
    'pedidos/order-cancel/canceladoEm': cancelTime,
  }))
  const cancelRace = await Promise.allSettled([changePrice(CLIENT, decision(cancelOffer, 'accept', 1)), assertSucceeds(update(ref(clientDb), {
    'pedidos/order-cancel/status': 'cancelado',
    'pedidos/order-cancel/atendimento/canceladoEm': cancelTime,
    'pedidos/order-cancel/atendimento/canceladoPor': clientActor,
    'pedidos/order-cancel/canceladoEm': cancelTime,
    'pedidos/order-cancel/canceladoPor': clientActor,
    'pedidos/order-cancel/canceladoNaEtapa': 'aceito',
    'pedidos/order-cancel/motivoCodigo': 'cliente_desistiu',
    'pedidos/order-cancel/motivo': 'Cliente desistiu do atendimento',
    'pedidos/order-cancel/atualizadoEm': cancelTime,
    'pedidos/order-cancel/atualizadoEmServer': cancelTime,
  }))])
  assert.equal(cancelRace[1].status, 'fulfilled')
  if (cancelRace[0].status === 'rejected') assert.equal(cancelRace[0].reason.code, 'attendance_closed_for_negotiation')
  const cancelledPrice = (await adminDatabase.ref('pedidos/order-cancel').get()).val()
  assert.equal(cancelledPrice.status, 'cancelado')
  assert.equal(attendanceEarning(cancelledPrice, 'pedido'), null)
  await assert.rejects(changePrice(WORKER, offer('price_proposal_closed_B', 11000, { attendanceId: 'order-cancel', expectedRevision: cancelledPrice.atendimento.negociacao.revisao })), {
    code: 'attendance_closed_for_negotiation',
  })
  await assertFails(set(ref(clientDb, 'chats/order-cancel/message-after-cancel'), message(CLIENT, 'Cliente A')))
  await assertFails(set(ref(clientDb, 'chats/order-cancel/voice-after-cancel'), { ...voiceMessage, ...message(CLIENT, 'Cliente A'), tipo: 'audio', duracao: 2 }))

  const forgedNotification = {
    id: 'forged',
    tipo: 'pedido_aceito',
    titulo: 'Título falso',
    mensagem: 'Mensagem falsa',
    pedidoId: 'order-flow',
    fromUid: WORKER,
    toUid: CLIENT,
    lida: false,
  }
  await assertFails(set(ref(workerDb, 'notifications/client-A/forged-worker'), forgedNotification))
  await assertFails(set(ref(clientDb, 'notifications/client-A/forged-recipient'), forgedNotification))
  await assertFails(set(ref(workerDb, 'notificacoes/client-A/forged-worker'), forgedNotification))
  await assertFails(set(ref(clientDb, 'notificacoes/client-A/forged-recipient'), forgedNotification))
  await assertFails(get(ref(outsiderDb, 'notifications/client-A/server-existing')))

  const readTime = Date.now()
  for (const rootName of ['notifications', 'notificacoes']) {
    await assertSucceeds(update(ref(clientDb, `${rootName}/client-A/server-existing`), {
      lida: true,
      read: true,
      lidaEm: readTime,
      vistoEm: readTime,
    }))
    await assertFails(update(ref(clientDb, `${rootName}/client-A/server-existing`), { titulo: 'Título alterado' }))
    await assertFails(remove(ref(clientDb, `${rootName}/client-A/server-existing`)))
  }

  const mirroredNotice = (await adminDatabase.ref(`notifications/${CLIENT}/server-existing`).get()).val()
  const nextEvent = { ...mirroredNotice, id: 'next-notice', eventId: 'next-notice', lida: false, read: false }
  delete nextEvent.lidaEm
  delete nextEvent.vistoEm
  await adminDatabase.ref().update({
    [`notifications/${CLIENT}/next-notice`]: nextEvent,
    [`notificacoes/${CLIENT}/next-notice`]: nextEvent,
  })

  const markAllReads = {}
  for (const rootName of ['notifications', 'notificacoes']) {
    const path = `${rootName}/${CLIENT}/next-notice`
    markAllReads[`${path}/lida`] = true
    markAllReads[`${path}/read`] = true
    markAllReads[`${path}/lidaEm`] = serverTimestamp()
    markAllReads[`${path}/vistoEm`] = serverTimestamp()
    const ownFeed = query(ref(clientDb, `${rootName}/${CLIENT}`), limitToLast(80))
    const otherFeed = query(ref(workerDb, `${rootName}/${CLIENT}`), limitToLast(80))
    assert.equal((await assertSucceeds(get(ownFeed))).child('next-notice/read').val(), false)
    await assertFails(get(otherFeed))
  }
  await assertFails(update(ref(workerDb), markAllReads))
  await assertFails(update(ref(clientDb), { ...markAllReads, [`${proposalNoticePath}/read`]: true }))
  assert.equal((await get(ref(clientDb, `notifications/${CLIENT}/next-notice/read`))).val(), false)

  await assertSucceeds(update(ref(clientDb), markAllReads))
  for (const rootName of ['notifications', 'notificacoes']) {
    const marked = (await get(ref(clientDb, `${rootName}/${CLIENT}/next-notice`))).val()
    assert.equal(marked.read, true)
    assert.equal(marked.lida, true)
    assert.equal(marked.titulo, nextEvent.titulo)
    assert.ok(marked.lidaEm >= readTime && marked.vistoEm >= readTime)
  }

  const pushTokenKey = 'local-emulator-token-key'
  const pushRegistration = {
    [`users/${CLIENT}/notificacoes`]: true,
    [`users/${CLIENT}/push`]: {
      enabled: true,
      permission: 'granted',
      provider: 'firebase_messaging',
      tokenKey: pushTokenKey,
      updatedAt: serverTimestamp(),
      userAgent: 'Emulator',
      standalone: false,
      language: 'pt-BR',
      origin: 'https://staging.example.test',
    },
    [`users/${CLIENT}/profile/notificacoes`]: true,
    [`users/${CLIENT}/profile/pushNotifications`]: {
      enabled: true,
      permission: 'granted',
      provider: 'firebase_messaging',
      tokenKey: pushTokenKey,
      updatedAt: serverTimestamp(),
    },
    [`userPrivate/${CLIENT}/push`]: {
      enabled: true,
      permission: 'granted',
      provider: 'firebase_messaging',
      tokenKey: pushTokenKey,
      updatedAt: serverTimestamp(),
      userAgent: 'Emulator',
      standalone: false,
      language: 'pt-BR',
      origin: 'https://staging.example.test',
    },
    [`userPrivate/${CLIENT}/pushTokens/${pushTokenKey}`]: {
      token: 'fake-emulator-token-never-sent',
      enabled: true,
      active: true,
      provider: 'firebase_messaging',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      userAgent: 'Emulator',
      standalone: false,
      language: 'pt-BR',
      origin: 'https://staging.example.test',
    },
  }
  await assertFails(get(ref(clientDb, `stagingHomologationAccounts/${CLIENT}`)))
  await assertFails(set(ref(clientDb, `stagingHomologationAccounts/${CLIENT}`), true))
  await assertFails(set(ref(clientDb, `stagingHomologationOrders/${CLIENT}/earlier-order`), true))
  await assertSucceeds(update(ref(clientDb), pushRegistration))
  await assertFails(update(ref(workerDb), pushRegistration))
  await assertFails(get(ref(workerDb, `userPrivate/${CLIENT}/pushTokens/${pushTokenKey}`)))
  const ownPushToken = await assertSucceeds(get(ref(clientDb, `userPrivate/${CLIENT}/pushTokens/${pushTokenKey}`)))
  assert.equal(ownPushToken.val()?.token, 'fake-emulator-token-never-sent')

  const pushV2Uid = 'push-v2-owner'
  const pushV2TokenA = `push-v2-token-a-${'a'.repeat(48)}`
  const pushV2TokenB = `push-v2-token-b-${'b'.repeat(48)}`
  const [registeredA, registeredB] = await Promise.all([
    registerPushDevice({
      database: adminDatabase,
      uid: pushV2Uid,
      token: pushV2TokenA,
      device: { origin: 'https://staging.example.test', language: 'pt-BR' },
      now: baseTime + 20,
    }),
    registerPushDevice({
      database: adminDatabase,
      uid: pushV2Uid,
      token: pushV2TokenB,
      device: { origin: 'https://staging.example.test', language: 'pt-BR' },
      now: baseTime + 21,
    }),
  ])
  assert.notEqual(registeredA.deviceId, registeredB.deviceId)
  const concurrentPushState = await getPushDeviceState({
    database: adminDatabase,
    uid: pushV2Uid,
    deviceId: registeredA.deviceId,
  })
  assert.equal(concurrentPushState.activeDeviceCount, 2, 'duas ativações concorrentes preservam ambos os dispositivos')
  assert.equal(concurrentPushState.registered, true)

  const repeatedRegistration = await registerPushDevice({
    database: adminDatabase,
    uid: pushV2Uid,
    token: pushV2TokenA,
    device: { origin: 'https://staging.example.test', language: 'pt-BR' },
    now: baseTime + 22,
  })
  assert.equal(repeatedRegistration.deviceId, registeredA.deviceId)
  assert.equal(repeatedRegistration.idempotent, true)
  assert.equal(repeatedRegistration.activeDeviceCount, 2, 'registro repetido não duplica o dispositivo')

  const disabledA = await disablePushDevice({
    database: adminDatabase,
    uid: pushV2Uid,
    deviceId: registeredA.deviceId,
    now: baseTime + 23,
  })
  assert.equal(disabledA.activeDeviceCount, 1, 'desativação afeta somente o dispositivo informado')
  const deviceBState = await getPushDeviceState({
    database: adminDatabase,
    uid: pushV2Uid,
    deviceId: registeredB.deviceId,
  })
  assert.equal(deviceBState.registered, true)
  const repeatedDisable = await disablePushDevice({
    database: adminDatabase,
    uid: pushV2Uid,
    deviceId: registeredA.deviceId,
    now: baseTime + 24,
  })
  assert.equal(repeatedDisable.idempotent, true)
  assert.equal(repeatedDisable.activeDeviceCount, 1)

  const legacyPushUid = 'push-v2-legacy-owner'
  const legacyPushToken = `legacy-push-token-${'c'.repeat(48)}`
  await adminDatabase.ref(`userPrivate/${legacyPushUid}/pushTokens/legacy-token-key`).set({
    token: legacyPushToken,
    enabled: true,
    active: true,
    provider: 'firebase_messaging',
    createdAt: baseTime,
  })
  const upgradedLegacyDevice = await registerPushDevice({
    database: adminDatabase,
    uid: legacyPushUid,
    token: legacyPushToken,
    device: { origin: 'https://staging.example.test' },
    now: baseTime + 25,
  })
  assert.match(upgradedLegacyDevice.deviceId, /^[a-f0-9]{64}$/)
  const legacyTokensAfterRegistration = (
    await adminDatabase.ref(`userPrivate/${legacyPushUid}/pushTokens`).get()
  ).val()
  assert.deepEqual(Object.keys(legacyTokensAfterRegistration), ['legacy-token-key'])
  assert.equal(legacyTokensAfterRegistration['legacy-token-key'].token, legacyPushToken)
  assert.equal(legacyTokensAfterRegistration['legacy-token-key'].deviceId, upgradedLegacyDevice.deviceId)

  const recoverableUid = 'push-v2-recoverable-owner'
  const recoverableToken = `recoverable-push-token-${'d'.repeat(48)}`
  let failProjectionOnce = true
  const recoverableDatabase = {
    ref(path) {
      if (path !== undefined) return adminDatabase.ref(path)
      return {
        update: async (updates) => {
          if (failProjectionOnce) {
            failProjectionOnce = false
            throw new Error('simulated_projection_failure')
          }
          return adminDatabase.ref().update(updates)
        },
      }
    },
  }
  await assert.rejects(registerPushDevice({
    database: recoverableDatabase,
    uid: recoverableUid,
    token: recoverableToken,
    device: { origin: 'https://staging.example.test' },
    now: baseTime + 26,
  }), /simulated_projection_failure/)
  const recoveredRegistration = await registerPushDevice({
    database: recoverableDatabase,
    uid: recoverableUid,
    token: recoverableToken,
    device: { origin: 'https://staging.example.test' },
    now: baseTime + 27,
  })
  assert.equal(recoveredRegistration.idempotent, true)
  assert.equal(recoveredRegistration.activeDeviceCount, 1, 'repetição recupera projeção sem duplicar token')

  const finalSnapshot = await assertSucceeds(get(ref(clientDb, 'pedidos/order-flow/status')))
  assert.equal(finalSnapshot.val(), 'finalizado')
  const profileOwner = 'account-settings-owner'
  const profileOwnerDb = testEnv.authenticatedContext(profileOwner).database()
  const privateAccount = {
    nome: 'Profissional de exemplo', portfolioSchemaVersion: 2, online: true,
    profile: { profissional: { whatsapp: '21900000000' } },
    clientFreeOrderUsed: true,
  }
  const publicAccount = {
    uid: profileOwner, id: profileOwner, nome: 'Profissional de exemplo', cidade: 'Nova Iguaçu',
    createdAt: baseTime, updatedAt: baseTime, atualizadoEm: baseTime, profileVisible: true,
    profileStatus: 'active', isProfissional: true, primaryCategoryId: 'reparos',
    profissional: { ativo: true, titulo: 'Reparos', descricao: '', preco: '', regiao: 'Nova Iguaçu', experiencia: '', statusProfissional: 'disponivel', ocupadoAte: '', agendaAberta: true },
    agendaAberta: true, portfolioSchemaVersion: 2,
  }
  const privateAccountPath = `users/${profileOwner}`
  const publicAccountPath = `publicProfiles/${profileOwner}`
  await adminDatabase.ref().update({ [privateAccountPath]: privateAccount, [publicAccountPath]: publicAccount })
  const setPreference = async (setting, value) => {
    const [account, profile] = await Promise.all([
      adminDatabase.ref(privateAccountPath).get(), adminDatabase.ref(publicAccountPath).get(),
    ])
    const changes = buildAccountPreferenceUpdates({
      uid: profileOwner, account: account.val(), publicProfile: profile.val(), setting, value, timestamp: serverTimestamp(),
    })
    await assertFails(update(ref(outsiderDb), changes))
    await assertSucceeds(update(ref(profileOwnerDb), changes)).catch((cause) => { throw new Error(`Preferência do proprietário falhou: ${setting}`, { cause }) })
  }
  await setPreference('acceptNewServices', false)
  await setPreference('notification:messages', false)
  assert.equal((await adminDatabase.ref(publicAccountPath).get()).val().agendaAberta, true)
  const pausedAccount = (await adminDatabase.ref(privateAccountPath).get()).val()
  assert.equal(acceptsImmediateWork(pausedAccount), false)
  assert.equal(pausedAccount.online, true)
  assert.equal(pausedAccount.clientFreeOrderUsed, true)
  assert.equal(pausedAccount.portfolioSchemaVersion, 2)
  await setPreference('agendaAberta', false)
  await setPreference('allowPublicContact', true)
  assert.equal((await adminDatabase.ref(`${publicAccountPath}/profWhats`).get()).val(), '21900000000')
  await setPreference('allowPublicContact', false)
  await setPreference('showOnlineStatus', false)
  await setPreference('profileVisible', false)
  const hiddenProfile = (await adminDatabase.ref(publicAccountPath).get()).val()
  assert.equal(hiddenProfile.profileVisible, false)
  assert.equal(hiddenProfile.showOnlineStatus, false)
  assert.equal(hiddenProfile.agendaAberta, false)
  assert.equal(hiddenProfile.profWhats, undefined)
  assert.equal(hiddenProfile.profissional.whatsapp, undefined)
  assert.equal(hiddenProfile.portfolioSchemaVersion, 2)
  await setPreference('profileVisible', true)
  assert.equal((await adminDatabase.ref(`${publicAccountPath}/profileVisible`).get()).val(), true)
  const favoritesPath = `${privateAccountPath}/settings/favoriteProfessionals`
  await assertSucceeds(set(ref(profileOwnerDb, `${favoritesPath}/${WORKER}`), true))
  await assertFails(get(ref(outsiderDb, favoritesPath)))
  await assertFails(set(ref(outsiderDb, `${favoritesPath}/${OUTSIDER}`), true))

  const favoritesSeed = Object.fromEntries(Array.from({ length: FAVORITE_LIMIT - 1 }, (_, index) => [`test-favorite-${index}`, true]))
  favoritesSeed['invalid legacy key'] = false
  await adminDatabase.ref(favoritesPath).set(favoritesSeed)

  function observeFavorites(client) {
    const node = ref(client, favoritesPath)
    const session = createFavoriteSession({
      uid: profileOwner,
      isCurrent: () => true,
      listen: (onData, onError) => onValue(node, (snapshot) => onData(snapshot.val()), onError),
      transact: (update) => runTransaction(node, update, { applyLocally: false }),
    })
    return new Promise((resolve) => {
      const stop = session.subscribe(() => {
        if (!session.getSnapshot().loading) queueMicrotask(() => resolve({ session, stop }))
      })
    })
  }
  const [firstTab, otherTab] = await Promise.all([
    observeFavorites(profileOwnerDb),
    observeFavorites(testEnv.authenticatedContext(profileOwner).database()),
  ])
  try {
    assert.equal(Object.keys(favoritesSeed).length, FAVORITE_LIMIT)
    assert.equal(firstTab.session.getSnapshot().ids.length, FAVORITE_LIMIT - 1)
    await Promise.all([firstTab.session.change(WORKER, true), otherTab.session.change(CLIENT, true)])
    const afterWrites = (await adminDatabase.ref(favoritesPath).get()).val()
    const saved = [WORKER, CLIENT].filter((id) => afterWrites[id] === true)
    assert.equal(saved.length, 1, 'Duas abas não passam do limite real')
    assert.equal(favoriteProfessionalIds(afterWrites, profileOwner).length, FAVORITE_LIMIT)
    assert.equal(afterWrites['invalid legacy key'], false)
    assert.match([firstTab, otherTab].find(({ session }) => session.getSnapshot().mutationError)?.session.getSnapshot().mutationError.message, /limite de 40 favoritos/)

    const reopened = await observeFavorites(testEnv.authenticatedContext(profileOwner).database())
    try {
      assert.ok(reopened.session.getSnapshot().ids.includes(saved[0]), 'Favorito persiste com outra conexão')
      await reopened.session.change(saved[0], false)
      const removed = (await adminDatabase.ref(favoritesPath).get()).val()
      assert.equal(removed[saved[0]], undefined)
      assert.equal(removed['invalid legacy key'], false)
    } finally {
      reopened.stop()
    }
  } finally {
    firstTab.stop()
    otherTab.stop()
  }

  const supportAdmin = 'account-support-admin'
  await adminDatabase.ref(`admins/${supportAdmin}`).set(true)
  const problem = { type: 'problem', message: 'Relato fictício para validar a triagem.', requestId: 'support-test-request-100' }
  const supportInput = { database: adminDatabase, uid: profileOwner, body: problem, authTime: baseTime, now: baseTime }
  const receipt = await createSupportRequest(supportInput)
  assert.deepEqual(await createSupportRequest(supportInput), { reference: receipt.reference, alreadyReceived: true })
  await assert.rejects(createSupportRequest({ ...supportInput, body: { ...problem, message: 'Outro relato de exemplo.' } }), { code: 'support_request_conflict' })
  await assert.rejects(listSupportRequests({ database: adminDatabase, uid: profileOwner }), { code: 'support_admin_required' })
  await assertFails(get(ref(profileOwnerDb, 'supportRequests')))
  await assertFails(set(ref(profileOwnerDb, 'supportRequests/forged'), { uid: profileOwner }))
  const supportItems = await listSupportRequests({ database: adminDatabase, uid: supportAdmin })
  assert.equal(supportItems.length, 1)
  assert.equal(supportItems[0].reference, receipt.reference)
  await assert.rejects(acknowledgeSupportRequest({ database: adminDatabase, uid: profileOwner, id: supportItems[0].id }), { code: 'support_admin_required' })
  await acknowledgeSupportRequest({ database: adminDatabase, uid: supportAdmin, id: supportItems[0].id })
  assert.equal((await listSupportRequests({ database: adminDatabase, uid: supportAdmin }))[0].status, 'reviewed')
  const suggestion = { type: 'suggestion', message: 'Sugestão fictícia para a triagem.', requestId: 'support-test-request-101' }
  const simultaneousReceipts = await Promise.all([
    createSupportRequest({ ...supportInput, body: suggestion }),
    createSupportRequest({ ...supportInput, body: suggestion }),
  ])
  assert.equal(simultaneousReceipts[0].reference, simultaneousReceipts[1].reference)
  assert.equal(simultaneousReceipts.filter((item) => !item.alreadyReceived).length, 1)
  await assertFails(get(ref(profileOwnerDb, 'supportRequestReceipts')))
  assert.equal((await listSupportRequests({ database: adminDatabase, uid: supportAdmin })).length, 2)

  const exampleReview = { nota: 5, comentario: 'Avaliação fictícia.', criadoEm: baseTime, cliente: { id: profileOwner, nome: 'Cliente' }, avaliado: { id: OUTSIDER, nome: 'Profissional' } }
  await adminDatabase.ref('avaliacoes/account-settings-test').set(exampleReview)
  const reviewsFor = (uid, direction) => accountReviewHistory({ database: adminDatabase, uid, direction })
  assert.deepEqual((await reviewsFor(profileOwner, 'given')).map((review) => review.id), ['account-settings-test'])
  assert.deepEqual((await reviewsFor(OUTSIDER, 'received')).map((review) => review.id), ['account-settings-test'])
  assert.deepEqual(await reviewsFor(profileOwner, 'received'), [])
  await assertFails(get(ref(profileOwnerDb, 'avaliacoes')))

  const token = 'token-dispositivo-ficticio-1'
  const devicesPath = `userPrivate/${profileOwner}/pushTokens`
  await adminDatabase.ref(devicesPath).set({
    android: { token, enabled: true, active: true, userAgent: 'Android', updatedAt: baseTime },
    legacy: { token, enabled: true, active: true, updatedAt: baseTime - 1 },
    desktop: { token: 'token-dispositivo-ficticio-2', enabled: true, active: true, userAgent: 'Windows', updatedAt: baseTime - 2 },
  })
  const listDevices = () => listRegisteredPushDevices({ database: adminDatabase, uid: profileOwner })
  const { devices } = await listDevices()
  assert.deepEqual(devices.map((device) => device.label), ['Android', 'Windows'])
  assert.equal(JSON.stringify(devices).includes(token), false)
  await assertFails(get(ref(outsiderDb, devicesPath)))
  await disablePushDevice({ database: adminDatabase, uid: profileOwner, deviceId: devices[0].deviceId })
  assert.deepEqual((await listDevices()).devices.map((device) => device.label), ['Windows'])
  assert.equal((await adminDatabase.ref(`${devicesPath}/legacy`).get()).val().enabled, false)
  assert.equal((await adminDatabase.ref(`${devicesPath}/legacy`).get()).val().token, token)

  const workPreferencesPath = 'professionalWorkPreferences/' + profileOwner
  const workSchedule = {
    mode: 'weekly', timeZone: 'America/Manaus', days: Object.fromEntries(WORK_DAYS.map(([day]) => [
      day, day === 'tue' ? { mode: 'hours', start: '09:00', end: '12:00' } : { mode: 'closed' },
    ])),
  }
  const workArea = { modes: ['client_address', 'remote'], municipalityId: '3303500', radiusKm: 10 }
  const availableRequest = { data: '2026-12-01', hora: '10:00', duracao: '1h' }
  const saveWork = (section, value, expectedRevision) => updateProfessionalWorkPreferences({
    database: adminDatabase, uid: profileOwner, input: { section, value, expectedRevision },
  })
  const resultsSameRevision = await Promise.allSettled([saveWork('schedule', workSchedule, 0), saveWork('area', workArea, 0)])
  assert.equal(resultsSameRevision.filter(({ status }) => status === 'fulfilled').length, 1)
  assert.equal(resultsSameRevision.find(({ status }) => status === 'rejected').reason.code, 'work_preferences_conflict')
  const [firstWrite] = resultsSameRevision
  await (firstWrite.status === 'fulfilled' ? saveWork('area', workArea, 1) : saveWork('schedule', workSchedule, 1))
  assert.deepEqual((await readProfessionalWorkPreferences(adminDatabase, profileOwner)).schedule, workSchedule)
  assert.deepEqual((await readProfessionalWorkPreferences(adminDatabase, profileOwner)).area, workArea)
  await assertFails(get(ref(profileOwnerDb, workPreferencesPath)))
  await assertFails(get(ref(outsiderDb, workPreferencesPath)))
  await assertFails(set(ref(profileOwnerDb, workPreferencesPath), { revision: 9, area: workArea }))
  await assertFails(set(ref(outsiderDb, workPreferencesPath), { revision: 9, schedule: workSchedule }))
  await assertFails(get(ref(anonymousDb, workPreferencesPath)))

  const place = municipalServiceRegion('3303500').center
  await adminDatabase.ref().update({
    ['enderecos/' + CLIENT + '/near']: place,
    ['enderecos/' + CLIENT + '/far']: { lat: -23.55, lng: -46.6 },
    ['enderecos/' + OUTSIDER + '/hidden-address']: place,
  })
  const evaluate = (overrides) => validateNewProfessionalWorkRequest({
    database: adminDatabase, clientUid: CLIENT, providerUid: profileOwner,
    profile: publicAccount, type: 'agendamento', mode: 'client_address', serviceLocation: { addressId: 'near' },
    service: { sourceSchemaVersion: 2, atendeDomicilio: true }, appointment: availableRequest,
    now: Date.parse('2026-12-01T10:00:00Z'), ...overrides,
  })
  const confirmedWorkTerms = await evaluate()
  assert.equal(confirmedWorkTerms.startAt, Date.parse('2026-12-01T14:00:00Z'))
  assert.equal(confirmedWorkTerms.mode, 'client_address')
  assert.equal(confirmedWorkTerms.timeZone, 'America/Manaus')
  assert.ok(!confirmedWorkTerms.serviceLocation)
  await assert.rejects(evaluate({ serviceLocation: { addressId: 'far' } }), { code: 'work_address_outside_radius' })
  await assert.rejects(evaluate({ serviceLocation: { addressId: 'hidden-address' } }), { code: 'work_address_required' })
  await assert.rejects(evaluate({ service: { sourceSchemaVersion: 2, atendeDomicilio: false } }), { code: 'work_mode_unavailable' })
  const confirmed = {
    id: 'settings-confirmed-appointment', tipo: 'agendamento', status: 'agendado', privado: true, publico: false,
    clienteId: CLIENT, profissionalId: profileOwner, ...availableRequest, workTerms: confirmedWorkTerms,
  }
  const confirmedPath = 'privateRequests/' + confirmed.id
  await adminDatabase.ref(confirmedPath).set(confirmed)
  await saveWork('area', { modes: ['remote'] }, 2)
  await assert.rejects(evaluate(), { code: 'work_mode_unavailable' })
  assert.deepEqual((await assertSucceeds(get(ref(clientDb, confirmedPath)))).val(), confirmed)
  await assertFails(set(ref(clientDb, confirmedPath + '/workTerms/mode'), 'remote'))
  await assertFails(get(ref(outsiderDb, confirmedPath)))

  const movedBase = { lat: -23.5471, lng: -46.6235 }
  const movedPolicy = await updateProfessionalWorkPreferences({
    database: adminDatabase, uid: profileOwner,
    input: { section: 'area', value: { modes: ['client_address'], radiusKm: 2 }, expectedRevision: 3, base: { source: 'map', point: movedBase } },
  })
  const movedArea = professionalCoverageArea(movedPolicy)
  assert.deepEqual(movedArea.center, approximateServiceBase(movedBase))
  assert.equal(publicWorkAvailability(movedPolicy).area.center, undefined)
  assert.equal(assessPublicOrderWorkArea(movedArea, movedBase), '')
  assert.equal(assessPublicOrderWorkArea(movedArea, place), 'work_address_outside_radius')
  await assertFails(get(ref(outsiderDb, workPreferencesPath + '/base')))
  await assertFails(set(ref(profileOwnerDb, workPreferencesPath + '/base'), movedBase))

  const pagingPrefix = 'zz-geography-paging-'
  await adminDatabase.ref().update(Object.fromEntries(Array.from({ length: 63 }, (_, index) => {
    const id = pagingPrefix + String(index).padStart(2, '0')
    return [`publicRequests/${id}`, { id, status: 'aberto' }]
  })))
  const toKeys = (snapshot) => { const keys = []; snapshot.forEach((child) => { keys.push(child.key) }); return keys }
  const publicOrders = ref(clientDb, 'publicRequests')
  const newestOrders = toKeys(await assertSucceeds(get(query(publicOrders, orderByChild('status'), startAt('aberto'), endAt('aberto'), limitToLast(61)))))
  assert.equal(newestOrders[0], pagingPrefix + '02')
  const olderOrders = toKeys(await assertSucceeds(get(query(publicOrders, orderByChild('status'), startAt('aberto'), endBefore('aberto', newestOrders[1]), limitToLast(61)))))
  assert.deepEqual(olderOrders.filter((id) => id.startsWith(pagingPrefix)), ['00', '01', '02'].map((number) => pagingPrefix + number))
  await assertFails(get(query(ref(anonymousDb, 'publicRequests'), orderByChild('status'), startAt('aberto'), endAt('aberto'), limitToLast(61))))

  await adminDatabase.ref().update({ 'publicProfiles/zz-cursor-1': { uid: 'zz-cursor-1' }, 'publicProfiles/zz-cursor-2': { uid: 'zz-cursor-2' }, 'publicProfiles/zz-cursor-3': { uid: 'zz-cursor-3' } })
  assert.deepEqual(toKeys(await adminDatabase.ref('publicProfiles').orderByKey().startAfter('zz-cursor-1').limitToFirst(1).get()), ['zz-cursor-2'])

  const historyOwner = 'history-owner'
  const historyProfessional = 'history-provider'
  const historyRows = Object.fromEntries(Array.from({ length: 22 }, (_, index) => {
    const id = `history-${String(index).padStart(2, '0')}`
    return [`pedidos/${id}`, {
      id, status: 'finalizado', titulo: index === 0 ? 'Iluminação antiga' : 'Pedido anterior', criadoEm: baseTime + index,
      criador: { id: historyOwner }, aceite: { id: historyProfessional },
      local: { lat: -22.901, lng: -43.187 },
    }]
  }))
  await adminDatabase.ref().update({
    ...historyRows,
    'pedidos/history-cancelled': { status: 'cancelado', titulo: 'Cancelado antes do aceite', criador: { id: historyOwner } },
    'pedidos/history-tracking': {
      status: 'a_caminho', titulo: 'Pedido em andamento', criador: { id: historyOwner },
      aceite: { id: historyProfessional }, local: { lat: -22.901, lng: -43.187 },
    },
    'privateRequests/history-appointment': {
      tipo: 'agendamento', status: 'agendado', clienteId: historyOwner, profissionalId: historyProfessional,
    },
  })
  const archiveQuery = { database: adminDatabase, uid: historyOwner, tab: 'concluidos', search: 'iluminacao' }
  const firstArchive = await listClientOrderHistory(archiveQuery)
  assert.deepEqual(firstArchive.items, [])
  assert.ok(firstArchive.cursor, 'a primeira página sem resultados mantém acesso ao histórico anterior')
  await assert.rejects(listClientOrderHistory({ ...archiveQuery, uid: OUTSIDER, cursor: firstArchive.cursor }), { status: 400 })
  const pastArchive = await listClientOrderHistory({ ...archiveQuery, cursor: firstArchive.cursor })
  assert.deepEqual(pastArchive.items.map(({ id }) => id), ['history-00'])
  assert.equal(pastArchive.items[0].local, undefined, 'a lista não contém a posição exata')
  assert.equal(pastArchive.cursor, null)

  const activeArchive = await listClientOrderHistory({ database: adminDatabase, uid: historyOwner })
  assert.ok(activeArchive.items.some(({ id }) => id === 'history-appointment'))
  const cancelledArchive = await listClientOrderHistory({ database: adminDatabase, uid: historyOwner, tab: 'cancelados' })
  assert.ok(cancelledArchive.items.some(({ id }) => id === 'history-cancelled'))
  const detail = { database: adminDatabase, uid: historyOwner, kind: 'pedido', id: 'history-tracking', withMap: true }
  await assert.rejects(getClientOrderDetails({ ...detail, uid: OUTSIDER }), { status: 404 })
  await adminDatabase.ref(`users/${historyProfessional}/privacy/shareLocationDuringActiveJob`).set(false)
  await assert.rejects(getClientOrderDetails(detail), { status: 403 })
  await adminDatabase.ref(`users/${historyProfessional}/privacy/shareLocationDuringActiveJob`).set(true)
  const tracking = await getClientOrderDetails(detail)
  assert.equal(tracking.allowRoute, true)
  assert.deepEqual(tracking.pedidoLocal, { lat: -22.901, lng: -43.187 })
  await assert.rejects(getClientOrderDetails({ ...detail, id: 'history-00' }), { status: 404 })

  console.log('Firebase Emulator: pedidos, chat, Portfólio, negociação, preferências, suporte, push, agenda, abrangência privada, cursores e histórico verificados')
} finally {
  await deleteAdminApp(adminApp)
  await testEnv.cleanup()
}
