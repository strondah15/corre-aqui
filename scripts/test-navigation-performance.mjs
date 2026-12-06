import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import test from 'node:test'
import { usesAppLoginGate } from '../src/lib/authStartup.js'
import { canGoBackToChatOrigin, listStateKeyForMode, prefetchChatRoute, readListState, savedListReturnMode } from '../src/lib/chatNavigation.js'
import { readAppModePreference, rememberAppModePreference } from '../src/lib/appMode.js'
import { createSessionViewCache } from '../src/lib/sessionViewCache.js'

test('as rotas autenticadas usam a mesma fronteira no layout e as públicas continuam acessíveis', async () => {
  const protectedRoutes = ['/', '/cliente', '/corre', '/corre/agenda', '/corre/inbox', '/corre/seguranca', '/mapa', '/criar-pedido', '/pedido/teste', '/chat/teste']
  for (const route of protectedRoutes) assert.equal(usesAppLoginGate(route), true, route)
  for (const route of ['/login', '/cadastro', '/termos', '/privacidade', '/seguranca']) assert.equal(usesAppLoginGate(route), false, route)
  const layout = await readFile(new URL('../src/app/layout.js', import.meta.url), 'utf8')
  const gate = await readFile(new URL('../src/components/LoginGate.jsx', import.meta.url), 'utf8')
  assert.match(layout, /<AppLoginGate>\{children\}<\/AppLoginGate>/)
  assert.match(gate, /<SessionViewProvider key=\{uid\}>/)
  assert.match(gate, /auth\.currentUser === user/)
})

