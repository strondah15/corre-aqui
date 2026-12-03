import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { createMapNavigationResources } from '../src/lib/mapNavigationResources.js'
import { mapTileProvider, observeMapTiles } from '../src/lib/mapTileProvider.js'

const source = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8')

test('todos os mapas Leaflet compartilham tiles OSM e atribuição visível sem prefetch', () => {
  assert.equal(mapTileProvider.url, 'https://tile.openstreetmap.org/{z}/{x}/{y}.png')
  assert.match(mapTileProvider.attribution, /openstreetmap\.org\/copyright/)
  assert.equal(mapTileProvider.referrerPolicy, 'strict-origin-when-cross-origin')
  assert.equal(mapTileProvider.detectRetina, false)
  assert.equal(mapTileProvider.updateWhenIdle, true)
  assert.equal(mapTileProvider.updateWhenZooming, false)
  for (const file of ['MapinhaModal', 'DiscoveryMap', 'ServicePointMap']) {
    const component = source('src/components/' + file + '.jsx')
    assert.match(component, /<MapBasemap\b/)
    assert.doesNotMatch(component, /basemaps\.cartocdn|attributionControl=\{false\}|prefetchTiles/)
  }
  assert.match(source('public/firebase-messaging-sw.js'), /url\.origin !== self\.location\.origin/)
})

test('observador distingue rede lenta, falhas parciais e resposta após novo movimento', ({ mock }) => {
  mock.timers.enable({ apis: ['setTimeout'] })
  const changes = []
  const observer = observeMapTiles((status) => changes.push(status), 100)
  const { eventHandlers } = observer

  eventHandlers.loading()
  mock.timers.tick(100)
  eventHandlers.tileload()
  eventHandlers.tileerror()
  eventHandlers.load()
  assert.deepEqual(changes, ['loading', 'slow', 'partial'])

  eventHandlers.loading()
  eventHandlers.tileerror()
  eventHandlers.load()
  mock.timers.tick(100)
  assert.equal(changes.at(-1), 'unavailable')

  eventHandlers.loading()
  eventHandlers.tileload()
  eventHandlers.load()
  assert.equal(changes.at(-1), 'ready')

  eventHandlers.loading()
  observer.dispose()
  mock.timers.tick(100)
  assert.equal(changes.at(-1), 'loading')
})

test('seletores pequenos bloqueiam confirmação sem tiles carregados', () => {
  const pointMap = source('src/components/ServicePointMap.jsx')
  assert.match(pointMap, /tileStatus === 'ready'/)
  assert.match(pointMap, /if \(enabled\) onChange/)
  assert.match(pointMap, /if \(!enabled\) return/)
  assert.match(pointMap, /disabled=\{!readyToSelect \|\| !selected\}/)
  assert.match(source('src/components/MapinhaModal.jsx'), /allowRoute = false/)
})

test('limita novas consultas de rota sem bloquear rotas já consultadas', async () => {
  const firstRoute = '-43.1,-22.1;-43.2,-22.2'
  const nextRoute = '-43.3,-22.3;-43.4,-22.4'
  let now = 0
  let requests = 0
  const resources = createMapNavigationResources({
    now: () => now,
    minRequestIntervalMs: 1_100,
    request: async () => {
      requests += 1
      return {
        ok: true,
        json: async () => ({
          code: 'Ok',
          routes: [{ geometry: { coordinates: [[-43.1, -22.1], [-43.2, -22.2]] } }],
        }),
      }
    },
  })

  const received = await resources.acquireRoute(firstRoute).promise
  now = 1_000
  assert.strictEqual(await resources.acquireRoute(firstRoute).promise, received)
  await assert.rejects(resources.acquireRoute(nextRoute).promise, /map_route_cooldown/)
  assert.equal(requests, 1)

  now = 1_100
  await resources.acquireRoute(nextRoute).promise
  assert.equal(requests, 2)
})
