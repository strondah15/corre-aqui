import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import test from 'node:test'

import { normalizeProfessionalSearch, scoreProfessionalSearch, sortProfessionalSearchResults } from '../src/lib/professionalSearch.js'
import { approximateServiceBase, assessPublicOrderWorkArea, classifyPublicOrderArea, classifyServiceSearch, publicOrderPosition } from '../src/lib/serviceGeography.js'
import { professionalCoverageArea, publicWorkAvailability, resolveServiceLocation, updateProfessionalWorkPreferences } from '../src/lib/professionalAvailabilityServer.js'

const appSource = new URL('../src/', import.meta.url)
const aliases = registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('@/')) return next(new URL(specifier.slice(2) + '.js', appSource).href, context)
    if (context.parentURL?.startsWith(appSource.href) && /^\.{1,2}\//.test(specifier) && !specifier.endsWith('.js')) {
      return next(specifier + '.js', context)
    }
    return next(specifier, context)
  },
})
const { searchProfessionalDirectory } = await import('../src/lib/professionalSearchServer.js')
aliases.deregister()

const point = { lat: -22.911, lng: -43.255 }
const far = { lat: -23.55, lng: -46.62 }
const now = Date.parse('2026-12-01T14:00:00Z')
const makeProfile = (uid, settings = {}) => ({
  uid, nome: 'Pessoa de Teste', cidade: 'Rio de Janeiro', bairro: 'Centro', isProfissional: true, profCategorias: ['reparos'],
  portfolioSchemaVersion: 2, ...settings,
})

function mockDatabase(records) {
  const values = new Map(Object.entries(records))
  const reads = []
  const queries = []
  const snapshot = (value, key) => ({ key, val: () => value ?? null, exists: () => value != null })
  return {
    reads, queries, values,
    ref(path) {
      return {
        async get() { reads.push(path); return snapshot(values.get(path)) },
        orderByKey() {
          assert.equal(path, 'publicProfiles')
          let after = ''
          return {
            startAfter(key) { after = key; return this },
            limitToFirst(limit) {
              return { async get() {
                queries.push({ after, limit })
                const children = Object.entries(values.get(path)).sort().filter(([key]) => key > after).slice(0, limit)
                return { forEach: (visit) => children.forEach(([key, value]) => { visit(snapshot(value, key)) }) }
              } }
            },
          }
        },
        async transaction(change) {
          const updated = change(values.get(path) ?? null)
          if (updated === undefined) return { committed: false, snapshot: snapshot(values.get(path)) }
          values.set(path, updated)
          return { committed: true, snapshot: snapshot(updated) }
        },
      }
    },
  }
}

function canonical(id, fields = {}) {
  return {
    id, schemaVersion: 2, nome: 'Conserto hidráulico', descricao: 'Limpeza de caixa d’água e desentupimento',
    categoriaId: 'reparos', categoriaNome: 'Reparos', faixaPreco: 'R$ 70,00', ativo: true, atendeDomicilio: true,
    revision: 1, createdAt: now - 60_000, updatedAt: now - 60_000, ...fields,
  }
}

const search = (database, input, uid = 'buyer') => searchProfessionalDirectory({ database, uid, input, now })

