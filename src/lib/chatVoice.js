export const CHAT_ATTACHMENT_MAX_BYTES = 900 * 1024
export const CHAT_RECORDING_MAX_SECONDS = 180
export const CHAT_VOICE_SPEEDS = [1, 1.5, 2]

const audioDataPrefix = /^data:(audio\/(?:webm|mp4))(?:;[^,]*)?;base64,/i

export function chatVoiceMime(value) {
  const mime = String(value || '').split(';')[0].trim().toLowerCase()
  if (mime === 'audio/webm') return mime
  return ['audio/mp4', 'audio/x-m4a', 'audio/m4a'].includes(mime) ? 'audio/mp4' : ''
}

export function chatVoiceSource(url) {
  if (typeof url !== 'string') return null
  const header = audioDataPrefix.exec(url)
  if (!header) return null
  const offset = header[0].length
  const bytes = url.length - offset
  if (!bytes || !/^[A-Za-z0-9+/]+={0,2}$/.test(url.slice(offset))) return null
  return { url, mime: chatVoiceMime(header[1]), offset, analysisAllowed: bytes <= CHAT_ATTACHMENT_MAX_BYTES * 4 / 3 }
}

export async function prepareChatVoiceFile(file, mime = chatVoiceMime(file?.type)) {
  if (!mime || !file?.size || file.size > CHAT_ATTACHMENT_MAX_BYTES) return null
  const head = new Uint8Array(await file.slice(0, 128).arrayBuffer())
  const webm = head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3
    && head.some((byte, index) => byte === 0x42 && head[index + 1] === 0x82 && head[index + 2] === 0x84
      && head[index + 3] === 119 && head[index + 4] === 101 && head[index + 5] === 98 && head[index + 6] === 109)
  const mp4 = head.length >= 16 && String.fromCharCode(...head.subarray(4, 8)) === 'ftyp'
    && new DataView(head.buffer).getUint32(0) >= 16 && new DataView(head.buffer).getUint32(0) <= file.size
  if (!(mime === 'audio/webm' ? webm : mime === 'audio/mp4' && mp4)) return null
  return file.slice(0, file.size, mime)
}

export function formatChatVoiceTime(value) {
  const seconds = Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

export function chatVoiceGesture(dx, dy) {
  if (dx <= -64 && -dx >= Math.abs(dy)) return 'cancel'
  if (dy <= -56 && -dy > Math.abs(dx)) return 'lock'
  return ''
}

export function getChatVoicePeaks(buffer, count = 28) {
  const samples = Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i))
  const peaks = Array.from({ length: count }, (_, index) => {
    const start = Math.floor(index * buffer.length / count)
    const end = Math.floor((index + 1) * buffer.length / count)
    const stride = Math.max(1, Math.floor((end - start) / 240))
    let sum = 0
    let measurements = 0
    for (const channel of samples) {
      for (let at = start; at < end; at += stride) {
        sum += channel[at] ** 2
        measurements++
      }
    }
    return measurements ? Math.sqrt(sum / measurements) : 0
  })
  const highest = Math.max(0.01, ...peaks)
  return peaks.map((peak) => Math.max(0.1, Math.min(1, Math.sqrt(peak / highest))))
}

let decodeQueue = Promise.resolve()

export function analyzeChatVoice({ source, blob, signal }) {
  const job = decodeQueue.then(async () => {
    if (signal.aborted || (blob ? blob.size > CHAT_ATTACHMENT_MAX_BYTES : !source?.analysisAllowed)) return null
    const OfflineContext = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext
    if (!OfflineContext) return null
    let bytes
    if (blob) {
      bytes = await blob.arrayBuffer()
    } else {
      const encoded = source.url.slice(source.offset)
      if (typeof Uint8Array.fromBase64 === 'function') {
        bytes = Uint8Array.fromBase64(encoded).buffer
      } else {
        const decoded = atob(encoded)
        const result = new Uint8Array(decoded.length)
        for (let index = 0; index < decoded.length; index++) result[index] = decoded.charCodeAt(index)
        bytes = result.buffer
      }
    }
    if (signal.aborted) return null
    const buffer = await new OfflineContext(1, 1, 8_000).decodeAudioData(bytes)
    if (signal.aborted || !Number.isFinite(buffer.duration) || buffer.duration <= 0) return null
    return { duration: buffer.duration, peaks: getChatVoicePeaks(buffer) }
  }).catch(() => null)
  decodeQueue = job.then(() => {})
  return job
}

// Bubble players and the draft share one playback slot for this document.
let playingVoice = null
let captureHold = null

export function claimChatVoicePlayback(media) {
  if (captureHold) return false
  if (playingVoice !== media) playingVoice?.pause()
  playingVoice = media
  return true
}

export function releaseChatVoicePlayback(media) {
  if (playingVoice === media) playingVoice = null
}

export function holdChatVoicePlayback() {
  if (captureHold) return null
  const ticket = {}
  captureHold = ticket
  const previous = playingVoice
  playingVoice = null
  previous?.pause()
  return () => { if (captureHold === ticket) captureHold = null }
}

export async function confirmChatVoiceWrite({ write, read, payload, isCurrent }) {
  if (!isCurrent()) return false
  try {
    await write(payload)
    return true
  } catch (error) {
    // A retry may find an earlier write that succeeded before its acknowledgement was lost.
    if (!isCurrent()) return false
    const stored = await read().catch(() => null)
    if (!isCurrent()) return false
    if (stored?.tipo === 'audio' && stored.userId === payload.userId && stored.texto === payload.texto
      && stored.duracao === payload.duracao && stored.anexo?.url === payload.anexo.url) return true
    throw error
  }
}
