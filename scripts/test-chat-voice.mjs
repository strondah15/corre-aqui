import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  analyzeChatVoice, CHAT_ATTACHMENT_MAX_BYTES, chatVoiceGesture, chatVoiceMime, chatVoiceSource, claimChatVoicePlayback,
  confirmChatVoiceWrite, getChatVoicePeaks, holdChatVoicePlayback, prepareChatVoiceFile, releaseChatVoicePlayback,
} from '../src/lib/chatVoice.js'
import { createChatVoiceRecorder } from '../src/lib/chatVoiceRecorder.js'

const webmHeader = [0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x82, 0x84, 119, 101, 98, 109]
const m4aHeader = [0, 0, 0, 16, 102, 116, 121, 112, 77, 52, 65, 32, 0, 0, 0, 0]

test('aceita WebM com MIME canônico e M4A, recusa tamanho e conteúdo fora do formato', async () => {
  const webm = new Blob([new Uint8Array(webmHeader)], { type: 'audio/webm;codecs=opus' })
  const mp4 = new Blob([new Uint8Array(m4aHeader)], { type: 'audio/x-m4a' })
  assert.equal(chatVoiceMime(mp4.type), 'audio/mp4')
  assert.equal((await prepareChatVoiceFile(webm)).type, 'audio/webm')
  assert.equal((await prepareChatVoiceFile(mp4)).type, 'audio/mp4')
  assert.equal(await prepareChatVoiceFile(webm, 'audio/mp4'), null)
  assert.equal(await prepareChatVoiceFile(new Blob(['not audio'], { type: 'audio/webm' })), null)
  assert.equal(await prepareChatVoiceFile(new Blob([new Uint8Array(CHAT_ATTACHMENT_MAX_BYTES + 1)], { type: 'audio/webm' })), null)
})

test('toca somente dados de áudio locais e mantém áudio legado com parâmetro codecs', () => {
  const url = 'data:audio/webm;codecs=opus;base64,AAAA'
  assert.equal(chatVoiceSource(url).url, url)
  assert.equal(chatVoiceSource('data:audio/mp4;base64,AAAA').mime, 'audio/mp4')
  assert.ok(chatVoiceSource(`data:audio/webm;base64,${'A'.repeat(CHAT_ATTACHMENT_MAX_BYTES * 4 / 3 + 4)}`))
  assert.equal(chatVoiceSource(`data:audio/webm;base64,${'A'.repeat(CHAT_ATTACHMENT_MAX_BYTES * 4 / 3 + 4)}`).analysisAllowed, false)
  for (const invalid of ['blob:https://example.com/audio', 'https://example.com/voice.webm', 'data:text/html;base64,AAAA', 'data:audio/webm;base64,A A A', 'data:audio/webm;base64,']) {
    assert.equal(chatVoiceSource(invalid), null)
  }
})

test('ondas refletem as amostras reais e o silêncio', () => {
  const samples = new Float32Array([0, 0, 0.1, 0.1, 1, -1, 0.05, 0.05])
  const peaks = getChatVoicePeaks({ length: samples.length, numberOfChannels: 1, getChannelData: () => samples }, 4)
  assert.equal(peaks[0], 0.1)
  assert.equal(peaks[2], 1)
  assert.ok(peaks[2] > peaks[1] && peaks[1] > peaks[3])
})

test('análise de ondas entrega os bytes corretos e descarta trabalho abortado', async (testContext) => {
  const received = []
  class FakeOfflineAudioContext {
    async decodeAudioData(data) {
      received.push([...new Uint8Array(data)])
      return { duration: 2, length: 1, numberOfChannels: 1, getChannelData: () => [0.4] }
    }
  }
  const originalContext = globalThis.OfflineAudioContext
  globalThis.OfflineAudioContext = FakeOfflineAudioContext
  testContext.after(() => { globalThis.OfflineAudioContext = originalContext })
  const source = chatVoiceSource('data:audio/webm;base64,AQID')
  const controller = new AbortController()
  assert.equal((await analyzeChatVoice({ source, signal: controller.signal })).duration, 2)
  controller.abort()
  assert.equal(await analyzeChatVoice({ source, signal: controller.signal }), null)
  assert.deepEqual(received, [[1, 2, 3]])
})

