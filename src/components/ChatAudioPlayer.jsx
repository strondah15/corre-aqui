'use client'

import { useEffect, useRef, useState } from 'react'
import {
  analyzeChatVoice, CHAT_VOICE_SPEEDS, claimChatVoicePlayback, formatChatVoiceTime, releaseChatVoicePlayback,
} from '@/lib/chatVoice'

let visibleAudio
const pendingAnalysis = new WeakMap()

function analyzeWhenVisible(element, analyze) {
  if (typeof IntersectionObserver === 'undefined') return
  visibleAudio ??= new IntersectionObserver((entries, observer) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue
      const run = pendingAnalysis.get(entry.target)
      observer.unobserve(entry.target)
      pendingAnalysis.delete(entry.target)
      run?.()
    }
  })
  pendingAnalysis.set(element, analyze)
  visibleAudio.observe(element)
  return () => {
    visibleAudio.unobserve(element)
    pendingAnalysis.delete(element)
  }
}

const speedLabels = ['1×', '1,5×', '2×']

export default function ChatAudioPlayer({ source, blob, seconds = 0, sentAt = '', sent = false }) {
  const container = useRef(null)
  const audio = useRef(null)
  const objectUrl = useRef('')
  const pendingSeek = useRef(null)
  const requestNumber = useRef(0)
  const startedAnalysis = useRef(false)
  const analyzeNow = useRef(null)
  const [analysis, setAnalysis] = useState(null)
  const [duration, setDuration] = useState(0)
  const [position, setPosition] = useState(0)
  const [speedIndex, setSpeedIndex] = useState(0)
  const [phase, setPhase] = useState('idle')
  const [error, setError] = useState('')

  useEffect(() => {
    const media = audio.current
    const playbackRequests = requestNumber
    const controller = new AbortController()
    startedAnalysis.current = false
    const analyze = () => {
      if (startedAnalysis.current) return
      startedAnalysis.current = true
      void analyzeChatVoice({ source, blob, signal: controller.signal }).then((result) => {
        if (!controller.signal.aborted && result) setAnalysis(result)
      })
    }
    analyzeNow.current = analyze
    const unobserve = analyzeWhenVisible(container.current, analyze)
    return () => {
      controller.abort()
      unobserve?.()
      playbackRequests.current++
      media.pause()
      releaseChatVoicePlayback(media)
      if (media.hasAttribute('src')) { media.removeAttribute('src'); media.load() }
      if (objectUrl.current) URL.revokeObjectURL(objectUrl.current)
      objectUrl.current = ''
    }
  }, [blob, source])

  const total = duration || analysis?.duration || Math.max(0, Number(seconds) || 0)
  const progress = total > 0 ? Math.min(1, position / total) : 0

  function attach(media) {
    if (media.hasAttribute('src')) return
    if (blob) objectUrl.current ||= URL.createObjectURL(blob)
    media.src = objectUrl.current || source.url
  }

  async function togglePlayback() {
    const media = audio.current
    if (!media.paused || phase === 'loading') {
      requestNumber.current++
      media.pause()
      releaseChatVoicePlayback(media)
      setPhase('idle')
      return
    }
    if (!claimChatVoicePlayback(media)) {
      setError('Finalize a gravação para ouvir o áudio.')
      return
    }
    const attempt = ++requestNumber.current
    setError('')
    setPhase('loading')
    try {
      attach(media)
      if (media.error) media.load()
      media.playbackRate = CHAT_VOICE_SPEEDS[speedIndex]
      const result = media.play()
      analyzeNow.current?.()
      await result
    } catch (reason) {
      if (attempt !== requestNumber.current) return
      setPhase('idle')
      releaseChatVoicePlayback(media)
      if (reason?.name !== 'AbortError') setError('Não foi possível reproduzir. Toque para tentar novamente.')
    }
  }

  function updateMetadata(media) {
    if (Number.isFinite(media.duration) && media.duration > 0) setDuration(media.duration)
    if (pendingSeek.current !== null && media.readyState >= 1) {
      const requested = pendingSeek.current
      try { media.currentTime = requested; pendingSeek.current = null } catch {}
    }
  }

  function seek(positionValue) {
    if (!total) return
    const target = Math.min(total, Math.max(0, Number(positionValue)))
    const media = audio.current
    attach(media)
    if (media.readyState >= 1) {
      try { media.currentTime = target } catch { pendingSeek.current = target }
    } else {
      pendingSeek.current = target
      media.load()
    }
    setPosition(target)
  }

  const playing = phase === 'playing'
  const waiting = phase === 'loading'
  const playLabel = playing ? 'Pausar áudio' : waiting ? 'Parar carregamento' : error ? 'Tentar reproduzir áudio novamente' : 'Reproduzir áudio'

  return (
    <div ref={container} className="min-w-0 text-left" data-chat-audio-player="true">
      <audio
        ref={audio}
        preload="none"
        aria-hidden="true"
        onLoadedMetadata={(event) => updateMetadata(event.currentTarget)}
        onDurationChange={(event) => updateMetadata(event.currentTarget)}
        onPlaying={(event) => { if (!event.currentTarget.paused) setPhase('playing') }}
        onWaiting={(event) => { if (!event.currentTarget.paused) setPhase('loading') }}
        onPause={(event) => {
          if (event.currentTarget.paused) {
            setPhase('idle')
            releaseChatVoicePlayback(event.currentTarget)
          }
        }}
        onTimeUpdate={(event) => setPosition(event.currentTarget.currentTime)}
        onEnded={(event) => {
          setPhase('idle')
          event.currentTarget.currentTime = 0
          setPosition(0)
          releaseChatVoicePlayback(event.currentTarget)
        }}
        onError={(event) => {
          if (!event.currentTarget.error) return
          setPhase('idle')
          releaseChatVoicePlayback(event.currentTarget)
          setError('Não foi possível reproduzir. Toque para tentar novamente.')
        }}
      />
      <div className="flex min-w-0 items-center gap-2">
        <button type="button" onClick={togglePlayback} aria-label={playLabel} title={playLabel} aria-busy={waiting}
          className="grid size-11 shrink-0 place-items-center rounded-full bg-blue-700 text-white transition hover:bg-blue-800 active:scale-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700">
          {waiting ? <span aria-hidden="true" className="size-4 rounded-full border-2 border-white/35 border-t-white motion-safe:animate-spin" /> : (
            <svg viewBox="0 0 20 20" className="size-[18px]" fill="currentColor" aria-hidden="true">
              {playing ? <path d="M5 4h3.5v12H5zm6.5 0H15v12h-3.5z" /> : <path d="M6 3.5v13l10-6.5z" />}
            </svg>
          )}
        </button>
        <div className="min-w-0 flex-1">
          <div className="relative h-7 rounded focus-within:outline-2 focus-within:outline-blue-700">
            {analysis ? (
              <div className="pointer-events-none flex h-full items-center justify-between gap-px" aria-hidden="true" data-voice-waveform="true">
                {analysis.peaks.map((height, index, values) => (
                  <span key={index} className={`min-w-px flex-1 rounded-full ${index / values.length < progress ? 'bg-blue-700' : 'bg-slate-400'}`}
                    style={{ height: `${height * 86}%` }} />
                ))}
              </div>
            ) : (
              <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 overflow-hidden rounded-full bg-slate-300">
                <div className="h-full bg-blue-700" style={{ width: `${progress * 100}%` }} />
              </div>
            )}
            <input type="range" min={0} max={total || 1} step="any" value={Math.min(position, total || 1)}
              disabled={!total} aria-label="Posição do áudio" aria-valuetext={`${formatChatVoiceTime(position)} de ${formatChatVoiceTime(total)}`}
              className="absolute inset-0 m-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-default"
              onChange={(event) => seek(event.target.valueAsNumber)}
              onKeyDown={(event) => {
                if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
                  event.preventDefault()
                  seek(position + (event.key === 'ArrowRight' ? 5 : -5))
                }
              }} />
          </div>
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-1 text-[11px] font-semibold tabular-nums leading-[1.25] text-slate-600">
            <span>{position > 0 ? `${formatChatVoiceTime(position)} / ` : ''}{total ? formatChatVoiceTime(total) : '–:––'}</span>
            {sentAt ? <span className="flex items-center gap-0.5">{sentAt}{sent ? <span aria-hidden="true" className="text-blue-700">✓</span> : null}</span> : null}
          </div>
        </div>
        <button type="button" title="Alterar velocidade" aria-label={`Velocidade ${speedLabels[speedIndex]}. Alterar velocidade`}
          onClick={() => {
            const next = (speedIndex + 1) % CHAT_VOICE_SPEEDS.length
            audio.current.playbackRate = CHAT_VOICE_SPEEDS[next]
            setSpeedIndex(next)
          }} className="grid h-11 min-w-10 shrink-0 place-items-center rounded-full text-xs font-black tabular-nums text-blue-800 transition hover:bg-blue-100 focus-visible:outline-2 focus-visible:outline-blue-700">
          {speedLabels[speedIndex]}
        </button>
      </div>
      {error ? <div role="status" className="mt-1 text-[11px] font-semibold text-rose-700">{error}</div> : null}
    </div>
  )
}
