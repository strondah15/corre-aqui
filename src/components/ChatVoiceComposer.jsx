'use client'

import { useEffect, useId, useRef, useState } from 'react'
import { onAuthStateChanged } from 'firebase/auth'
import { auth } from '@/lib/firebase'
import ChatAudioPlayer from '@/components/ChatAudioPlayer'
import { chatVoiceGesture, formatChatVoiceTime } from '@/lib/chatVoice'
import { createChatVoiceRecorder, EMPTY_VOICE_DRAFT } from '@/lib/chatVoiceRecorder'

const holdDelay = 180
const iconButton = 'grid size-11 shrink-0 place-items-center rounded-full text-lg font-bold transition active:scale-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 disabled:opacity-50'

export const voiceErrorMessage = {
  microphone_permission: 'Permita o uso do microfone nas configurações do navegador e tente novamente.',
  microphone_missing: 'Nenhum microfone foi encontrado neste aparelho.',
  microphone_busy: 'O microfone está ocupado. Tente novamente.',
  microphone_unsupported: 'Este navegador não oferece gravação aqui. Você ainda pode anexar um áudio.',
  microphone_unavailable: 'Não foi possível abrir o microfone. Tente novamente.',
  microphone_interrupted: 'A gravação foi interrompida. Grave novamente.',
  recording_format: 'O formato de gravação deste navegador não é compatível.',
  recording_empty: 'O áudio ficou muito curto. Grave novamente.',
  recording_size: 'O áudio passou do limite de 900 KB. Grave um trecho mais curto.',
  recording_limit: 'Limite de gravação atingido. Você já pode ouvir o áudio.',
}

export function useChatVoiceRecorder({ uid, chatId, allowed, beginChatCapture }) {
  const recorder = useRef(null)
  const [capture, setCapture] = useState(EMPTY_VOICE_DRAFT)

  useEffect(() => {
    setCapture(EMPTY_VOICE_DRAFT)
    if (!allowed || !chatId || !uid) return
    const account = auth.currentUser
    if (account?.uid !== uid) return
    const MediaRecorder = window.MediaRecorder
    const instance = createChatVoiceRecorder({
      openMicrophone: navigator.mediaDevices?.getUserMedia ? () => navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, channelCount: { ideal: 1 } },
      }) : null,
      createRecorder: MediaRecorder ? (stream, options) => new MediaRecorder(stream, options) : null,
      supportsFormat: (mime) => MediaRecorder?.isTypeSupported?.(mime) === true,
      beginCapture: () => beginChatCapture(uid),
      isCurrent: () => auth.currentUser === account && document.visibilityState === 'visible',
      onChange: setCapture,
    })
    recorder.current = instance
    const offAuth = onAuthStateChanged(auth, (next) => {
      if (next === account) return
      instance.dispose()
      if (recorder.current === instance) recorder.current = null
      setCapture(EMPTY_VOICE_DRAFT)
    })
    const onVisibility = () => { if (document.hidden) instance.interrupt() }
    const onPageHide = () => instance.interrupt()
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('pagehide', onPageHide)
    return () => {
      offAuth()
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pagehide', onPageHide)
      instance.dispose()
      if (recorder.current === instance) recorder.current = null
    }
  }, [allowed, beginChatCapture, chatId, uid])

  return { recorder, capture }
}

export function ChatVoiceMic({ recorder, capture, disabled }) {
  const pointer = useRef(null)
  const ignoreClickUntil = useRef(0)
  const instructionsId = useId()

  useEffect(() => () => clearTimeout(pointer.current?.timer), [])

  function startGesture(event) {
    if (disabled || capture.phase !== 'idle' || pointer.current || !event.isPrimary
      || event.pointerType === 'mouse' || event.button !== 0) return
    const gesture = { id: event.pointerId, x: event.clientX, y: event.clientY, held: false, resolved: false }
    pointer.current = gesture
    event.currentTarget.setPointerCapture(event.pointerId)
    gesture.timer = setTimeout(() => {
      gesture.held = true
      void recorder.current?.start(false)
    }, holdDelay)
  }

  function moveGesture(event) {
    const gesture = pointer.current
    if (!gesture || gesture.id !== event.pointerId || gesture.resolved) return
    const dx = event.clientX - gesture.x
    const dy = event.clientY - gesture.y
    const action = chatVoiceGesture(dx, dy)
    if (!action) return
    gesture.resolved = true
    if (!gesture.held) { clearTimeout(gesture.timer); return }
    if (action === 'cancel') recorder.current?.cancel(true)
    else recorder.current?.lock()
  }

  function endGesture(event, interrupted = false) {
    const gesture = pointer.current
    if (!gesture || gesture.id !== event.pointerId) return
    pointer.current = null
    clearTimeout(gesture.timer)
    if (gesture.held || gesture.resolved || interrupted) ignoreClickUntil.current = performance.now() + 650
    if (!gesture.held) return
    if (interrupted) recorder.current?.interrupt()
    else recorder.current?.releaseHold()
  }

  const canFinish = capture.handsFree && ['recording', 'paused'].includes(capture.phase)
  const label = canFinish ? 'Finalizar gravação' : capture.phase === 'idle' ? 'Gravar áudio' : 'Gravação de áudio'

  return (
    <>
      <span id={instructionsId} className="sr-only">Toque para gravar sem segurar. Ao manter pressionado, deslize à esquerda para cancelar ou para cima para travar.</span>
      <button type="button" aria-label={label} aria-describedby={instructionsId} title={label}
        disabled={disabled} hidden={capture.phase === 'review'}
        onPointerDown={startGesture} onPointerMove={moveGesture}
        onPointerUp={endGesture}
        onPointerCancel={(event) => endGesture(event, true)} onLostPointerCapture={(event) => endGesture(event, true)}
        onContextMenu={(event) => event.preventDefault()}
        onClick={(event) => {
          if (event.detail && performance.now() < ignoreClickUntil.current) return
          if (canFinish) recorder.current?.finish()
          else if (capture.phase === 'idle') void recorder.current?.start(true)
        }}
        className={`${iconButton} touch-none select-none ${capture.phase === 'idle' ? 'bg-blue-50 text-blue-800 hover:bg-blue-100' : 'bg-rose-700 text-white hover:bg-rose-800'} ${capture.phase === 'review' ? '!hidden' : ''}`}>
        <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
          {canFinish ? <rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" /> : <>
            <rect x="9" y="3" width="6" height="12" rx="3" />
            <path d="M5 11a7 7 0 0 0 14 0m-7 7v3m-3 0h6" strokeLinecap="round" />
          </>}
        </svg>
      </button>
    </>
  )
}

