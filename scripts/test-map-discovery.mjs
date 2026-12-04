import assert from 'node:assert/strict'
import test from 'node:test'
import { discoveryOrderMarker, mapDiscoveryReference, orderMapLocations, scoreDiscoveryOrderSearch } from '../src/lib/mapDiscovery.js'
import { normalizeProfessionalSearch } from '../src/lib/professionalSearch.js'

const local = { lat: -22.914321, lng: -43.219876 }
const opposite = { lat: -23.55, lng: -46.62 }
const grid = { gridLat: -2291, gridLng: -4322 }
const reference = { lat: -22.91, lng: -43.22 }
const order = {
  id: 'test-order', criador: { id: 'owner' }, titulo: 'Reparo', descricao: 'endereço privado',
  status: 'aberto', valor: '42,50', categoriaId: 'reparos', categoriaLabel: 'Reparos',
  publicDiscovery: true, ...grid, local, aceite: { id: 'worker', local: opposite },
}

test('mapa de descoberta publica apenas o grid, preço e distância aproximada', () => {
  const marker = discoveryOrderMarker(order, { uid: 'worker', reference })
  assert.deepEqual(marker, {
    id: 'test-order', ...reference, kind: 'order', title: 'Reparo', categoryId: 'reparos',
    category: 'Reparos', value: 'R$ 42,50', distanceKm: 0, label: 'Área a confirmar',
  })
  assert.equal(mapDiscoveryReference({ lat: '', lng: -43 }), null)
  assert.deepEqual(mapDiscoveryReference(local), reference)
})

test('mapa omite pedido próprio, encerrado, sem grid, distante ou incompatível', () => {
  assert.equal(discoveryOrderMarker(order, { uid: 'owner', reference }), null)
  assert.equal(discoveryOrderMarker({ ...order, status: 'aceito' }, { uid: 'worker', reference }), null)
  assert.equal(discoveryOrderMarker({ ...order, gridLat: undefined }, { uid: 'worker', reference }), null)
  assert.equal(discoveryOrderMarker({ ...order, gridLat: '-2291' }, { uid: 'worker', reference }), null)
  assert.equal(discoveryOrderMarker(order, { uid: 'worker', reference: opposite }), null)
  for (const area of [
    { center: reference, radiusKm: 20, modes: ['remote'] },
    { center: opposite, radiusKm: 5, modes: ['client_address'] },
  ]) {
    assert.equal(discoveryOrderMarker(order, { uid: 'worker', reference, area }), null)
  }
  const area = { center: reference, radiusKm: 5, modes: ['client_address'] }
  assert.equal(discoveryOrderMarker(order, { uid: 'worker', reference, area }).label, 'Região compatível')
})

test('busca de pedidos usa texto e categoria públicos, sem nome do criador ou contato', () => {
  const publicOrder = {
    ...order, titulo: 'Conserto da torneira', descricao: 'Vazamento na tubulação. teste@example.com',
    criador: { id: 'owner', nome: 'Pessoa Reservada' },
  }
  const category = { label: 'Reparos', aliases: ['Instalação', 'Manutenção'] }
  const score = (query, item = publicOrder) => scoreDiscoveryOrderSearch(item, normalizeProfessionalSearch(query), category)
  assert.ok(score('REPARO torniera') > 0)
  assert.ok(score('instalações vazamento') > 0)
  assert.ok(score('conserto') > score('manutenção'))
  assert.equal(score('Pessoa Reservada'), null)
  assert.equal(score('example'), null)
  assert.equal(score('torneira', { ...publicOrder, publicDiscovery: false }), null)
})

test('pedido público sem grid ignora coordenadas legadas e nunca permite rota', () => {
  assert.deepEqual(orderMapLocations(order, 'worker', true), {
    pedidoLocal: reference, aceiteLocal: null, allowRoute: false,
  })
  assert.deepEqual(orderMapLocations({ ...order, gridLng: undefined }, 'owner'), {
    pedidoLocal: null, aceiteLocal: null, allowRoute: false,
  })
})

test('rota precisa exige contexto privado do participante e atendimento ativo', () => {
  const privateOrder = { ...order, publicDiscovery: undefined, status: 'a_caminho' }
  for (const uid of ['owner', 'worker']) {
    assert.deepEqual(orderMapLocations(privateOrder, uid, true), {
      pedidoLocal: local, aceiteLocal: opposite, allowRoute: true,
    })
  }
  assert.deepEqual(orderMapLocations(privateOrder, 'outsider', true), {
    pedidoLocal: reference, aceiteLocal: null, allowRoute: false,
  })
  assert.equal(orderMapLocations(privateOrder, 'owner').allowRoute, false)
  for (const status of ['aberto', 'cancelado', 'finalizado']) {
    const legacyOrder = { ...privateOrder, gridLng: undefined, gridLat: undefined, status }
    assert.deepEqual(orderMapLocations(legacyOrder, 'owner', true), {
      pedidoLocal: reference, aceiteLocal: null, allowRoute: false,
    })
  }
})
