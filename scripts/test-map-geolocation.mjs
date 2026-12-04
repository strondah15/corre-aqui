import assert from 'node:assert/strict'
import test from 'node:test'
import { findMapPosition, mapPositionErrorMessage } from '../src/lib/mapGeolocation.js'

function geolocation() {
  let found
  let failed
  const cleared = []
  return {
    cleared,
    watchPosition(success, failure, options) {
      assert.equal(options.enableHighAccuracy, true)
      assert.equal(options.maximumAge, 0)
      found = success
      failed = failure
      return 19
    },
    clearWatch(id) { cleared.push(id) },
    report(accuracy, latitude = -22.9) { found({ coords: { latitude, longitude: -43.1, accuracy } }) },
    fail(code) { failed({ code }) },
  }
}

test('aguarda um ponto melhor, encerra o GPS quando encontra precisão suficiente e ignora resposta tardia', async () => {
  const gps = geolocation()
  const pending = findMapPosition(gps)
  gps.report(240)
  assert.deepEqual(gps.cleared, [])
  gps.report(18, -22.91)
  gps.report(3, -22.99)
  assert.deepEqual(await pending, { lat: -22.91, lng: -43.1, accuracy: 18 })
  assert.deepEqual(gps.cleared, [19])
})

test('devolve a melhor estimativa válida quando o prazo acaba', async () => {
  const gps = geolocation()
  const pending = findMapPosition(gps, { timeoutMs: 15 })
  gps.report(240)
  gps.report(8, 900)
  gps.report(61, -22.92)
  gps.report(120, -22.93)
  assert.deepEqual(await pending, { lat: -22.92, lng: -43.1, accuracy: 61 })
  assert.deepEqual(gps.cleared, [19])
})

test('diferencia falta de permissão, prazo esgotado e navegador sem GPS', async () => {
  const gps = geolocation()
  const pending = findMapPosition(gps)
  gps.fail(1)
  await assert.rejects(pending, (error) => /Permissão de localização negada/.test(mapPositionErrorMessage(error)))
  assert.deepEqual(gps.cleared, [19])
  await assert.rejects(findMapPosition(geolocation(), { timeoutMs: 5 }), { code: 'timeout' })
  await assert.rejects(findMapPosition(null), { code: 'unsupported' })
})

test('cancelamento encerra o observador e não reutiliza a posição anterior', async () => {
  const gps = geolocation()
  const controller = new AbortController()
  const pending = findMapPosition(gps, { signal: controller.signal })
  gps.report(150)
  controller.abort()
  gps.report(12)
  await assert.rejects(pending, { code: 'aborted' })
  assert.deepEqual(gps.cleared, [19])
})