test('a rota Cliente carrega o painel junto com a entrada e mantém a importação sob demanda nas outras rotas', async () => {
  const [cliente, corre, mapa] = await Promise.all([
    readFile(new URL('../src/app/cliente/page.jsx', import.meta.url), 'utf8'),
    readFile(new URL('../src/app/corre/page.jsx', import.meta.url), 'utf8'),
    readFile(new URL('../src/components/Mapadinamico.jsx', import.meta.url), 'utf8'),
  ])
  assert.match(cliente, /import ClienteHome from '@\/components\/ClienteHome'/)
  assert.match(cliente, /clientHome=\{ClienteHome\}/)
  assert.doesNotMatch(corre, /ClienteHome|clientHome=/)
  assert.match(mapa, /dynamic\(\(\) => import\('@\/components\/ClienteHome'\)/)
  assert.match(mapa, /clientHome: ClientHome = LazyClienteHome/)
  assert.match(mapa, /<ClientHome\s/)
})

test('voltar restaura a entrada original do chat somente quando a origem é verificável', () => {
  const location = { origin: 'https://staging.example' }
  const previous = (url) => ({ canGoBack: true, currentEntry: { index: 3 }, entries: () => [{ index: 2, url }] })
  assert.equal(canGoBackToChatOrigin(previous('https://staging.example/corre/inbox?aba=chat'), location, '/corre/inbox'), true)
  assert.equal(canGoBackToChatOrigin(previous('https://outra.example/corre/inbox'), location, '/corre/inbox'), false)
  assert.equal(canGoBackToChatOrigin(previous('https://staging.example/pedido/a'), location, '/corre/inbox'), false)
  assert.equal(canGoBackToChatOrigin(undefined, location, '/corre/inbox'), false)
  assert.equal(canGoBackToChatOrigin({ canGoBack: true, currentEntry: { index: 3 }, entries: () => [] }, location, '/corre/inbox'), false)
  const key = 'correAqui:listState:v2:cliente'
  const values = new Map([['correAqui:returningToList', key], [key, JSON.stringify({ uid: 'test-user-a', ts: 100 })]])
  const storage = { getItem: (name) => values.get(name), removeItem: (name) => values.delete(name) }
  assert.equal(savedListReturnMode(storage, 'test-user-a', 101), 'cliente')
  assert.equal(savedListReturnMode(storage, 'test-user-b', 101), '')
  assert.equal(values.has('correAqui:returningToList'), false)
  values.set('correAqui:returningToList', key)
  assert.equal(savedListReturnMode(storage, 'test-user-a', 10 * 60_000 + 101), '')
})

test('100 alternâncias em 30 minutos simulados mantêm a cache limitada e invalidam a sessão anterior', () => {
  let time = 0
  const firstAccount = createSessionViewCache(() => time)
  let prefetches = 0
  const router = { prefetch: () => { prefetches++ } }
  const seen = new Set()
  for (let step = 0; step < 100; step++) {
    const key = 'view' + step
    firstAccount.set(key, { cursor: key }, 20_000)
    assert.equal(firstAccount.get(key).cursor, key)
    prefetchChatRoute(router, seen, key, 'corre')
    time += 18_000
  }
  assert.equal(time, 30 * 60_000)
  assert.equal(firstAccount.get('view98'), null)
  assert.equal(firstAccount.get('view99').cursor, 'view99')
  assert.ok(prefetches <= 8)
  firstAccount.clear()
  assert.equal(firstAccount.get('view99'), null)
  const nextAccount = createSessionViewCache(() => time)
  assert.equal(nextAccount.get('view99'), null)
  for (let i = 0; i < 11; i++) nextAccount.set('new' + i, i, 10_000)
  assert.equal(nextAccount.get('new0'), null)
  assert.equal(nextAccount.get('new10'), 10)
})

test('uma lista só restaura dados da modalidade e da conta que a gravaram', () => {
  const clientKey = listStateKeyForMode('cliente')
  const workerKey = listStateKeyForMode('corre')
  const values = new Map([
    [clientKey, JSON.stringify({ uid: 'cliente-a', modoApp: 'corre', tab: 'agenda', ts: 100 })],
    [workerKey, JSON.stringify({ uid: 'cliente-a', modoApp: 'corre', tab: 'agenda', ts: 100 })],
    ['correAqui:returningToList', clientKey],
  ])
  const storage = { getItem: (key) => values.get(key), removeItem: (key) => values.delete(key) }
  assert.equal(readListState(storage, 'cliente-a', 'cliente', 101), null)
  assert.equal(savedListReturnMode(storage, 'cliente-a', 101), '')
  assert.equal(readListState(storage, 'cliente-a', 'corre', 101)?.tab, 'agenda')
  assert.equal(readListState(storage, 'cliente-b', 'corre', 101), null)
  assert.equal(readListState(storage, 'cliente-a', 'corre', 99), null)
  assert.equal(readListState(storage, 'cliente-a', 'corre', 100 + 600_001), null)
})

test('cada UID conserva sua preferência e ignora o modo global e valores desconhecidos', () => {
  const values = new Map([['modoApp', 'corre']])
  const storage = { getItem: (key) => values.get(key), setItem: (key, value) => values.set(key, value) }
  assert.equal(readAppModePreference('conta-a', storage), '')
  rememberAppModePreference('conta-a', 'cliente', storage)
  rememberAppModePreference('conta-b', 'corre', storage)
  rememberAppModePreference('conta-a', 'profissional', storage)
  assert.equal(readAppModePreference('conta-a', storage), 'cliente')
  assert.equal(readAppModePreference('conta-b', storage), 'corre')
  assert.equal(readAppModePreference('conta-c', storage), '')
  assert.equal(readAppModePreference('', storage), '')
})

test('service worker fica neutro para APIs e serve apenas a página pública quando uma navegação perde conexão', async () => {
  const source = await readFile(new URL('../public/firebase-messaging-sw.js', import.meta.url), 'utf8')
  const origin = 'https://staging.example'
  const listeners = new Map()
  let online = true
  const requests = []
  const offline = new Response('Sem conexão')
  runInNewContext(source, {
    URL, Response, console,
    importScripts() { throw new Error('disabled in test') },
    self: {
      location: { origin, hostname: 'staging.example' },
      addEventListener: (event, handler) => listeners.set(event, handler),
    },
    fetch: async (request) => {
      requests.push(request.url)
      if (!online) throw new TypeError('offline')
      return new Response('Online')
    },
    caches: { open: async () => ({ match: async (path) => path === '/offline.html' ? offline : undefined }) },
  })
  const dispatch = (url, mode = 'same-origin') => {
    let response
    listeners.get('fetch')({ request: { method: 'GET', url, mode }, respondWith: (value) => { response = value } })
    return response
  }
  assert.equal(dispatch(origin + '/api/professional-search'), undefined)
  assert.equal(dispatch('https://staging.example.attacker.invalid/favicon.png'), undefined)
  assert.equal(dispatch(origin + '/chat/teste?_rsc=1'), undefined)
  assert.equal(await (await dispatch(origin + '/chat/teste', 'navigate')).text(), 'Online')
  online = false
  assert.equal(await dispatch(origin + '/chat/teste', 'navigate'), offline)
  online = true
  assert.equal(await (await dispatch(origin + '/chat/teste', 'navigate')).text(), 'Online')
  assert.equal(requests.length, 3)
})
