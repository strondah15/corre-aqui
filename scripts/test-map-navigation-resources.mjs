import assert from 'node:assert/strict'
import test from 'node:test'
import { groupDiscoveryMarkers } from '../src/lib/discoveryMapMarkers.js'
import {
  createMapNavigationResources,
  createMapNavigationSession,
  mapPoint,
  routeCoordinates,
} from '../src/lib/mapNavigationResources.js'

const origin = [-22.91, -43.18]
const destination = [-22.92, -43.17]
const coordinates = routeCoordinates(origin, destination)
const fixture = {
  code: 'Ok',
  routes: [{ distance: 1_500, duration: 240, geometry: { coordinates: [[-43.18, -22.91], [-43.17, -22.92]] } }],
}
const response = () => ({ ok: true, json: async () => fixture })

test('agrupa marcadores próximos no zoom atual e não cria pontos para resultados sem localização', () => {
  const markers = [
    { id: 'a', lat: -22.91, lng: -43.18, title: 'Primeiro' },
    { id: 'b', lat: -22.92, lng: -43.18, title: 'Segundo' },
    { id: 'c', lat: null, lng: -43.18 },
    { id: 'd', lat: 0, lng: 0 },
    { id: 'e', lat: -91, lng: 1 },
  ]
  const projected = (scale) => ([lat, lng]) => ({ x: (lng + 45) * scale, y: (-lat - 22) * scale })
  const near = groupDiscoveryMarkers(markers, projected(100))
  assert.equal(near.length, 1)
  assert.deepEqual(near[0].point, [-22.91, -43.18])
  assert.deepEqual(near[0].items.map(({ id }) => id), ['a', 'b'])
  assert.deepEqual(groupDiscoveryMarkers(markers, projected(10_000)).map(({ items }) => items[0].id), ['a', 'b'])
})

test('coordenadas equivalentes compartilham a chave, e coordenadas inválidas são rejeitadas', () => {
  assert.deepEqual(mapPoint('0', 180), [0, 180])
  assert.equal(mapPoint(null, 10), null)
  assert.equal(mapPoint('', 0), null)
  assert.equal(mapPoint(91, 180), null)
  assert.equal(mapPoint(0, 181), null)
  assert.equal(routeCoordinates(mapPoint('-22.91', '-43.18'), destination), coordinates)
  assert.notEqual(routeCoordinates(destination, origin), coordinates)
  assert.equal(routeCoordinates(null, destination), '')
})

test('100 reaberturas da mesma rota em cinco minutos usam uma consulta, com expiração e LRU limitadas', async () => {
  let requests = 0
  let timestamp = 0
  const resources = createMapNavigationResources({
    now: () => timestamp,
    request: async (url, options) => {
      requests++
      assert.match(url, /overview=simplified&geometries=geojson&generate_hints=false$/)
      assert.equal(options.cache, 'no-store')
      return response()
    },
  })
  const started = performance.now()
  for (let index = 0; index < 100; index++) {
    const lease = resources.acquireRoute(coordinates)
    assert.deepEqual(await lease.promise, { positions: [origin, destination], distKm: 1.5, durMin: 4 })
    lease.release()
  }
  assert.equal(requests, 1)
  console.info(`Rota repetida (mock): 1 requisição em 100 aberturas, ${(performance.now() - started).toFixed(1)} ms locais.`)
  timestamp = 300_000
  await resources.acquireRoute(coordinates).promise
  assert.equal(requests, 2)

  for (let index = 0; index < 8; index++) {
    await resources.acquireRoute(routeCoordinates(origin, [0, index])).promise
  }
  await resources.acquireRoute(coordinates).promise
  assert.equal(requests, 11)
})

test('deduplica chamadas simultâneas e cancela a operação quando o último consumidor sai', async () => {
  let requests = 0
  let requestSignal
  const resources = createMapNavigationResources({
    request: (_, { signal }) => {
      requests++
      requestSignal = signal
      return new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }))
    },
  })
  const first = resources.acquireRoute(coordinates)
  const second = resources.acquireRoute(coordinates)
  assert.equal(first.promise, second.promise)
  assert.equal(requests, 1)
  first.release()
  first.release()
  assert.equal(requestSignal.aborted, false)
  second.release()
  await assert.rejects(first.promise, /aborted/)
  assert.equal(requestSignal.aborted, true)
})

test('uma rota sem resposta expira e permite uma nova consulta', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  let count = 0
  const resources = createMapNavigationResources({
    request: (_, { signal }) => {
      if (++count > 1) return Promise.resolve(response())
      return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('timeout')), { once: true }))
    },
  })
  const stalled = resources.acquireRoute(coordinates)
  context.mock.timers.tick(8_000)
  await assert.rejects(stalled.promise, /timeout/)
  assert.equal((await resources.acquireRoute(coordinates).promise).distKm, 1.5)
})

test('descarta erro e ignora resposta tardia após cancelar a rota anterior', async () => {
  const responses = []
  const resources = createMapNavigationResources({
    request: () => new Promise((resolve) => responses.push(resolve)),
  })
  const first = resources.acquireRoute(coordinates)
  first.release()
  const retry = resources.acquireRoute(coordinates)
  responses[0](response())
  await assert.rejects(first.promise, /map_route_cancelled/)
  responses[1]({ ok: false })
  await assert.rejects(retry.promise, /map_route_unavailable/)
  const success = resources.acquireRoute(coordinates)
  responses[2](response())
  assert.equal((await success.promise).distKm, 1.5)
})

test('mantém câmera no retorno da mesma sessão e limpa o estado no logout ou troca de conta', () => {
  const first = { uid: 'first' }
  const second = { uid: 'second' }
  const authObservers = new Set()
  let onExit
  const auth = {
    currentUser: first,
    onAuthStateChanged(listener) {
      authObservers.add(listener)
      return () => authObservers.delete(listener)
    },
  }
  const sessions = createMapNavigationSession(auth, (_, callback) => {
    onExit = callback
    return () => { onExit = null }
  })
  const resources = sessions.forUser(first)
  resources.saveCamera('live', { center: origin, zoom: 12 })
  assert.equal(authObservers.size, 1)
  assert.deepEqual(sessions.forUser(first).getCamera('live'), { center: origin, zoom: 12 })
  auth.currentUser = second
  for (const listener of authObservers) listener(second)
  assert.equal(resources.getCamera('live'), undefined)
  assert.equal(sessions.forUser(first), null)
  assert.equal(authObservers.size, 0)

  assert.equal(sessions.forUser(second).getCamera('live'), undefined)
  onExit()
  assert.equal(sessions.forUser(second), null)
  assert.equal(authObservers.size, 0)
})
