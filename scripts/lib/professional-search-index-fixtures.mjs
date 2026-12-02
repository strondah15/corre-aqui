import { registerHooks } from 'node:module'
import cities from '../../src/data/municipal-service-centers.json' with { type: 'json' }

const source = new URL('../../src/', import.meta.url)
const aliases = registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('@/')) return next(new URL(specifier.slice(2) + '.js', source).href, context)
    if (context.parentURL?.startsWith(source.href) && /^\.{1,2}\//.test(specifier) && !/\.(js|json)$/.test(specifier)) return next(specifier + '.js', context)
    return next(specifier, context)
  },
})
export const { publishInitialSearchIndex, readSearchIndexBackfill, refreshProfessionalSearchEntries, professionalSearchSourceUid, syncProfessionalSearchSourceWrite } = await import('../../src/lib/professionalSearchIndexPublisher.js')
export const { searchWithProfessionalIndex } = await import('../../src/lib/professionalSearchIndexServer.js')
export const { createProfessionalSearchStore, PROFESSIONAL_SEARCH_INDEX_ROOT } = await import('../../src/lib/professionalSearchIndexStore.js')
export const { projectProfessionalSearchDocument } = await import('../../src/lib/professionalSearchProfile.js')
export const { createProfessionalSearchIndexWorker } = await import('../../src/lib/professionalSearchIndexWorker.js')
aliases.deregister()

export const NOW = Date.parse('2026-12-01T15:00:00Z')
export const VIEWER = 'viewer-test'
export const BEST_UID = 'zz-relevant-professional'
export const NEAR = { lat: -22.905, lng: -43.18 }
export const FAR = { lat: -12.971, lng: -38.511 }

export function service(id, name, description, fields = {}) {
  return { id, schemaVersion: 2, sourceSchemaVersion: 2, nome: name, descricao: description, categoriaId: 'reparos',
    categoriaNome: 'Reparos', faixaPreco: 'R$ 85', atendeDomicilio: true, ativo: true, revision: 1,
    createdAt: NOW - 60_000, updatedAt: NOW - 2_000, ...fields }
}

export function worker(uid, fields = {}) {
  return { uid, nome: 'Helena Almeida', cidade: 'Nova Iguaçu', isProfissional: true, profCategorias: ['reparos'],
    profTitulo: 'Prestador de Serviços', portfolioSchemaVersion: 2, ...fields }
}

export function mockSearchFirebase(readSource = () => null) {
  const values = new Map()
  const counts = { bytes: 0, reads: 0, sourceProfiles: 0, segments: 0, writes: 0, writtenBytes: 0 }
  const segmentIds = new Set()
  const snapshot = (value) => ({ val: () => value ?? null })
  return {
    values, counts, segmentIds,
    reset() { for (const key of Object.keys(counts)) counts[key] = 0; segmentIds.clear() },
    ref(path) {
      return {
        async get() {
          const value = values.has(path) ? values.get(path) : readSource(path)
          counts.reads++
          if (path.startsWith('publicProfiles/')) counts.sourceProfiles++
          if (path.startsWith(PROFESSIONAL_SEARCH_INDEX_ROOT + '/segments/')) {
            counts.segments++
            segmentIds.add(path.split('/').at(-1))
          }
          counts.bytes += Buffer.byteLength(JSON.stringify(value ?? null))
          return snapshot(value)
        },
        async set(value) {
          counts.writes++
          counts.writtenBytes += Buffer.byteLength(JSON.stringify(value))
          if (value === null) values.delete(path)
          else values.set(path, value)
        },
        async transaction(change) {
          const stored = values.get(path) ?? null
          const next = change(stored)
          if (next === undefined) return { committed: false, snapshot: snapshot(stored) }
          counts.writes++
          counts.writtenBytes += Buffer.byteLength(JSON.stringify(next))
          values.set(path, next)
          return { committed: true, snapshot: snapshot(next) }
        },
      }
    },
  }
}

const byState = new Map()
for (const city of cities) {
  if (!byState.has(city[2])) byState.set(city[2], [])
  byState.get(city[2]).push(city)
}
export const benchmarkRegions = Array.from(byState.values()).flatMap((towns) => [towns[Math.floor(towns.length / 4)], towns[Math.floor(3 * towns.length / 4)]])
  .concat([['3304557', 'Rio de Janeiro', 'RJ', NEAR.lat, NEAR.lng]])