test('descoberta no mapa exige endereço próprio e retorna apenas referências públicas regionais', async () => {
  const cityArea = { modes: ['client_address'], radiusKm: 10, municipalityId: '3304557' }
  const database = mockDatabase({
    publicProfiles: {
      professional: makeProfile('professional'),
      namedCity: makeProfile('namedCity', { cidade: 'Rio de Janeiro · RJ' }),
      remote: makeProfile('remote', { cidade: 'Rio de Janeiro · RJ' }),
      noRegion: makeProfile('noRegion', { local: { lat: -22.9101, lng: -43.2559 } }),
      distant: makeProfile('distant', { cidade: 'São Paulo · SP' }),
      incompatible: makeProfile('incompatible', { cidade: 'Rio de Janeiro · RJ' }),
      closed: makeProfile('closed', { cidade: 'Rio de Janeiro · RJ', agendaAberta: false }),
    },
    'enderecos/buyer/own-address': point,
    'enderecos/outsider/private-address': far,
    'professionalWorkPreferences/professional': { area: cityArea, base: { lat: -22.91567, lng: -43.25543 } },
    'professionalWorkPreferences/remote': { area: { modes: ['remote'] }, base: point },
    'professionalWorkPreferences/incompatible': { area: { modes: ['client_address'], radiusKm: 1 }, base: far },
    'users/closed/settings/work/acceptNewServices': false,
    'professionalServices/professional': { active: canonical('active') },
  })
  await assert.rejects(search(database, { view: 'map' }), { code: 'professional_search_invalid' })
  await assert.rejects(search(database, { view: 'map', location: { addressId: 'private-address' } }), { code: 'work_address_required' })
  const mapped = await search(database, { view: 'map', location: { addressId: 'own-address' } })
  assert.deepEqual(new Set(mapped.results.map(({ uid }) => uid)), new Set(['professional', 'namedCity']))
  assert.deepEqual(mapped.reference, { lat: -22.91, lng: -43.25 })
  const professional = mapped.results.find(({ uid }) => uid === 'professional')
  assert.equal(professional.mapLocation.label, 'Rio de Janeiro · RJ')
  assert.equal(professional.matchedService.id, 'active')
  assert.doesNotMatch(JSON.stringify(professional), /22\.91567|43\.25543|privateAddress|center/)
  assert.ok(!database.reads.includes('professionalServices/distant'))
  const matchingService = await search(database, { view: 'map', query: 'hidráulico desentupimneto', location: { addressId: 'own-address' } })
  assert.deepEqual(matchingService.results.map(({ uid }) => uid), ['professional'])
  assert.deepEqual(matchingService.reference, mapped.reference)
  const regular = await search(database, { location: { point } })
  assert.ok(!regular.reference && regular.results.every(({ mapLocation }) => !mapLocation))
})

test('a busca normaliza caixa, acentos, plural, sinônimos e um erro de digitação', () => {
  const testFields = [['João da Silva', 9], ['Instalações elétricas', 8], ['Manutenção de torneiras', 3]]
  for (const term of ['JOAO', 'instalação', 'torneira', 'reparo', 'ELETRCISTA', 'torniera', 'joão reparos']) {
    const fields = term === 'ELETRCISTA' ? [['Eletricista', 7]] : testFields
    assert.ok(scoreProfessionalSearch(normalizeProfessionalSearch(term), fields) > 0, term)
  }
  assert.equal(scoreProfessionalSearch(['madeira', 'torneira'], testFields), null)
  assert.ok(scoreProfessionalSearch(['joao'], [['João', 9]]) > scoreProfessionalSearch(['joao'], [['Joa', 9]]))
})

test('modo, privacidade do perfil, nome, especialidade, categoria e catálogo ativo', async () => {
  const database = mockDatabase({
    publicProfiles: {
      provider: makeProfile('provider', { nome: 'João Silva', profTitulo: 'Encanador', telefone: 'privado', portfolio: [{ nome: 'Entrada legada removida' }] }),
      hidden: makeProfile('hidden', { nome: 'João Oculto', profileVisible: false }),
      runner: makeProfile('runner', { nome: 'João Corre', isProfissional: false, isCorre: true, correTitulo: 'Entregador' }),
    },
    'professionalServices/provider': {
      active: canonical('active'),
      inactive: canonical('inactive', { nome: 'Trabalho inativo', ativo: false }),
    },
    'publicPortfolio/provider': { legacy: { nome: 'Antigo de homologação' } },
  })
  const uids = ({ results }) => results.map(({ uid }) => uid)
  assert.deepEqual(uids(await search(database, { query: 'JOÃO' })), ['provider'])
  assert.deepEqual(uids(await search(database, { query: 'joão', mode: 'corre' })), ['runner'])
  assert.deepEqual(uids(await search(database, { query: 'encanamento', categoryId: 'reparos' })), ['provider'])
  for (const query of ['CONSERTO HIDRAULICO', 'desentupimnto']) {
    assert.equal((await search(database, { query })).results[0].matchedService.id, 'active')
  }
  assert.deepEqual(uids(await search(database, { query: 'inativo' })), [])
  assert.deepEqual(uids(await search(database, { query: 'homologação' })), [])
  assert.deepEqual(uids(await search(database, { query: 'removida' })), [])
  assert.deepEqual(uids(await search(database, { query: 'joão' }, 'provider')), [])
  assert.ok(!database.reads.includes('professionalServices/hidden'))
  assert.ok(!database.reads.includes('publicPortfolio/provider'))
})

