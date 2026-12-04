import { municipalServiceRegion, searchMunicipalServiceRegions } from '@/lib/municipalServiceRegions'

export function GET(request) {
  const params = new URL(request.url).searchParams
  const id = params.get('id')
  if (id) {
    const city = municipalServiceRegion(id)
    return Response.json({ data: city ? { id: city.id, label: city.label, center: city.center } : null },
      { status: city ? 200 : 404, headers: { 'Cache-Control': 'public, max-age=300' } })
  }
  const query = params.get('q') || ''
  return Response.json({ data: searchMunicipalServiceRegions(query) }, { headers: { 'Cache-Control': 'public, max-age=300' } })
}