test('gestos exigem distância e direção, e reprodução para ao trocar áudio ou preparar o microfone', () => {
  assert.equal(chatVoiceGesture(-69, -12), 'cancel')
  assert.equal(chatVoiceGesture(-40, -76), 'lock')
  assert.equal(chatVoiceGesture(-12, -20), '')
  assert.equal(chatVoiceGesture(90, 80), '')
  const stopped = []
  const first = { pause: () => stopped.push('first') }
  const second = { pause: () => stopped.push('second') }
  assert.equal(claimChatVoicePlayback(first), true)
  assert.equal(claimChatVoicePlayback(second), true)
  releaseChatVoicePlayback(first)
  const clear = holdChatVoicePlayback()
  assert.deepEqual(stopped, ['first', 'second'])
  assert.equal(claimChatVoicePlayback(first), false)
  assert.equal(holdChatVoicePlayback(), null)
  clear()
  assert.equal(claimChatVoicePlayback(first), true)
  releaseChatVoicePlayback(first)
})

test('reconhece a mesma mensagem após confirmação perdida e rejeita registro diferente ou sessão inválida', async () => {
  const payload = { tipo: 'audio', userId: 'sender', texto: '', duracao: 3, anexo: { url: 'data:audio/webm;base64,AAAA' } }
  const write = async () => { throw new Error('write_failed') }
  assert.equal(await confirmChatVoiceWrite({ payload, write, read: async () => payload, isCurrent: () => true }), true)
  await assert.rejects(confirmChatVoiceWrite({ payload, write, read: async () => ({ ...payload, userId: 'other' }), isCurrent: () => true }), /write_failed/)
  assert.equal(await confirmChatVoiceWrite({ payload, write, read: async () => assert.fail(), isCurrent: () => false }), false)
})

function recorderFixture(options = {}) {
  let clock = 0
  let trackStops = 0
  let current = true
  const track = Object.assign(new EventTarget(), { stop: () => { trackStops++ } })
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] }
  const cues = []
  let openCalls = 0
  let blob = new Blob([new Uint8Array(webmHeader)], { type: 'audio/webm' })
  const recorder = {
    state: 'inactive', mimeType: 'audio/webm;codecs=opus',
    start() { this.state = 'recording' },
    pause() { this.state = 'paused' },
    resume() { this.state = 'recording' },
    stop() {
      this.state = 'inactive'
      queueMicrotask(() => { this.ondataavailable?.({ data: blob }); this.onstop?.() })
    },
  }
  let recorderOptions
  const voice = createChatVoiceRecorder({
    openMicrophone: async () => { openCalls++; return options.getStream ? options.getStream(stream) : stream },
    createRecorder: (_stream, value) => { recorderOptions = value; return recorder },
    supportsFormat: (mime) => mime === recorder.mimeType,
    beginCapture: () => ({ ready: options.ready || Promise.resolve(), release: (cue) => cues.push({ cue, trackStops }) }),
    onChange: () => {}, isCurrent: () => current, now: () => clock,
  })
  return {
    voice, stream, track, cues, recorder,
    get trackStops() { return trackStops }, get openCalls() { return openCalls }, get options() { return recorderOptions },
    advance: (ms) => { clock += ms }, loseSession: () => { current = false }, setChunk: (value) => { blob = value },
  }
}