test('quem atua nas duas modalidades aparece com as especialidades e os serviços de cada uma', async () => {
  const database = mockDatabase({
    publicProfiles: {
      both: makeProfile('both', {
        isCorre: true, isProfissional: true, profileType: 'both',
        correTitulo: 'Entregador', correCategorias: ['entregas'],
        profTitulo: 'Especialista em marcenaria', profCategorias: ['casa'],
      }),
    },
    'professionalServices/both': {
      delivery: canonical('delivery', { categoriaId: 'entregas', categoriaNome: 'Entregas', nome: 'Levar encomendas', descricao: '' }),
      repair: canonical('repair', { nome: 'Reparo de fechadura', descricao: '' }),
    },
  })
  const corre = await search(database, { mode: 'corre', query: 'encomendas' })
  assert.equal(corre.results[0].specialty, 'Entregador')
  assert.equal(corre.results[0].matchedService.id, 'delivery')
  assert.deepEqual((await search(database, { mode: 'corre', query: 'fechadura' })).results, [])
  const pro = await search(database, { mode: 'profissional', query: 'fechadura' })
  assert.equal(pro.results[0].specialty, 'Especialista em marcenaria')
  assert.equal(pro.results[0].matchedService.id, 'repair')
  assert.deepEqual((await search(database, { mode: 'profissional', categoryId: 'entregas' })).results, [])
})

test('páginas sem correspondências mantêm cursor, preservam resultados seguintes e não repetem perfis', async () => {
  const profiles = Object.fromEntries(Array.from({ length: 43 }, (_, index) => {
    const uid = 'person' + String(index).padStart(2, '0')
    return [uid, makeProfile(uid, index > 39 ? { nome: 'Pessoa Almirante' } : {})]
  }))
  const database = mockDatabase({ publicProfiles: profiles })
  const first = await search(database, { query: 'almirante' })
  assert.deepEqual(first, { results: [], cursor: 'person39' })
  const next = await search(database, { query: 'almirante', cursor: first.cursor })
  assert.deepEqual(next.results.map(({ uid }) => uid), ['person40', 'person41', 'person42'])
  assert.equal(next.cursor, null)
  const regular = await search(database, {})
  const regularNext = await search(database, { cursor: regular.cursor })
  assert.equal(regular.results.length, 12)
  assert.equal(new Set([...regular.results, ...regularNext.results].map(({ uid }) => uid)).size, 24)
  assert.ok(database.queries.every(({ limit }) => limit === 41))
  const discovery = await search(database, { view: 'discover' })
  assert.equal(discovery.results.length, 12)
  assert.equal(discovery.cursor, null)
  assert.deepEqual(database.queries.at(-1), { after: '', limit: 17 })
})

