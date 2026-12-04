import assert from 'node:assert/strict'
import test from 'node:test'
import {
  clientOrderMatches, clientOrderStatusView, clientOrderSummary, mergeClientOrderSummaries,
} from '../src/lib/clientOrderHistory.js'

const uid = 'customer-test'
const record = {
  id: 'order-test', criador: { id: uid }, aceite: { id: 'professional-test', nome: 'Sandra Luz' },
  titulo: 'Troca de tomada', categoriaId: 'reparos', valor: 80, status: 'aceito',
  local: { lat: -22.911, lng: -43.256 }, criadoEm: 1000, atualizadoEm: 1000,
}

test('somente os pedidos do cliente entram no histórico, sem coordenadas ou identificador do profissional', () => {
  assert.equal(clientOrderSummary(record, 'pedido', 'professional-test'), null)
  const row = clientOrderSummary(record, 'pedido', uid)
  assert.equal(row.title, 'Troca de tomada')
  assert.equal(row.professional.name, 'Sandra Luz')
  assert.equal(row.canTrack, false)
  assert.equal(Object.hasOwn(row, 'local'), false)
  assert.equal(Object.hasOwn(row.professional, 'id'), false)
  assert.ok(clientOrderMatches(row, 'ativos', 'sandra repáros'))
  assert.ok(clientOrderMatches(row, 'ativos', 'tomdaa'))
  assert.equal(clientOrderMatches(row, 'cancelados', 'sandra'), false)
})

test('etapas refletem o registro canônico e aliases de atendimento antigos', () => {
  const cases = [
    ['aberto', 'Aguardando aceite', 'ativos'], ['aceito', 'Combinando', 'ativos'],
    ['em_atendimento', 'A caminho', 'ativos'], ['chegou', 'Chegou', 'ativos'],
    ['aguardando_confirmacao', 'Aguardando confirmação', 'ativos'], ['feito', 'Concluído', 'concluidos'],
    ['cancelado', 'Cancelado', 'cancelados'], ['recusado', 'Recusado', 'cancelados'],
  ]
  for (const [status, label, tab] of cases) {
    const row = clientOrderSummary({ ...record, status }, 'pedido', uid)
    assert.equal(clientOrderStatusView(row.status).label, label)
    assert.equal(clientOrderStatusView(row.status).tab, tab)
  }
  assert.equal(clientOrderStatusView('constructor').label, 'Status indisponível')
  assert.equal(clientOrderStatusView(clientOrderSummary({ ...record, status: '__proto__' }, 'pedido', uid).status).label, 'Status indisponível')
  const archived = clientOrderSummary({ ...record, status: 'cancelado' }, 'pedido', uid)
  assert.ok(archived.canChat)
  assert.equal(archived.canTrack, false)
  const final = clientOrderSummary({ ...record, status: 'finalizado' }, 'pedido', uid)
  assert.ok(final.canRate)
  assert.equal(clientOrderSummary({ ...record, status: 'finalizado', avaliacao: { nota: 5 } }, 'pedido', uid).canRate, false)
})

test('negociação aceita prevalece, valor estimado não se transforma em confirmação de pagamento', () => {
  const pendingProposal = { id: 'new', status: 'pendente', valorCentavos: 2500 }
  const proposals = { versao: 1, revisao: 1, propostas: { new: pendingProposal } }
  const requested = clientOrderSummary({ ...record, atendimento: { negociacao: proposals } }, 'pedido', uid)
  assert.equal(requested.price.label, 'Valor solicitado')
  const agreement = { ...proposals, acordoId: 'new', propostas: { new: { ...pendingProposal, status: 'aceita' } } }
  const accepted = clientOrderSummary({ ...record, atendimento: { negociacao: agreement } }, 'pedido', uid)
  assert.equal(accepted.price.label, 'Valor acordado')
  assert.match(accepted.price.value, /25,00/)
  const legacy = clientOrderSummary({ ...record, valorCombinado: '45,00' }, 'pedido', uid)
  assert.equal(legacy.price.label, 'Valor acordado')
  assert.match(legacy.price.value, /45,00/)

  const scheduled = clientOrderSummary({ id: 'private', clienteId: uid, profissionalId: 'professional-test', tipo: 'agendamento',
    status: 'pendente', valor: '70,00', servicoSnapshot: { modalidadePreco: 'estimado', categoriaId: 'reparos' } }, 'privateRequest', uid)
  assert.equal(scheduled.price.label, 'Valor estimado')
  assert.equal(scheduled.canChat, false)
  assert.equal(scheduled.canTrack, false)
  assert.ok(clientOrderMatches(scheduled, 'ativos', 'agendamento'))
})

test('atualização ao vivo remove a linha da aba anterior e não duplica nem retrocede estado', () => {
  const active = clientOrderSummary(record, 'pedido', uid)
  const confirmed = clientOrderSummary({ ...record, status: 'finalizado', atualizadoEm: 2000 }, 'pedido', uid)
  const result = mergeClientOrderSummaries([active], [confirmed])
  assert.deepEqual(result, [confirmed])
  assert.deepEqual(mergeClientOrderSummaries(result, [active]), [confirmed])
  assert.ok(clientOrderMatches(result[0], 'concluidos', ''))
  assert.equal(clientOrderMatches(result[0], 'ativos', ''), false)
})
