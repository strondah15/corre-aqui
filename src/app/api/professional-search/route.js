import { accountSession } from '@/lib/accountSessionServer'
import { AccountRequestError, readAccountRequest } from '@/lib/accountSupportServer'
import { WorkAvailabilityError } from '@/lib/professionalAvailability'
import { searchWithProfessionalIndex } from '@/lib/professionalSearchIndexServer'

export const runtime = 'nodejs'
const headers = { 'Cache-Control': 'private, no-store' }

export async function POST(request) {
  try {
    const { database, uid } = await accountSession(request)
    const input = await readAccountRequest(request)
    return Response.json({ data: await searchWithProfessionalIndex({ database, uid, input }) }, { headers })
  } catch (error) {
    const known = error instanceof AccountRequestError || error instanceof WorkAvailabilityError
    return Response.json({ code: known ? error.code : 'professional_search_unavailable' }, { status: known ? error.status : 503, headers })
  }
}
