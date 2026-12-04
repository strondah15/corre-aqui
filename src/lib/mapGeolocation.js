import { serviceCoordinates } from './professionalAvailability.js'

const TARGET_ACCURACY_METRES = 25
const POSITION_TIMEOUT_MS = 8_000

function positionError(code) {
  return Object.assign(new Error(code), { code })
}

export function mapPositionErrorMessage(error) {
  switch (error?.code) {
    case 1: return 'Permissão de localização negada. Você pode escolher um endereço ou marcar no mapa.'
    case 'unsupported': return 'A localização está indisponível neste navegador.'
    case 'timeout':
    case 3: return 'A localização demorou para responder. Tente novamente ou escolha um endereço.'
    default: return 'Não foi possível usar sua localização. Escolha um endereço ou marque o mapa.'
  }
}

export function findMapPosition(geolocation, { signal, timeoutMs = POSITION_TIMEOUT_MS } = {}) {
  if (signal?.aborted) return Promise.reject(positionError('aborted'))
  if (!geolocation?.watchPosition) return Promise.reject(positionError('unsupported'))

  return new Promise((resolve, reject) => {
    let best = null
    let watchId
    let settled = false
    const finish = (error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      if (watchId !== undefined) geolocation.clearWatch(watchId)
      if (error) reject(error)
      else resolve(best)
    }
    const abort = () => finish(positionError('aborted'))
    const timer = setTimeout(() => finish(best ? null : positionError('timeout')), timeoutMs)
    signal?.addEventListener('abort', abort, { once: true })

    try {
      watchId = geolocation.watchPosition(({ coords }) => {
        if (settled || !coords) return
        const point = serviceCoordinates({ lat: coords.latitude, lng: coords.longitude })
        const accuracy = Number.isFinite(coords.accuracy) && coords.accuracy > 0 ? coords.accuracy : null
        if (!point) return
        if (!best || (accuracy !== null && (best.accuracy === null || accuracy <= best.accuracy))) best = { ...point, accuracy }
        if (accuracy !== null && accuracy <= TARGET_ACCURACY_METRES) finish()
      }, (error) => {
        if (error.code === 1) finish(error)
        else if (error.code === 3 && best) finish()
      }, { enableHighAccuracy: true, maximumAge: 0, timeout: timeoutMs })
      if (settled) geolocation.clearWatch(watchId)
    } catch (error) {
      finish(error)
    }
  })
}