export function ChatRecordingStatus({ recorder, capture }) {
  const paused = capture.phase === 'paused'
  const busy = capture.phase === 'requesting' || capture.phase === 'finishing'
  const status = capture.phase === 'requesting' ? 'Abrindo microfone…' : capture.phase === 'finishing' ? 'Preparando áudio…'
    : paused ? 'Em pausa' : capture.handsFree ? 'Gravando' : 'Solte para ouvir'
  return (
    <div className="flex h-11 min-w-0 flex-1 items-center gap-1 rounded-full bg-rose-50 pl-3 text-rose-800" data-chat-recording="true">
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${paused ? 'bg-amber-600' : 'bg-rose-600 motion-safe:animate-pulse'}`} />
        <div className="min-w-0 flex-1 leading-tight">
          <div className="flex flex-wrap items-center gap-x-1.5 text-xs font-bold">
            <span role="status">{status}</span>
            {!busy ? <time className="tabular-nums" aria-label="Tempo gravado">{formatChatVoiceTime(capture.seconds)}</time> : null}
          </div>
          {!capture.handsFree && capture.phase !== 'finishing' ? <p className="truncate text-[11px] text-rose-800">← Cancele · ↑ Trave</p> : null}
        </div>
      </div>
      {capture.handsFree && capture.phase !== 'finishing' ? (
        <button type="button" className={`${iconButton} text-rose-800 hover:bg-rose-100`} aria-label="Cancelar gravação" title="Cancelar gravação"
          onClick={() => recorder.current?.cancel(true)}>×</button>
      ) : null}
      {capture.handsFree && !busy ? (
        <button type="button" className={`${iconButton} text-rose-800 hover:bg-rose-100`}
          aria-label={paused ? 'Continuar gravação' : 'Pausar gravação'} title={paused ? 'Continuar gravação' : 'Pausar gravação'}
          onClick={() => recorder.current?.pauseOrResume()}>{paused ? '▷' : 'Ⅱ'}</button>
      ) : null}
    </div>
  )
}

export function ChatVoiceReview({ draft, sending, onDiscard, onSend }) {
  return (
    <div className="flex min-w-0 flex-1 items-center gap-1" aria-label="Rascunho de áudio" data-chat-voice-draft="true">
      <span role="status" className="sr-only">Áudio pronto para ouvir, enviar ou excluir.</span>
      <button type="button" disabled={sending} className={`${iconButton} text-slate-600 hover:bg-rose-50 hover:text-rose-700`}
        onClick={onDiscard} aria-label="Excluir gravação" title="Excluir gravação">
        <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
          <path d="M4 7h16M9 7V4h6v3m3 0-1 13H7L6 7m4 4v5m4-5v5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      <div className="min-w-0 flex-1 rounded-2xl bg-blue-50 px-1.5 py-0.5 sm:px-2">
        <ChatAudioPlayer blob={draft.blob} seconds={draft.duration} />
      </div>
      <button type="button" className={`${iconButton} bg-blue-700 text-white hover:bg-blue-800`} disabled={sending}
        onClick={onSend} aria-label={sending ? 'Enviando áudio' : 'Enviar áudio'} aria-busy={sending}>
        {sending ? <span className="size-4 rounded-full border-2 border-white/40 border-t-white motion-safe:animate-spin" aria-hidden="true" /> : (
          <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
            <path d="m21 3-6 18-4-8-8-4 18-6ZM11 13l10-10" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        )}
      </button>
    </div>
  )
}
