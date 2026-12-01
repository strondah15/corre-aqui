import { accountReviewHistory, AccountRequestError } from '@/lib/accountSupportServer'
import { accountSession } from '@/lib/accountSessionServer'

export const runtime = 'nodejs'

export async function GET(request) {
  const headers = { 'Cache-Control': 'private, no-store' }
  try {
    const session = await accountSession(request)
    const direction = new URL(request.url).searchParams.get('direction')
    const items = await accountReviewHistory({ ...session, direction })
    return Response.json({ items }, { headers })
  } catch (error) {
    const status = error instanceof AccountRequestError ? error.status : 503
    return Response.json({ code: error instanceof AccountRequestError ? error.code : 'account_service_unavailable' }, { status, headers })
  }
}