const firstNames = ['Adriana', 'Amanda', 'Breno', 'Carlos', 'Davi', 'Eduardo', 'Fernanda', 'Gustavo', 'Helena', 'Isabela', 'João', 'Karina', 'Lucas', 'Marina', 'Nicolas', 'Patrícia', 'Rafael', 'Sabrina', 'Verônica']
const familyNames = ['Almeida', 'Barbosa', 'Campos', 'Dias', 'Ferreira', 'Garcia', 'Lima', 'Machado', 'Nunes', 'Oliveira', 'Pereira', 'Ramos', 'Santana', 'Teixeira', 'Vieira']
const specialties = ['Eletricista', 'Pintor', 'Encanador', 'Montador de móveis', 'Assistência de informática', 'Limpeza profissional', 'Manutenção técnica']
const offerings = [
  ['Instalações elétricas', 'Instalação de circuito, luminárias, interruptores e tomadas'],
  ['Pintura residencial', 'Repintura de fachada, telhado, paredes e tetos'],
  ['Conserto hidráulico', 'Manutenção de torneiras, encanamento e vazamentos'],
  ['Montagem de móveis', 'Montagem de armários, mesas, prateleiras e estantes'],
  ['Conserto de computadores', 'Atualização de computadores, roteadores e configuração de rede'],
  ['Limpeza pós-obra', 'Faxina de casas, apartamentos e escritórios'],
  ['Manutenção de equipamentos', 'Diagnóstico, reparo de máquinas e peças'],
]
const categoryIds = ['reparos', 'reparos', 'reparos', 'casa', 'tecnologia', 'limpeza', 'reparos']

export function benchmarkWorker(index) {
  const best = index === -1
  const uid = best ? BEST_UID : 'worker_' + index.toString(36).padStart(6, '0')
  const place = best ? benchmarkRegions.at(-1) : benchmarkRegions[index % benchmarkRegions.length]
  const [, city, uf, lat, lng] = place
  const kind = best ? 0 : Math.floor(index / benchmarkRegions.length) % specialties.length
  const area = best ? { modes: ['client_address'], radiusKm: 12, center: NEAR }
    : index % 15 === 0 ? null : {
      modes: index % 7 === 0 ? ['remote'] : index % 10 === 0 ? ['client_address', 'remote'] : ['client_address'],
      center: { lat: lat + (index % 11 - 5) * 0.005, lng: lng + (index % 13 - 6) * 0.005 },
      radiusKm: 1 + (index % 50),
    }
  if (area && !area.modes.includes('client_address')) delete area.radiusKm
  const name = best ? 'Oficina de Telescópios' : firstNames[index % firstNames.length] + ' ' + familyNames[Math.floor(index / firstNames.length) % familyNames.length]
  const profile = worker(uid, { nome: name, cidade: city + ' · ' + uf, profTitulo: specialties[kind],
    profCategorias: [categoryIds[kind]], isCorre: index % 4 === 0, correTitulo: 'Ajuda rápida',
  })
  const [title, description] = offerings[kind]
  const services = [service('servico-a', best ? 'Reparo de telescópio' : title, best ? 'Ajuste de telescópio astronômico' : description,
    { categoriaId: categoryIds[kind] })]
  if (!best && index % 5 === 0) services.push(service('servico-b', 'Avaliação de equipamento', 'Consulta e orçamento com agendamento'))
  if (!best && index % 281 === 3) services.push(service('servico-optico', 'Reparo de telescópio', 'Manutenção de equipamentos astronômicos'))
  return { uid, profile, services, area }
}

export function benchmarkSource(path) {
  const [root, uid, ...rest] = path.split('/')
  if (root === 'enderecos' && uid === VIEWER) return rest[0] === 'near' ? NEAR : null
  if (typeof uid !== 'string') return null
  const index = uid === BEST_UID ? -1 : uid.startsWith('worker_') ? Number.parseInt(uid.slice(7), 36) : NaN
  if (!Number.isFinite(index)) return null
  const source = benchmarkWorker(index)
  if (root === 'publicProfiles') return source.profile
  if (root === 'users' && rest[0] === 'portfolioSchemaVersion') return 2
  if (root === 'professionalWorkPreferences' && source.area) {
    const { center, ...area } = source.area
    return { area, base: center }
  }
  if (root === 'professionalServices') {
    const services = Object.fromEntries(source.services.map(({ sourceSchemaVersion: _, ...stored }) => [stored.id, stored]))
    return rest.length ? services[rest[0]] ?? null : services
  }
  return null
}
