import { CHAT_ATTACHMENT_MAX_BYTES, CHAT_RECORDING_MAX_SECONDS, chatVoiceMime, holdChatVoicePlayback } from './chatVoice.js'

export const EMPTY_VOICE_DRAFT = Object.freeze({ phase: 'idle', handsFree: false, seconds: 0, draft: null, error: '' })

const formats = ['audio/webm;codecs=opus', 'audio/mp4;codecs=mp4a.40.2', 'audio/webm', 'audio/mp4']
const recordingBudget = CHAT_ATTACHMENT_MAX_BYTES - 48 * 1024

function releaseTracks(stream) {
  for (const track of stream?.getTracks() || []) track.stop()
}

function microphoneError(error) {
  if (error?.name === 'NotAllowedError' || error?.name === 'SecurityError') return 'microphone_permission'
  if (error?.name === 'NotFoundError') return 'microphone_missing'
  if (error?.name === 'NotReadableError' || error?.name === 'AbortError') return 'microphone_busy'
  return 'microphone_unavailable'
}

export function createChatVoiceRecorder({
  openMicrophone, createRecorder, supportsFormat, beginCapture, isCurrent, onChange,
  now = () => performance.now(),
}) {
  let state = EMPTY_VOICE_DRAFT
  let operation = null
  let twoSecondsToStop
  let interval
  let disposed = false

  function show(patch) {
    state = { ...state, ...patch }
    if (!disposed) onChange(state)
  }

  function cleanup(active, cue) {
    clearInterval(interval)
    clearTimeout(twoSecondsToStop)
    if (active.recorder) {
      active.recorder.ondataavailable = active.recorder.onstop = active.recorder.onerror = null
      if (active.recorder.state !== 'inactive') {
        try { active.recorder.stop() } catch {}
      }
    }
    for (const track of active.stream?.getTracks() || []) track.removeEventListener('ended', active.onTrackEnded)
    releaseTracks(active.stream)
    active.chunks.length = 0
    active.releasePlayback()
    active.sound?.release(cue)
    operation = null
  }

  function skip(error = '', cue) {
    if (operation) cleanup(operation, cue)
    show({ ...EMPTY_VOICE_DRAFT, error })
  }

  function elapsed(active) {
    return active.elapsed + (active.startedAt === null ? 0 : now() - active.startedAt)
  }

  function freezeClock(active) {
    active.elapsed = elapsed(active)
    active.startedAt = null
    clearInterval(interval)
  }

  function startClock(active) {
    active.startedAt = now()
    interval = setInterval(() => {
      if (!isCurrent()) { skip(); return }
      const seconds = Math.floor(elapsed(active) / 1_000)
      if (seconds >= CHAT_RECORDING_MAX_SECONDS) finish(true)
      else if (seconds !== state.seconds) show({ seconds })
    }, 200)
  }

  async function start(handsFree) {
    if (disposed || state.phase !== 'idle' || !isCurrent()) return false
    if (!openMicrophone || !createRecorder) {
      show({ error: 'microphone_unsupported' })
      return false
    }
    const releasePlayback = holdChatVoicePlayback()
    if (!releasePlayback) return false
    const active = { chunks: [], bytes: 0, elapsed: 0, startedAt: null, releasePlayback }
    operation = active
    show({ ...EMPTY_VOICE_DRAFT, phase: 'requesting', handsFree })
    try {
      active.sound = beginCapture()
      if (!active.sound) { skip(); return false }
      await active.sound.ready
      if (operation !== active) return false
      if (!isCurrent()) { skip(); return false }
      const stream = await openMicrophone()
      if (operation !== active) { releaseTracks(stream); return false }
      active.stream = stream
      if (!isCurrent()) { skip(); return false }

      const mimeType = formats.find(supportsFormat)
      const recorder = createRecorder(stream, { audioBitsPerSecond: 32_000, ...(mimeType ? { mimeType } : {}) })
      active.recorder = recorder
      active.mime = chatVoiceMime(recorder.mimeType || mimeType)
      if (recorder.mimeType && !active.mime) { skip('recording_format'); return false }

      active.onTrackEnded = () => {
        if (operation === active && state.phase !== 'finishing') skip('microphone_interrupted')
      }
      for (const track of stream.getAudioTracks()) track.addEventListener('ended', active.onTrackEnded)
      recorder.ondataavailable = ({ data }) => {
        if (operation !== active || !data?.size) return
        active.bytes += data.size
        if (active.bytes > CHAT_ATTACHMENT_MAX_BYTES) { skip('recording_size'); return }
        active.chunks.push(data)
        if (active.bytes >= recordingBudget && state.phase !== 'finishing') finish(true)
      }
      recorder.onstop = () => {
        if (operation !== active) return
        if (!isCurrent()) { skip(); return }
        if (state.phase !== 'finishing') { skip('microphone_interrupted'); return }
        const mime = chatVoiceMime(recorder.mimeType || active.chunks[0]?.type) || active.mime
        const blob = new Blob(active.chunks, { type: mime })
        if (!mime || !blob.size || active.elapsed < 250) { skip('recording_empty'); return }
        const duration = Math.max(1, Math.floor(active.elapsed / 1_000))
        cleanup(active, 'recordEnd')
        show({ phase: 'review', seconds: duration, draft: { blob, duration }, handsFree: false })
      }
      recorder.onerror = () => { if (operation === active) skip('microphone_interrupted') }
      recorder.start(300)
      show({ phase: 'recording' })
      startClock(active)
      return true
    } catch (error) {
      if (operation === active) skip(microphoneError(error))
      return false
    }
  }

  function finish(limitReached = false) {
    if (state.phase !== 'recording' && state.phase !== 'paused') return
    if (!isCurrent()) { skip(); return }
    freezeClock(operation)
    show({ phase: 'finishing', error: limitReached ? 'recording_limit' : '' })
    twoSecondsToStop = setTimeout(() => skip('microphone_interrupted'), 2_000)
    try { operation.recorder.stop() } catch { skip('microphone_interrupted') }
  }

  function pauseOrResume() {
    if (!isCurrent()) { skip(); return }
    try {
      if (state.phase === 'recording') {
        operation.recorder.pause()
        freezeClock(operation)
        show({ phase: 'paused' })
      } else if (state.phase === 'paused') {
        operation.recorder.resume()
        startClock(operation)
        show({ phase: 'recording' })
      }
    } catch { skip('microphone_interrupted') }
  }

  return {
    getState: () => state,
    start, finish, pauseOrResume,
    lock: () => { if (operation && state.phase !== 'finishing') show({ handsFree: true }) },
    releaseHold: () => {
      if (state.handsFree) return
      if (state.phase === 'requesting') skip()
      else finish()
    },
    cancel: (withSound = false) => {
      if (state.phase !== 'idle') skip('', withSound && state.phase !== 'requesting' ? 'recordCancel' : undefined)
    },
    interrupt: () => { if (operation) skip() },
    dispose: () => { disposed = true; if (operation) cleanup(operation); state = EMPTY_VOICE_DRAFT },
  }
}