test('busca com endereço de outro bairro ou cidade prioriza cobertura, sem omitir outras regiões ou vazar coordenadas', async () => {
  const configured = (base, modes) => ({ area: { modes, ...(modes.includes('client_address') ? { radiusKm: 2 } : {}) }, base })
  const database = mockDatabase({
    publicProfiles: {
      aOutside: makeProfile('aOutside', { nome: 'Fora Área' }), bUnknown: makeProfile('bUnknown'),
      cRemote: makeProfile('cRemote', { cidade: 'São Paulo' }), zNearby: makeProfile('zNearby'),
    },
    'enderecos/buyer/work': point,
    'enderecos/another/otherLocation': far,
    'professionalWorkPreferences/aOutside': configured(far, ['client_address']),
    'professionalWorkPreferences/zNearby': { ...configured(approximateServiceBase(point), ['client_address']), privateAddress: 'SENSIVEL' },
    'professionalWorkPreferences/cRemote': configured(far, ['remote']),
    'publicAvailability/zNearby': { online: true, lastSeen: now - 2_000 },
    'publicAvailability/aOutside': { online: true, lastSeen: now - 65_000 },
  })
  const result = await search(database, { location: { addressId: 'work' } })
  assert.deepEqual(result.results.map(({ group }) => group), ['in_area', 'remote', 'outside', 'unconfirmed'])
  assert.deepEqual(result.results.map(({ online }) => online), [true, false, false, false])
  assert.doesNotMatch(JSON.stringify(result), /SENSIVEL|center|privateAddress|latitude|longitude|"lat"|"lng"/)
  assert.equal((await search(database, { location: { point: far } })).results[0].uid, 'aOutside')
  await assert.rejects(search(database, { location: { addressId: 'otherLocation' } }), { code: 'work_address_required' })
  await assert.rejects(search(database, { location: { addressId: 'work' } }, 'another'), { code: 'work_address_required' })
  await assert.rejects(search(database, { location: { addressId: '../another/otherLocation' } }), { code: 'work_address_required' })
  await assert.rejects(search(database, { mode: 'admin' }), { code: 'professional_search_invalid' })
  await assert.rejects(search(database, { cursor: 'uid/subpath' }), { code: 'professional_search_invalid' })
  assert.equal(sortProfessionalSearchResults(result.results[0], result.results[2]) < 0, true)
})

test('cobertura e serviço exibido usam a mesma modalidade na busca de transição', async () => {
  const database = mockDatabase({
    publicProfiles: { provider: makeProfile('provider') },
    'professionalServices/provider': {
      shop: canonical('shop', { nome: 'Calibração de microscópio', atendeDomicilio: false }),
      visit: canonical('visit', { nome: 'Manutenção de laboratório', descricao: 'Calibração de microscópio' }),
    },
    'professionalWorkPreferences/provider': {
      area: { modes: ['own_location', 'client_address'], radiusKm: 2 }, base: point,
    },
  })
  const query = 'microscópio'
  const [withoutAddress] = (await search(database, { query })).results
  assert.equal(withoutAddress.matchedService.id, 'shop')
  assert.equal(withoutAddress.group, 'unconfirmed')

  const [nearby] = (await search(database, { query, location: { point } })).results
  assert.equal(nearby.matchedService.id, 'visit')
  assert.equal(nearby.group, 'in_area')

  const [outside] = (await search(database, { query, location: { point: far } })).results
  assert.equal(outside.matchedService.id, 'visit')
  assert.equal(outside.group, 'outside')
})

