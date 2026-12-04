import { collectAttendanceEarnings } from '@/lib/attendanceEarnings'
import { attendancePricingError, attendancePricingResponse, authenticateAttendancePricing } from '@/lib/attendancePricingApi'

export const runtime = 'nodejs'

export async function GET(request) {
  try {
    const { uid, database } = await authenticateAttendancePricing(request)
    const [pedidos, privateRequests, agendamentos] = await Promise.all([
      database.ref('pedidos').orderByChild('aceite/id').equalTo(uid).get(),
      database.ref('privateRequests').orderByChild('profissionalId').equalTo(uid).get(),
      database.ref('agendamentos').orderByChild('profissionalId').equalTo(uid).get(),
    ])
    return attendancePricingResponse({
      ok: true,
      rows: collectAttendanceEarnings({
        uid, pedidos: pedidos.val() || {}, privateRequests: privateRequests.val() || {}, agendamentos: agendamentos.val() || {},
      }),
    })
  } catch (error) {
    return attendancePricingError(error)
  }
}
