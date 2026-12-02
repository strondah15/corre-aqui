import { AccountRequestError, readAccountRequest } from '@/lib/accountSupportServer'
import { accountSession } from '@/lib/accountSessionServer'
import { WorkAvailabilityError } from '@/lib/professionalAvailability'
import { ownerWorkPreferences, professionalCoverageArea, readProfessionalWorkPreferences, updateProfessionalWorkPreferences } from '@/lib/professionalAvailabilityServer'

const headers = { 'Cache-Control': 'private, no-store' }
export const runtime = 'nodejs'

async function handle(request, write) {
  try {
    const { database, uid } = await accountSession(request)
    const record = write
      ? await updateProfessionalWorkPreferences({ database, uid, input: await readAccountRequest(request) })
      : await readProfessionalWorkPreferences(database, uid)
    const orderArea = !write && new URL(request.url).searchParams.get('use') === 'orders'
      ? { orderArea: professionalCoverageArea(record) } : {}
    return Response.json({ data: { ...ownerWorkPreferences(record), ...orderArea } }, { headers })
  } catch (error) {
    const known = error instanceof AccountRequestError || error instanceof WorkAvailabilityError
    return Response.json({ code: known ? error.code : 'work_preferences_unavailable' }, { headers, status: known ? error.status : 503 })
  }
}

export const GET = (request) => handle(request, false)
export const PUT = (request) => handle(request, true)