test('preferência de base de atendimento usa endereço próprio, persiste referência aproximada e mantém revisão', async () => {
  const database = mockDatabase({ 'publicProfiles/worker': makeProfile('worker'), 'enderecos/worker/home': point, 'enderecos/another/other': far })
  const setBase = (base, expectedRevision = 0) => updateProfessionalWorkPreferences({
    database, uid: 'worker', input: { section: 'area', value: { modes: ['client_address'], radiusKm: 1 }, expectedRevision, base },
  })
  await assert.rejects(setBase({ source: 'address', addressId: 'other' }), { code: 'work_base_invalid' })
  await assert.rejects(setBase(null), { code: 'work_area_region_required' })
  const saved = await setBase({ source: 'address', addressId: 'home' })
  const center = professionalCoverageArea(saved).center
  assert.deepEqual(center, approximateServiceBase(point))
  assert.notDeepEqual(center, point)
  assert.equal(publicWorkAvailability(saved).area.hasReference, true)
  assert.equal(publicWorkAvailability(saved).area.center, undefined)
  await assert.rejects(setBase({ source: 'map', point: far }), { code: 'work_preferences_conflict' })
  const moved = await setBase({ source: 'gps', point: far }, 1)
  assert.deepEqual(professionalCoverageArea(moved).center, far)
  assert.deepEqual(await resolveServiceLocation(database, 'worker', { addressId: 'home' }), point)
})

test('área de pedidos diferencia descoberta aproximada, alertas locais, aceitação exata e legado', () => {
  const area = { center: point, radiusKm: 2, modes: ['client_address'] }
  assert.equal(classifyPublicOrderArea(area, point), 'inside')
  assert.equal(classifyPublicOrderArea(area, far), 'outside')
  assert.equal(classifyPublicOrderArea({ ...area, radiusKm: 0 }, far), 'nonlocal')
  assert.equal(classifyPublicOrderArea(area, { lat: point.lat + 0.017, lng: point.lng }), 'unknown')
  assert.equal(classifyPublicOrderArea(null, point), 'unknown')
  assert.equal(assessPublicOrderWorkArea(area, point), '')
  assert.equal(assessPublicOrderWorkArea(area, far), 'work_address_outside_radius')
  assert.equal(assessPublicOrderWorkArea(area, null), 'work_order_location_unconfirmed')
  assert.equal(assessPublicOrderWorkArea({ ...area, radiusKm: 0 }, far), '')
  assert.equal(assessPublicOrderWorkArea(null, far), '')
  assert.equal(assessPublicOrderWorkArea({ modes: ['remote'] }, point), 'work_mode_unavailable')
  assert.deepEqual(publicOrderPosition({ local: { latitude: String(point.lat), longitude: point.lng } }), point)
  assert.equal(publicOrderPosition({ local: { lat: '', lng: 0 } }), null)
  assert.equal(classifyServiceSearch(area, null, ['client_address']).group, 'unconfirmed')
  assert.equal(classifyServiceSearch(area, far, ['remote', 'client_address']).group, 'remote')
})

test('rotas delimitam a autoridade pelo UID autenticado e condicionam o aceite antes da transação', () => {
  const source = (path) => readFileSync(new URL(path, appSource), 'utf8')
  for (const path of ['app/api/professional-search/route.js', 'app/api/professional-availability/route.js']) {
    assert.match(source(path), /\{ database, uid \} = await accountSession\(request\)/)
  }
  const claim = source('app/api/pedidos/claim/route.js')
  assert.ok(claim.indexOf('assessPublicOrderWorkArea(area, publicOrderPosition(pedido))') < claim.indexOf(".transaction((current)"))
  assert.match(claim, /assessPublicOrderWorkArea\(area, publicOrderPosition\(current\)\)/)
  assert.match(source('app/api/pedidos/create/route.js'), /await resolveServiceLocation\(database, uid, input.serviceLocation\)/)
  const openOrders = source('components/Mapadinamico.jsx')
  assert.match(openOrders, /openOrderPageQuery\(database, publicPageCursor\)/)
  assert.match(source('app/pedidos/page.js'), /openOrderPageQuery\(database, cursor\)/)
  assert.match(source('lib/publicOrderFeed.js'), /limitToLast\(PUBLIC_ORDER_PAGE_SIZE \+ 1\)/)
  assert.match(source('components/CorrePainelPage.jsx'), /orderByChild\(participant\), equalTo\(uid\)/)
  assert.match(openOrders, /filter\(\(pedido\) => pedido.geoCoverage === 'inside'\)/)
})