test('pressionar, soltar, ouvir e descartar não disparam envio; bloqueia segunda captura', async () => {
  const f = recorderFixture()
  const second = recorderFixture()
  assert.equal(await f.voice.start(false), true)
  assert.equal(await f.voice.start(true), false)
  assert.equal(await second.voice.start(true), false)
  f.advance(1_600)
  f.voice.releaseHold()
  assert.equal(f.voice.getState().phase, 'finishing')
  await Promise.resolve()
  assert.equal(f.voice.getState().phase, 'review')
  assert.equal(f.voice.getState().draft.duration, 1)
  assert.equal(f.voice.getState().draft.blob.type, 'audio/webm')
  assert.equal(f.options.audioBitsPerSecond, 32_000)
  assert.deepEqual(f.cues, [{ cue: 'recordEnd', trackStops: 1 }])
  f.voice.cancel()
  assert.equal(f.voice.getState().draft, null)
  f.voice.dispose()
  second.voice.dispose()
})

test('travar mantém gravação após soltar e pausa não entra na duração', async () => {
  const f = recorderFixture()
  assert.equal(await f.voice.start(false), true)
  f.voice.lock()
  f.voice.releaseHold()
  assert.equal(f.voice.getState().phase, 'recording')
  f.advance(2_000)
  f.voice.pauseOrResume()
  assert.equal(f.voice.getState().phase, 'paused')
  f.advance(5_000)
  f.voice.pauseOrResume()
  f.advance(1_100)
  f.voice.finish()
  await Promise.resolve()
  assert.equal(f.voice.getState().draft.duration, 3)
  f.voice.dispose()
})

test('microfone só abre depois do som; cancelar permissão pendente ou trocar de conta encerra a faixa tardia', async () => {
  const startCue = Promise.withResolvers()
  const permission = Promise.withResolvers()
  const f = recorderFixture({ ready: startCue.promise, getStream: async (stream) => { await permission.promise; return stream } })
  const starting = f.voice.start(false)
  assert.equal(f.openCalls, 0)
  startCue.resolve()
  await Promise.resolve()
  assert.equal(f.openCalls, 1)
  f.voice.releaseHold()
  f.loseSession()
  f.voice.dispose()
  permission.resolve()
  assert.equal(await starting, false)
  assert.equal(f.trackStops, 1)
  assert.equal(f.voice.getState().phase, 'idle')
})

test('negação do microfone é explícita e cancelar durante gravação libera faixa antes do efeito', async () => {
  const denied = recorderFixture({ getStream: () => { throw new DOMException('denied', 'NotAllowedError') } })
  assert.equal(await denied.voice.start(true), false)
  assert.equal(denied.voice.getState().error, 'microphone_permission')
  denied.voice.dispose()
  const f = recorderFixture()
  assert.equal(await f.voice.start(true), true)
  f.voice.cancel(true)
  assert.equal(f.voice.getState().phase, 'idle')
  assert.deepEqual(f.cues, [{ cue: 'recordCancel', trackStops: 1 }])
  f.voice.dispose()
})

test('perda do microfone, áudio muito curto e excesso de tamanho limpam o rascunho e as faixas', async () => {
  const interrupted = recorderFixture()
  await interrupted.voice.start(true)
  interrupted.track.dispatchEvent(new Event('ended'))
  assert.equal(interrupted.voice.getState().error, 'microphone_interrupted')
  assert.equal(interrupted.trackStops, 1)
  interrupted.voice.dispose()
  for (const [ms, bytes, reason] of [[180, 0, 'recording_empty'], [1_500, CHAT_ATTACHMENT_MAX_BYTES + 1, 'recording_size']]) {
    const f = recorderFixture()
    await f.voice.start(true)
    if (bytes) f.setChunk(new Blob([new Uint8Array(bytes)]))
    f.advance(ms)
    f.voice.finish()
    await Promise.resolve()
    assert.equal(f.voice.getState().error, reason)
    assert.equal(f.voice.getState().draft, null)
    assert.equal(f.trackStops, 1)
    f.voice.dispose()
  }
})
