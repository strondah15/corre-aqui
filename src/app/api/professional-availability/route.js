import { accountSession } from '@/lib/accountSessionServer'
import { AccountRequestError, readAccountRequest } from '@/lib/accountSupportServer'
import { canAppearInPublicDirectory } from '@/lib/publicWorkProfile'
import { isWorkIdentity, professionalCoverageArea, publicWorkAvailability, readProfessionalWorkPreferences, resolveServiceLocation, WORK_PROFILE_BATCH_LIMIT } from '@/lib/professionalAvailabilityServer'
import { clientAddressCoverage } from '@/lib/professionalAvailability'

export const runtime = 'nodejs'
const headers = { 'Cache-Control': 'private, no-store' }

export async function GET(request) {
  try {
    const { database } = await accountSession(request)
    const raw = new URL(request.url).searchParams.get('ids') || ''
    const ids = raw.split(',')
    if (ids.length > WORK_PROFILE_BATCH_LIMIT || !ids.every(isWorkIdentity)) {
      return Response.json({ code: 'work_profiles_invalid' }, { status: 400, headers })
    }
    const entries = await Promise.all([...new Set(ids)].map(async (id) => {
      const profile = (await database.ref('publicProfiles/' + id).get()).val()
      if (!canAppearInPublicDirectory(profile)) return [id, null]
      const [record, acceptsImmediate] = await Promise.all([
        readProfessionalWorkPreferences(database, id),
        database.ref('users/' + id + '/settings/work/acceptNewServices').get(),
      ])
      return [id, publicWorkAvailability(record, {
        agendaOpen: profile.agendaAberta ?? profile.profissional?.agendaAberta,
        acceptsImmediate: acceptsImmediate.val(),
      })]
    }))
    return Response.json({ data: Object.fromEntries(entries) }, { headers })
  } catch (error) {
    const known = error instanceof AccountRequestError
    return Response.json({ code: known ? error.code : 'work_profiles_unavailable' }, { status: known ? error.status : 503, headers })
  }
}

export async function POST(request) {
  try {
    const { database, uid } = await accountSession(request)
    const body = await readAccountRequest(request)
    if (!body || !isWorkIdentity(body.professionalId) || !Object.keys(body).every((key) => ['professionalId', 'location'].includes(key))) {
      return Response.json({ code: 'work_profiles_invalid' }, { status: 400, headers })
    }
    const { professionalId, location } = body
    const profile = (await database.ref('publicProfiles/' + professionalId).get()).val()
    if (!canAppearInPublicDirectory(profile)) return Response.json({ code: 'work_profile_not_found' }, { status: 404, headers })
    const [work, point] = await Promise.all([
      readProfessionalWorkPreferences(database, professionalId),
      resolveServiceLocation(database, uid, location),
    ])
    if (!point) return Response.json({ code: 'work_address_required' }, { status: 400, headers })
    return Response.json({ data: { coverage: clientAddressCoverage(professionalCoverageArea(work), point) } }, { headers })
  } catch (error) {
    const known = error instanceof AccountRequestError
    return Response.json({ code: known ? error.code : 'work_profiles_unavailable' }, { status: known ? error.status : 503, headers })
  }
}
