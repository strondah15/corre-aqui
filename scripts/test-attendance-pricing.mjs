import assert from 'node:assert/strict'
import { test } from 'node:test'
import { normalizeProfessionalService, validateProfessionalService } from '../src/lib/professionalServiceModel.js'
import { buildProfessionalServicePayload, createProfessionalServiceDraft, getProfessionalServiceFormIssue } from '../src/lib/professionalPortfolioUiState.js'
import { buildProfessionalServiceContractSnapshot } from '../src/lib/professionalServiceCatalog.js'
import { buildPublicRequest } from '../src/lib/publicRequests.js'
import { attendancePricePresentation } from '../src/lib/attendancePricing.js'
import { attendanceEarning, collectAttendanceEarnings, summarizeAttendanceEarnings } from '../src/lib/attendanceEarnings.js'
import { validateAttendanceNegotiationCommand } from '../src/lib/attendanceNegotiationServer.js'
import { formatServicePriceCents, parseServicePriceCents, servicePriceLabel } from '../src/lib/servicePricing.js'

const now = Date.parse('2026-11-25T22:00:00-03:00')
const baseService = { id: 'service_A', nome: 'Instalação', categoriaId: 'reparos', categoriaNome: 'Reparos', faixaPreco: 'Entre R$ 60 e R$ 90', createdAt: now, updatedAt: now }
const client = 'client-fixture'
const provider = 'provider-fixture'
const proposal = { id: 'proposal-fixture-A', status: 'aceita', valorCentavos: 12990, clienteId: client, profissionalId: provider, respondidaEm: now }
const publicOrder = {
  id: 'order_A',
  criador: { id: client },
  aceite: { id: provider },
  status: 'aceito',
  valor: 100,
  atendimento: {
    negociacao: { versao: 1, revisao: 2, acordoId: proposal.id, propostas: { [proposal.id]: proposal } },
  },
}

test('valores em reais são convertidos em centavos inteiros sem aceitar faixas como acordos', () => {
  assert.equal(parseServicePriceCents('R$ 1.234,56'), 123456)
  assert.equal(parseServicePriceCents('45,9'), 4590)
  assert.equal(parseServicePriceCents(49.9), 4990)
  assert.equal(parseServicePriceCents('0,01'), 1)
  for (const invalid of ['A partir de R$ 80', '50-100', '80 a 100', 'Estimado: R$ 80', '-3', 3.001, '0', '1e3', '1000000', true]) {
    assert.equal(parseServicePriceCents(invalid), null, String(invalid))
  }
})

test('as quatro modalidades são validadas e propagadas ao snapshot da contratação', () => {
  const amounts = { fixo: 8000, a_partir_de: 8000, estimado: 8000, sob_orcamento: undefined }
  for (const [mode, cents] of Object.entries(amounts)) {
    const payload = buildProfessionalServicePayload({
      ...createProfessionalServiceDraft(baseService),
      modalidadePreco: mode,
      valorPreco: '80,00',
    })
    const canonical = normalizeProfessionalService({ ...baseService, ...payload })
    assert.equal(validateProfessionalService(canonical, { now }).ok, true)
    assert.equal(canonical.faixaPreco, servicePriceLabel(mode, cents))
    assert.equal(canonical.precoCentavos, cents)
    const snapshot = buildProfessionalServiceContractSnapshot(canonical, { professionalId: provider, capturedAt: now })
    assert.equal(snapshot.modalidadePreco, mode)
    assert.equal(snapshot.precoCentavos, cents)
    assert.equal(snapshot.valor, canonical.faixaPreco)
  }
  for (const input of [
    { modalidadePreco: 'fixo' },
    { modalidadePreco: 'fixo', precoCentavos: '8000' },
    { modalidadePreco: 'estimado', precoCentavos: 6.5 },
    { modalidadePreco: 'sob_orcamento', precoCentavos: 90 },
    { modalidadePreco: 'invalido', precoCentavos: 90 },
    { precoCentavos: 100 },
  ]) {
    assert.equal(validateProfessionalService(normalizeProfessionalService({ ...baseService, ...input }), { now }).ok, false)
  }
  const draft = createProfessionalServiceDraft(baseService)
  assert.equal(draft.modalidadePreco, '')
  assert.equal(buildProfessionalServicePayload(draft).faixaPreco, baseService.faixaPreco)
  const legacyWithoutId = createProfessionalServiceDraft({ ...baseService, id: '' })
  assert.equal(buildProfessionalServicePayload(legacyWithoutId).faixaPreco, baseService.faixaPreco)
  assert.equal(getProfessionalServiceFormIssue({ draft: legacyWithoutId }), '')
  assert.equal(getProfessionalServiceFormIssue({ draft: { ...draft, modalidadePreco: 'fixo', valorPreco: '0' } }), 'professional_service_price_invalid')
  assert.equal(normalizeProfessionalService(baseService).faixaPreco, baseService.faixaPreco)
})

