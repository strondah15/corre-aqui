// Public municipal seats from the IBGE layer published by Infra S.A.
// https://geo.infrasa.gov.br/server/rest/services/Hosted/Sede_Municipal/FeatureServer/0
import rows from '../data/municipal-service-centers.json' with { type: 'json' }

const normalize = (value) => value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
const regions = rows.map(([id, name, uf, lat, lng]) => ({
  id, label: name + ' · ' + uf, center: { lat, lng }, search: normalize(name + ' ' + uf),
}))
const byId = new Map(regions.map((region) => [region.id, region]))
const byPublicName = new Map()
for (const region of regions) {
  const key = region.search
  byPublicName.set(key, byPublicName.has(key) ? null : region)
}

export function municipalServiceRegion(id) {
  return byId.get(id) || null
}

export function municipalServiceRegionForPublicName(city, uf) {
  if (typeof city !== 'string' || city.length > 120) return null
  const state = String(uf || '').trim()
  const name = normalize(city)
  const key = /^[a-z]{2}$/i.test(state) && !name.endsWith(' ' + state.toLowerCase())
    ? normalize(city + ' ' + state)
    : name
  return byPublicName.get(key) || null
}

export function searchMunicipalServiceRegions(query) {
  if (typeof query !== 'string' || query.length > 80) return []
  const search = normalize(query)
  if (search.length < 2) return []
  const terms = search.split(' ')
  return regions.filter((region) => terms.every((term) => region.search.includes(term)))
    .sort((a, b) => Number(b.search.startsWith(search)) - Number(a.search.startsWith(search)))
    .slice(0, 12).map(({ id, label }) => ({ id, label }))
}
