import { changeAttendanceNegotiation } from '@/lib/attendanceNegotiationServer'
import { attendancePricingError, attendancePricingResponse, authenticateAttendancePricing } from '@/lib/attendancePricingApi'
import { storeAttendanceProposalNotification } from '@/lib/attendanceProposalNotifications'

export const runtime = 'nodejs'

export async function POST(request) {
  try {
    const auth = await authenticateAttendancePricing(request)
    const command = await request.json().catch(() => null)
    const result = await changeAttendanceNegotiation({ ...auth, command })
    await storeAttendanceProposalNotification(auth.database, command, result.negotiation).catch(() => {
      console.error('[attendance-pricing] proposal_notification_unavailable')
    })
    return attendancePricingResponse({ ok: true, ...result })
  } catch (error) {
    return attendancePricingError(error)
  }
}