test('contrato rejeita valores adulterados e aceita só ações e revisões previstas', () => {
  const command = { attendanceId: 'order_A', kind: 'pedido', action: 'propose', expectedRevision: 0, proposalId: proposal.id, amountCents: 5101 }
  assert.doesNotThrow(() => validateAttendanceNegotiationCommand(command))
  for (const input of [
    { ...command, amountCents: 49.9 },
    { ...command, amountCents: '4990' },
    { ...command, amountCents: -1 },
    { ...command, kind: 'publicRequests' },
    { ...command, attendanceId: '../order_A' },
    { ...command, proposalId: 'short' },
    { ...command, expectedRevision: '0' },
    { ...command, action: 'accept' },
  ]) assert.throws(() => validateAttendanceNegotiationCommand(input))
})

test('somente o acordo vigente entra nos ganhos, uma vez, após o aceite e a confirmação', () => {
  const pendingProposal = { ...proposal, id: 'proposal-fixture-B', status: 'pendente', valorCentavos: 19900 }
  const awaitingAmendment = {
    ...publicOrder,
    atendimento: { negociacao: {
      ...publicOrder.atendimento.negociacao,
      revisao: 3,
      pendenteId: pendingProposal.id,
      propostas: { ...publicOrder.atendimento.negociacao.propostas, [pendingProposal.id]: pendingProposal },
    } },
  }
  const pendingOnly = { ...publicOrder, atendimento: { negociacao: { versao: 1, revisao: 1, propostas: { [pendingProposal.id]: pendingProposal } } } }
  assert.equal(attendanceEarning(pendingOnly, 'pedido'), null)
  assert.equal(attendanceEarning({ ...pendingOnly, status: 'finalizado' }, 'pedido'), null)
  const forecast = { state: 'previsto', amountCents: 12990, date: now }
  assert.deepEqual(attendanceEarning(awaitingAmendment, 'pedido'), forecast)
  for (const status of ['em_andamento', 'a_caminho', 'chegou', 'aguardando_confirmacao']) {
    assert.deepEqual(attendanceEarning({ ...awaitingAmendment, status }, 'pedido'), forecast)
  }
  const final = { ...awaitingAmendment, status: 'finalizado', atendimento: { ...awaitingAmendment.atendimento, finalizadoEm: now, finalizadoPor: { id: client } } }
  assert.equal(attendanceEarning({ ...publicOrder, status: 'cancelado' }, 'pedido'), null)
  assert.equal(attendanceEarning({ ...publicOrder, status: 'finalizado', finalizadoEm: now, finalizadoPor: { id: provider } }, 'pedido'), null)
  assert.deepEqual(attendanceEarning(final, 'pedido'), { ...forecast, state: 'realizado' })
  assert.deepEqual(attendancePricePresentation(final), { label: 'Valor acordado', value: formatServicePriceCents(12990) })
  assert.equal(buildPublicRequest(final).atendimento, undefined)
  assert.equal(buildPublicRequest(final).valor, 100)

  const rows = collectAttendanceEarnings({
    uid: provider,
    pedidos: { [final.id]: final, unrelated: { ...final, aceite: { id: 'other' } } },
    agendamentos: { mirror: { clienteId: client, profissionalId: provider, pedidoId: final.id, status: 'concluido', valor: 129.90 } },
  })
  assert.equal(rows.length, 1)
  assert.equal(summarizeAttendanceEarnings(rows, { period: 'total', now }).realizado, 12990)
})

test('histórico legado preserva valores explícitos e filtra períodos no horário de São Paulo', () => {
  const legacy = { ...publicOrder, atendimento: undefined, valor: 'R$ 85,50', status: 'concluido', concluidoEm: now }
  assert.equal(attendanceEarning(legacy, 'pedido').amountCents, 8550)
  assert.equal(attendanceEarning({ ...legacy, valor: 'Entre R$ 60 e R$ 90' }, 'pedido'), null)
  assert.equal(attendanceEarning({ ...legacy, status: 'aceito' }, 'pedido'), null)

  const earlier = Date.parse('2026-11-24T23:45:00-03:00')
  const pastWeek = Date.parse('2026-11-22T23:45:00-03:00')
  const lastMonth = Date.parse('2026-10-31T23:45:00-03:00')
  const rows = [now, earlier, pastWeek, lastMonth].map((date) => ({ date, amountCents: 100, state: 'realizado', mode: 'corre' }))
  assert.deepEqual(['dia', 'semana', 'mes', 'total'].map((period) => summarizeAttendanceEarnings(rows, { period, now }).realizado), [100, 200, 300, 400])
  assert.equal(summarizeAttendanceEarnings(rows, { mode: 'prof', now }).realizado, 0)
})
