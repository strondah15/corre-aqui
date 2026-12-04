import { AccountRequestError, acknowledgeSupportRequest, createSupportRequest, listSupportRequests, readAccountRequest } from '@/lib/accountSupportServer'
import { accountSession } from '@/lib/accountSessionServer'

export const runtime = 'nodejs'

async function respond(action, status = 200) {
  const headers = { 'Cache-Control': 'private, no-store' }
  try {
    return Response.json({ ok: true, data: await action() }, { status, headers })
  } catch (error) {
    const known = error instanceof AccountRequestError
    return Response.json({ ok: false, code: known ? error.code : 'account_service_unavailable' }, { status: known ? error.status : 503, headers })
  }
}

export function POST(request) {
  return respond(async () => {
    const session = await accountSession(request)
    const body = await readAccountRequest(request)
    return createSupportRequest({ ...session, body })
  }, 201)
}

export function GET(request) {
  return respond(async () => listSupportRequests(await accountSession(request)))
}

export function PATCH(request) {
  return respond(async () => {
    const session = await accountSession(request)
    const body = await readAccountRequest(request)
    return acknowledgeSupportRequest({ ...session, id: body?.id })
  })
}
