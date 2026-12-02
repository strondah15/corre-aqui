import { searchMunicipalServiceRegions } from '@/lib/municipalServiceRegions'

export function GET(request) {
  const query = new URL(request.url).searchParams.get('q') || ''
  return Response.json({ data: searchMunicipalServiceRegions(query) }, { headers: { 'Cache-Control': 'public, max-age=300' } })
}
