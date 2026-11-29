import { changeAttendanceNegotiation } from '@/lib/attendanceNegotiationServer'
import { attendancePricingError, attendancePricingResponse, authenticateAttendancePricing } from '@/lib/attendancePricingApi'

export const runtime = 'nodejs'

export async function POST(request) {
  try {
    const auth = await authenticateAttendancePricing(request)
    const command = await request.json().catch(() => null)
    const result = await changeAttendanceNegotiation({ ...auth, command })
    return attendancePricingResponse({ ok: true, ...result })
  } catch (error) {
    return attendancePricingError(error)
  }
}
