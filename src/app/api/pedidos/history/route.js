import { NextResponse } from 'next/server'
import { getAuthenticatedUid, getCommercialDatabase } from '@/lib/commercialServer'
import { getClientOrderDetails, listClientOrderHistory } from '@/lib/clientOrderHistoryServer'

export const runtime = 'nodejs'
const headers = { 'Cache-Control': 'private, no-store' }

export async function GET(request) {
  let uid
  try {
    uid = await getAuthenticatedUid(request)
  } catch (error) {
    const status = error?.status === 503 ? 503 : 401
    return NextResponse.json({ code: status === 401 ? 'account_auth_required' : 'order_history_unavailable' }, { status, headers })
  }

  try {
    const database = getCommercialDatabase()
    const { searchParams } = request.nextUrl
    const id = searchParams.get('order')
    const data = id === null ? await listClientOrderHistory({
      database, uid,
      tab: searchParams.get('tab') || 'ativos',
      search: searchParams.get('search') || '',
      cursor: searchParams.get('cursor') || '',
    }) : await getClientOrderDetails({
      database, uid, id, kind: searchParams.get('kind'), withMap: searchParams.get('use') === 'map',
    })
    return NextResponse.json(data, { headers })
  } catch (error) {
    const status = error?.status || 500
    const code = status < 500 ? error.code : 'order_history_unavailable'
    return NextResponse.json({ code }, { status, headers })
  }
}
