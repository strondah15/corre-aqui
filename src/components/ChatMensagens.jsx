'use client'

import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { endBefore, orderByKey } from 'firebase/database'
import { auth, database } from '@/lib/firebase'
import { enviarPushParaUsuario } from '@/lib/pushSender'
import { getCategoryById } from '@/constants/categories'
import { ATENDIMENTO_STATUS, normalizeAtendimentoStatus, normalizeServiceAttendanceStatus, transitionAtendimento } from '@/lib/atendimento'
import { ATTENDANCE_CANCELLATION_REASONS, validateAttendanceCancellation } from '@/lib/attendanceState'
import { ref, push, onValue, query, limitToLast, update, serverTimestamp, get, set } from '@/lib/firebaseDebug'
import { CONTEXTUAL_TIP_IDS } from '@/lib/tutorial/contextualTipsConfig'
import { showCorreAquiTipOnce } from '@/components/tutorial/TutorialProvider'
import { createEventNotificationId } from '@/lib/eventNotifications'
import { registrarMensagemSistemaConfiavel } from '@/lib/trustedSystemChat'
import { motion, useReducedMotion } from 'framer-motion'
import AvaliacaoAtendimentoModal from '@/components/AvaliacaoAtendimentoModal'
import { getAuthorizedPhoneHref, getPrimaryAttendanceAction } from '@/lib/serviceExperience'
import { saveCanonicalServiceRating, savePrivateRequestServiceRating } from '@/lib/serviceRatings'
import { normalizeAndMergeChatMessages } from '@/lib/chatMessageCompatibility'
import {
  appendOlderChatHistory, CHAT_LIVE_PAGE_SIZE, CHAT_RENDER_LIMIT, chatHistoryPageRequest,
  chatHistoryRecords, emptyChatHistorySource, updateLiveChatHistory,
} from '@/lib/chatHistory'
import { scheduleConversationActivity } from '@/lib/conversationActivity'
import { transitionPrivateAttendance } from '@/lib/privateAttendance'
import { contabilizarAtendimentoFinalizado } from '@/lib/atendimentoRewards'
import AttendanceProgress from '@/components/AttendanceProgress'
import AttendanceNegotiation from '@/components/AttendanceNegotiation'
import { attendancePricePresentation } from '@/lib/attendancePricing'
import ChatAudioPlayer from '@/components/ChatAudioPlayer'
import { ChatRecordingStatus, ChatVoiceMic, ChatVoiceReview, useChatVoiceRecorder, voiceErrorMessage } from '@/components/ChatVoiceComposer'
import { useNotificationActions } from '@/components/NotificationFeedProvider'
import { CHAT_ATTACHMENT_MAX_BYTES, chatVoiceMime, chatVoiceSource, confirmChatVoiceWrite, formatChatVoiceTime, prepareChatVoiceFile } from '@/lib/chatVoice'

const chatOpenTipSessionKeys = new Set()
const messageTime = new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit' })
const emptyChatHistoryView = { messages: [], ready: false, failed: false, canLoadEarlier: false, atLimit: false }

function debugChatWarning(...args) {
  if (process.env.NODE_ENV !== 'production') console.warn(...args)
}

function getMsgMs(v) {
  if (!v) return 0
  if (typeof v === 'number') return v
  if (typeof v === 'string') {
    const parsed = Date.parse(v)
    return Number.isFinite(parsed) ? parsed : 0
  }
  if (typeof v === 'object' && typeof v.seconds === 'number') return v.seconds * 1000
  return 0
}

function formatarHoraMensagem(v) {
  const ms = getMsgMs(v)
  if (!ms) return ''
  return Number.isFinite(ms) ? messageTime.format(ms) : ''
}

function safeName(v, fallback = 'Alguém') {
  return String(v || '').trim() || fallback
}

function formatarUltimaPresenca(value) {
  const ms = getMsgMs(value)
  if (!ms) return 'Offline'
  const diff = Math.max(0, Date.now() - ms)
  const min = Math.floor(diff / 60000)
  if (min < 1) return 'Visto agora'
  if (min < 60) return `Visto ha ${min} min`
  const horas = Math.floor(min / 60)
  if (horas < 24) return `Visto ha ${horas} h`
  if (horas < 48) return 'Visto ontem'
  return `Visto ha ${Math.floor(horas / 24)} d`
}

function formatarDataPedido(value) {
  const ms = getMsgMs(value)
  if (!ms) return 'Data a combinar'
  const hoje = new Date()
  const d = new Date(ms)
  const mesmoDia =
    hoje.getFullYear() === d.getFullYear() &&
    hoje.getMonth() === d.getMonth() &&
    hoje.getDate() === d.getDate()
  const hora = d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
  if (mesmoDia) return `Hoje, ${hora}`
  return d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' }) + `, ${hora}`
}

function legacyStatusAtendimentoMeta(status) {
  const s = String(status || 'aberto').toLowerCase()
  if (s === 'chegou' || s === 'em_local' || s === 'chegando') return { label: 'Chegando', tone: 'text-emerald-700 bg-emerald-500/10 border-emerald-400/25', step: 2 }
  if (s === 'em_atendimento' || s === 'a_caminho' || s === 'em_deslocamento') return { label: 'A caminho', tone: 'text-emerald-700 bg-emerald-500/10 border-emerald-400/25', step: 2 }
  if (s === 'concluido') return { label: 'Concluído', tone: 'text-blue-800 bg-blue-500/10 border-blue-400/25', step: 3 }
  if (s === 'avaliado') return { label: 'Avaliado', tone: 'text-amber-800 bg-yellow-400/10 border-yellow-300/25', step: 3 }
  if (s === 'aceito' || s === 'aguardando_inicio') return { label: 'Aguardando início', tone: 'text-amber-800 bg-yellow-400/10 border-yellow-300/25', step: 0 }
  return { label: 'Aberto', tone: 'text-slate-700 bg-slate-100 border-slate-200', step: 0 }
}

function statusAtendimentoMeta(status) {
  const s = normalizeAtendimentoStatus(status)
  if (s === ATENDIMENTO_STATUS.CHEGOU) return { label: 'Chegou ao local', tone: 'text-emerald-700 bg-emerald-500/10 border-emerald-400/25', step: 2 }
  if (s === ATENDIMENTO_STATUS.EM_ANDAMENTO) return { label: 'Combinando', tone: 'text-blue-800 bg-cyan-500/10 border-cyan-400/25', step: 1 }
  if (s === ATENDIMENTO_STATUS.A_CAMINHO) return { label: 'A caminho', tone: 'text-emerald-700 bg-emerald-500/10 border-emerald-400/25', step: 2 }
  if (s === ATENDIMENTO_STATUS.AGUARDANDO_CONFIRMACAO) return { label: 'Confirmação pendente', tone: 'text-amber-800 bg-yellow-400/10 border-yellow-300/25', step: 3 }
  if (s === ATENDIMENTO_STATUS.FINALIZADO) return { label: 'Finalizado', tone: 'text-blue-800 bg-blue-500/10 border-blue-400/25', step: 3 }
  if (s === 'agendado') return { label: 'Agendado', tone: 'text-amber-800 bg-yellow-400/10 border-yellow-300/25', step: 0 }
  if (s === ATENDIMENTO_STATUS.ACEITO) return { label: 'Aceito', tone: 'text-amber-800 bg-yellow-400/10 border-yellow-300/25', step: 0 }
  if (s === ATENDIMENTO_STATUS.CANCELADO) return { label: 'Cancelado', tone: 'text-rose-800 bg-rose-500/10 border-rose-400/25', step: 0 }
  return legacyStatusAtendimentoMeta(s)
}

const SUGESTOES_CLIENTE = [
  { label: 'Olá', texto: 'Olá! Tudo bem?', icon: '👋' },
  { label: 'Pode vir agora?', texto: 'Pode vir agora?', icon: '🕐' },
  { label: 'Qual o valor?', texto: 'Qual o valor?', icon: '💰' },
  { label: 'Previsão', texto: 'Pode me passar uma previsão?', icon: '📍' },
  { label: 'Estou no local', texto: 'Estou no local.', icon: '📍' },
  { label: 'Obrigado', texto: 'Obrigado!', icon: '✨' },
  { label: 'Confirmar horário', texto: 'Pode confirmar o horário?', icon: '📅' },
  { label: 'Mais informações?', texto: 'Precisa de mais alguma informação?', icon: '💬' },
]

const SUGESTOES_TRABALHADOR = [
  { label: 'Vi seu pedido', texto: 'Olá! Vi seu pedido.', icon: '👋' },
  { label: 'Posso atender', texto: 'Posso atender.', icon: '✅' },
  { label: 'Mais detalhes', texto: 'Pode me passar mais detalhes?', icon: '💬' },
  { label: 'Melhor horário', texto: 'Qual o melhor horário?', icon: '📅' },
  { label: 'Combinar valor', texto: 'Podemos combinar o valor?', icon: '💰' },
]

const LIMITE_TEXTO = 700
const MIME_IMAGENS_CHAT = new Set(['image/jpeg', 'image/png', 'image/webp'])
const ACCEPT_ANEXOS = 'image/jpeg,image/png,image/webp,audio/webm,audio/mp4,audio/x-m4a,.m4a,.webm'

function normalizarMimeAnexoChat(value) {
  const mime = String(value || '').split(';')[0].trim().toLowerCase()
  return MIME_IMAGENS_CHAT.has(mime) ? mime : chatVoiceMime(mime)
}

function formatarDiaMensagem(ms) {
  if (!ms) return ''
  const date = new Date(ms)
  const today = new Date()
  const yesterday = new Date(today)
  yesterday.setDate(today.getDate() - 1)
  if (date.toDateString() === today.toDateString()) return 'Hoje'
  if (date.toDateString() === yesterday.toDateString()) return 'Ontem'
  return date.toLocaleDateString('pt-BR', { day: '2-digit', month: 'short', year: 'numeric' })
}

function isUrlAnexoChatSeguro(url, tipo) {
  const match = String(url || '').match(/^data:([^;,]+)(?:;[^,]*)?;base64,[A-Za-z0-9+/=]+$/)
  const mime = normalizarMimeAnexoChat(match?.[1])
  if (!mime) return false
  return (tipo === 'imagem' && mime.startsWith('image/')) || (tipo === 'audio' && mime.startsWith('audio/'))
}

function compactSystemChip(msg) {
  const texto = String(msg?.texto || 'Atualizacao do pedido').trim()
  const evento = String(msg?.eventType || msg?.evento || '').toLowerCase()
  const lower = texto.toLowerCase()

  const knownLabels = {
    atendimento_intro: 'Canal seguro do atendimento',
    pedido_aceito: 'Pedido aceito',
    atendimento_iniciado: 'Atendimento iniciado',
    atendimento_a_caminho: 'Profissional está a caminho',
    atendimento_chegou: 'Profissional chegou ao local',
    finalizacao_solicitada: 'Finalização solicitada',
    atendimento_finalizado: 'Atendimento finalizado',
    atendimento_cancelado: 'Atendimento cancelado',
    agendamento_solicitado: 'Agendamento solicitado',
    agendamento_aceito: 'Agendamento confirmado',
    agendamento_recusado: 'Agendamento recusado',
  }
  if (knownLabels[evento]) return { icon: evento.startsWith('agendamento') ? '📅' : '✓', label: knownLabels[evento] }

  if (evento.includes('chamar') || lower.includes('chamou atencao')) {
    return { icon: '✓', label: texto.replace(' na conversa.', '') }
  }

  if (lower.includes('localiza')) {
    return { icon: '📍', label: 'Localizacao enviada' }
  }

  if (lower.includes('finalizado')) {
    return { icon: '✓', label: 'Atendimento finalizado' }
  }

  if (lower.includes('iniciou') || lower.includes('iniciado')) {
    return { icon: '✓', label: 'Atendimento iniciado' }
  }

  return { icon: '✓', label: texto.length > 54 ? `${texto.slice(0, 54).trim()}...` : texto }
}

function IconBack(props) {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" {...props}>
      <path d="M15 5 8 12l7 7" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

function IconClose(props) {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" {...props}>
      <path d="m7 7 10 10M17 7 7 17" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
    </svg>
  )
}

function IconPhone(props) {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" {...props}>
      <path d="M8.2 5.2 9.6 8c.4.8.2 1.7-.4 2.3l-1 1c1.1 2.2 2.8 3.9 5 5l1-1c.6-.6 1.5-.8 2.3-.4l2.8 1.4c.8.4 1.2 1.2 1.1 2.1l-.3 1.7c-.1.7-.7 1.2-1.4 1.2C9.7 21.3 2.7 14.3 2.7 5.3c0-.7.5-1.3 1.2-1.4l1.7-.3c.9-.1 1.7.3 2.1 1.1Z" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

function IconMore(props) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" {...props}>
      <circle cx="12" cy="5" r="1.7" />
      <circle cx="12" cy="12" r="1.7" />
      <circle cx="12" cy="19" r="1.7" />
    </svg>
  )
}

function IconBell(props) {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" {...props}>
      <path d="M18 9.5a6 6 0 0 0-12 0c0 4.7-2 5.7-2 5.7h16s-2-1-2-5.7Z" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M9.8 18.5a2.3 2.3 0 0 0 4.4 0" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  )
}

function IconCheck(props) {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" {...props}>
      <path d="m5 12.5 4 4L19.5 6" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

function IconPlus(props) {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" {...props}>
      <path d="M12 5v14M5 12h14" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
    </svg>
  )
}

function IconSend(props) {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" {...props}>
      <path d="m4 12 16-8-4.5 16-3.2-6.3L4 12Z" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" />
      <path d="m12.3 13.7 3.2-3.2" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" />
    </svg>
  )
}

function IconCamera(props) {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" {...props}>
      <path d="M8.7 7.5 10 5.8h4l1.3 1.7H18a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2h2.7Z" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
      <circle cx="12" cy="13" r="3.2" stroke="currentColor" strokeWidth="2" />
    </svg>
  )
}

function IconPaperclip(props) {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" {...props}>
      <path d="m8.5 12.5 5.8-5.8a3.3 3.3 0 0 1 4.7 4.7l-7.1 7.1a5 5 0 0 1-7.1-7.1l7.5-7.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

function IconShield(props) {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" {...props}>
      <path d="M12 3.5 19 6v5.5c0 4.4-2.8 7.4-7 9-4.2-1.6-7-4.6-7-9V6l7-2.5Z" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
      <path d="m8.8 12 2.1 2.1 4.5-5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

function IconChevronDown(props) {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" {...props}>
      <path d="m7 10 5 5 5-5" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

function formatarTamanho(bytes) {
  const n = Number(bytes || 0)
  if (!n) return ''
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`
  return `${(n / (1024 * 1024)).toFixed(n > 10 * 1024 * 1024 ? 0 : 1)} MB`
}

function limparNomeArquivo(nome) {
  return String(nome || 'arquivo')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .slice(0, 80)
}

function mimeDoArquivoChat(file) {
  if (file?.type && file.type !== 'application/octet-stream') return normalizarMimeAnexoChat(file.type)
  const name = String(file?.name || '').toLowerCase()
  return name.endsWith('.m4a') ? 'audio/mp4' : name.endsWith('.webm') ? 'audio/webm' : ''
}

function tipoAnexoPorArquivo(file, fallback = 'arquivo') {
  const mime = mimeDoArquivoChat(file)
  if (mime.startsWith('image/')) return 'imagem'
  if (mime.startsWith('audio/')) return 'audio'
  return fallback
}

function previewAnexo(anexo, duracao = 0) {
  if (!anexo) return ''
  if (anexo.tipo === 'imagem') return '📷 Imagem'
  if (anexo.tipo === 'video') return '🎥 Vídeo'
  if (anexo.tipo === 'audio') return `🎤 Áudio${duracao ? ` de ${formatChatVoiceTime(duracao)}` : ''}`
  return `📎 ${anexo.nome || 'Arquivo'}`
}

function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result)
    reader.onerror = reject
    reader.readAsDataURL(file)
  })
}

const MensagemAnexo = memo(function MensagemAnexo({ anexo, audioLegacy, duracao, hora, minha }) {
  const item = anexo?.url ? anexo : audioLegacy ? { tipo: 'audio', url: audioLegacy } : anexo
  const url = item?.url
  const isAudio = item?.tipo === 'audio'
  const audioSource = useMemo(() => isAudio ? chatVoiceSource(url) || chatVoiceSource(audioLegacy) : null, [audioLegacy, isAudio, url])
  if (!item) return null
  if (audioSource) return <ChatAudioPlayer source={audioSource} seconds={duracao} sentAt={hora} sent={minha} />
  if (!url || isAudio || !isUrlAnexoChatSeguro(url, item.tipo)) {
    return (
      <div className="mt-2 rounded-xl border border-slate-200 bg-slate-100 px-3 py-2 text-[11px] font-bold text-slate-700">
        Anexo antigo indisponível{hora && isAudio ? ` · ${hora}` : ''}
      </div>
    )
  }

  if (item.tipo === 'imagem') {
    return (
      <a href={item.url} target="_blank" rel="noopener noreferrer" className="mt-2 block overflow-hidden rounded-2xl bg-slate-100">
        {/* Chat attachments may be inline data URLs with a fixed preview size. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={item.url} alt={item.nome || 'Imagem enviada'} loading="lazy" decoding="async"
          className="aspect-[4/3] w-full bg-slate-100 object-cover" />
        <div className="px-3 py-2 text-[11px] font-bold text-slate-700">
          {item.nome || 'Imagem'} {item.tamanho ? `· ${formatarTamanho(item.tamanho)}` : ''}
        </div>
      </a>
    )
  }

  return null
})

const ChatMessageTimeline = memo(function ChatMessageTimeline({ mensagens, meuId, outroFoto, outroInicial, outroNome }) {
  return (
    <div>
      {mensagens.map((msg, index) => {
        const minha = Boolean(msg.userId && meuId && String(msg.userId) === String(meuId))
        const sistema = msg.renderKind === 'event'
        const hora = formatarHoraMensagem(msg.hora)
        const anterior = mensagens[index - 1]
        const proxima = mensagens[index + 1]
        const dia = formatarDiaMensagem(msg.timestampMs)
        const diaAnterior = formatarDiaMensagem(anterior?.timestampMs)
        const mostrarDivisorDia = Boolean(dia && dia !== diaAnterior)
        const divisorDia = mostrarDivisorDia ? (
          <div className={`${index === 0 ? '' : 'mt-3'} mb-2 flex items-center gap-2 sm:mb-3 sm:gap-4`}>
            <span className="h-px flex-1 bg-slate-200" />
            <span className="rounded-full bg-slate-50 px-2.5 py-0.5 text-[10px] font-black text-slate-600 sm:px-3 sm:py-1 sm:text-[11px]">{dia}</span>
            <span className="h-px flex-1 bg-slate-200" />
          </div>
        ) : null
        const autorAtual = String(msg.userId || msg.autorId || msg.autor || '')
        const mensagemDeVoz = msg.anexo?.tipo === 'audio' || (!msg.anexo?.url && Boolean(msg.audio))
        const mesmoAutorAnterior = Boolean(
          anterior
          && anterior.renderKind !== 'event'
          && String(anterior.userId || anterior.autorId || anterior.autor || '') === autorAtual
        )
        const mesmoAutorProximo = Boolean(
          proxima
          && proxima.renderKind !== 'event'
          && String(proxima.userId || proxima.autorId || proxima.autor || '') === autorAtual
        )

        if (sistema) {
          const chip = compactSystemChip(msg)
          return (
            <Fragment key={msg.id}>
              {divisorDia}
              <div data-chat-message-row=""
                className={`${index === 0 || mostrarDivisorDia ? '' : 'mt-2.5'} flex justify-center`}
              >
                <div className="inline-flex max-w-[94%] items-center gap-1.5 rounded-full border border-emerald-400/20 bg-emerald-500/[0.09] px-2.5 py-1 text-[10px] font-bold leading-tight text-emerald-800 sm:max-w-[72%] sm:px-3 sm:py-1.5 sm:text-[11px]">
                  <span className="shrink-0 text-emerald-700">{chip.icon}</span>
                  <span className="break-words text-center">{chip.label}</span>
                  {hora ? <span className="shrink-0 text-[10px] font-bold text-slate-500">{hora}</span> : null}
                </div>
              </div>
            </Fragment>
          )
        }

        return (
          <Fragment key={msg.id}>
            {divisorDia}
            <div data-chat-message-row=""
              className={`flex items-end gap-2 ${index === 0 || mostrarDivisorDia ? '' : mesmoAutorAnterior ? 'mt-1.5' : 'mt-3'} ${minha ? 'justify-end' : 'justify-start'}`}
            >
              {!minha && !mesmoAutorProximo ? (
                <div className="mb-1 grid h-7 w-7 shrink-0 place-items-center overflow-hidden rounded-full border border-cyan-300/25 bg-gradient-to-br from-blue-700 to-violet-600 text-[10px] font-black text-white sm:h-8 sm:w-8 sm:text-xs">
                  {outroFoto ? (
                    <div className="h-full w-full bg-cover bg-center" style={{ backgroundImage: `url(${JSON.stringify(outroFoto)})` }} aria-hidden="true" />
                  ) : outroInicial}
                </div>
              ) : !minha ? <div className="h-7 w-7 shrink-0 sm:h-8 sm:w-8" aria-hidden="true" /> : null}
              <div className={`min-w-0 max-w-[84%] sm:max-w-[70%] ${mensagemDeVoz ? 'w-[min(100%,260px)]' : ''} ${minha ? 'text-right' : 'text-left'}`}>
                {!mesmoAutorAnterior ? (
                  <div className={`mb-1 px-1 text-[10px] font-black uppercase tracking-[0.08em] ${minha ? 'text-blue-800' : 'text-slate-600'}`}>
                    {minha ? 'Você' : safeName(msg.autor, outroNome)}
                  </div>
                ) : null}
                <div
                  className={[
                    'rounded-[18px] border text-slate-950',
                    mensagemDeVoz ? 'px-1.5 py-0.5 sm:px-2' : 'px-3 py-2 sm:px-3.5',
                     minha
                      ? `${mesmoAutorAnterior ? 'rounded-tr-[9px]' : ''} ${mesmoAutorProximo ? 'rounded-br-[9px]' : 'rounded-br-[5px]'} border-blue-200/75 bg-[#e9eeff]`
                      : `${mesmoAutorAnterior ? 'rounded-tl-[9px]' : ''} ${mesmoAutorProximo ? 'rounded-bl-[9px]' : 'rounded-bl-[5px]'} border-slate-200 bg-white`,
                  ].join(' ')}
                >
                  {msg.texto ? (
                    <div className="whitespace-pre-wrap break-words [overflow-wrap:anywhere] text-[14px] leading-relaxed sm:text-base">{msg.texto}</div>
                  ) : null}

                  <MensagemAnexo anexo={msg.anexo} audioLegacy={msg.audio} duracao={msg.duracao} hora={hora} minha={minha} />

                  {!mensagemDeVoz ? <div className={`mt-0.5 flex items-center gap-1 text-[10px] text-slate-600 ${minha ? 'justify-end' : 'justify-start'}`}>
                    <span>{hora}</span>
                    {minha ? <IconCheck className="h-3.5 w-3.5 text-blue-700" /> : null}
                  </div> : null}
                </div>
              </div>
            </div>
          </Fragment>
        )
      })}
    </div>
  )
})

export default function ChatMensagens({
  pedidoId,
  meuId,
  meuNome,
  pedidoTitulo = 'Corre aqui',
  serviceRecord = null,
  outroUser,
  onClose,
  onToast,
  modoPagina = false,
  initialDetailsOpen = false,
}) {
  const reduzirMovimento = useReducedMotion()
  const [historyView, setHistoryView] = useState(emptyChatHistoryView)
  const [loadingEarlier, setLoadingEarlier] = useState(false)
  const [earlierFailed, setEarlierFailed] = useState(false)
  const visibleHistory = historyView.uid === meuId && historyView.pedidoId === pedidoId ? historyView : emptyChatHistoryView
  const mensagens = visibleHistory.messages
  const [texto, setTexto] = useState('')
  const [enviando, setEnviando] = useState(false)
  const [anexando, setAnexando] = useState(false)
  const [anexoSelecionado, setAnexoSelecionado] = useState(null)
  const [voiceSendError, setVoiceSendError] = useState('')
  const { beginChatCapture, observeChatMessages, playChatEffect } = useNotificationActions()
  const [chamandoAtencao, setChamandoAtencao] = useState(false)
  const [fechado, setFechado] = useState(false)
  const pedido = serviceRecord
  const conversationContextKind = pedido?.privateRequest === true || pedido?.privateRequestId
    ? 'privateRequest'
    : 'pedido'
  const [detalhesPedidoAberto, setDetalhesPedidoAberto] = useState(Boolean(initialDetailsOpen))
  const [avisoAtendimentoVisivel, setAvisoAtendimentoVisivel] = useState(true)
  const [confirmacaoFinalizacaoAberta, setConfirmacaoFinalizacaoAberta] = useState(false)
  const [menuAtendimentoAberto, setMenuAtendimentoAberto] = useState(false)
  const [cancelamentoAberto, setCancelamentoAberto] = useState(false)
  const [cancelamentoMotivoCodigo, setCancelamentoMotivoCodigo] = useState('')
  const [cancelamentoOutro, setCancelamentoOutro] = useState('')
  const [etapaProcessando, setEtapaProcessando] = useState('')
  const [avaliacaoAberta, setAvaliacaoAberta] = useState(false)
  const [avaliacaoNota, setAvaliacaoNota] = useState(5)
  const [avaliacaoComentario, setAvaliacaoComentario] = useState('')
  const [salvandoAvaliacao, setSalvandoAvaliacao] = useState(false)
  const [agradecimentoAvaliacao, setAgradecimentoAvaliacao] = useState(false)
  const [visualViewportState, setVisualViewportState] = useState({
    height: 0,
    offsetTop: 0,
    keyboardOpen: false,
  })

  const voiceAttemptRef = useRef(null)
  const chatRef = useRef(null)
  const historySessionRef = useRef(null)
  const historyAnchorRef = useRef(null)
  const messageSoundRef = useRef(null)
  const initialScrollDoneRef = useRef(false)
  const lastVisibleMessageRef = useRef('')
  const shouldStickToBottomRef = useRef(true)
  const cameraInputRef = useRef(null)
  const arquivoInputRef = useRef(null)
  const agradecimentoTimerRef = useRef(null)
  const sendActionLockRef = useRef(false)
  const attentionActionLockRef = useRef(false)
  const attendanceActionLockRef = useRef(false)
  const ratingActionLockRef = useRef(false)
  const closeNavigationLockRef = useRef(false)
  const overlayHistoryMarkerRef = useRef('')
  const overlayHistoryClosingRef = useRef(false)
  const serviceAccountingAttemptRef = useRef('')
  const viewportBaselineHeightRef = useRef(0)
  const viewportWidthRef = useRef(0)

  const outroId = outroUser?.id || null
  const outroNome = safeName(outroUser?.nome)
  const nomeMeu = safeName(meuNome, 'Você')
  const deveMostrarAnuncio = false
  const statusConversa = (() => {
    if (!mensagens.length) return 'Aguardando primeira mensagem'
    const ultima = mensagens[mensagens.length - 1]
    const quem = String(ultima?.userId || '') === String(meuId || '') ? 'Você' : safeName(ultima?.autor, outroNome)
    return `${quem} · ${formatarHoraMensagem(ultima?.hora || ultima?.criadoEm)}`
  })()

  useLayoutEffect(() => {
    messageSoundRef.current = { observeChatMessages, outroId }
  }, [observeChatMessages, outroId])

  useLayoutEffect(() => {
    initialScrollDoneRef.current = false
    lastVisibleMessageRef.current = ''
    historyAnchorRef.current = null
    shouldStickToBottomRef.current = true
    serviceAccountingAttemptRef.current = ''
  }, [meuId, pedidoId])

  useLayoutEffect(() => {
    const element = chatRef.current
    if (!element || !mensagens.length) return
    const last = mensagens[mensagens.length - 1]
    const newOwnMessage = Boolean(lastVisibleMessageRef.current && last.id !== lastVisibleMessageRef.current && last.userId === meuId)
    const anchor = historyAnchorRef.current
    historyAnchorRef.current = null
    if (anchor?.row.isConnected && element.contains(anchor.row)) {
      element.scrollTop += anchor.row.getBoundingClientRect().top - anchor.top
    } else if (!initialScrollDoneRef.current || shouldStickToBottomRef.current || newOwnMessage) {
      element.scrollTop = element.scrollHeight
      shouldStickToBottomRef.current = true
    }
    initialScrollDoneRef.current = true
    lastVisibleMessageRef.current = last.id
  }, [mensagens, meuId, visualViewportState.height, visualViewportState.keyboardOpen])

  useEffect(() => {
    if (typeof window === 'undefined' || !window.visualViewport) return undefined

    const viewport = window.visualViewport
    let pendingFrame = 0
    const updateViewport = () => {
      pendingFrame = 0
      const height = Math.max(320, Math.round(viewport.height || window.innerHeight || 0))
      const offsetTop = Math.max(0, Math.round(viewport.offsetTop || 0))
      const width = Math.round(viewport.width || window.innerWidth || 0)
      const layoutHeight = Math.max(
        height + offsetTop,
        Number(window.innerHeight || 0),
        Number(document.documentElement?.clientHeight || 0),
      )

      if (viewportWidthRef.current && Math.abs(viewportWidthRef.current - width) > 80) {
        viewportBaselineHeightRef.current = layoutHeight
      } else {
        viewportBaselineHeightRef.current = Math.max(viewportBaselineHeightRef.current, layoutHeight)
      }
      viewportWidthRef.current = width

      const keyboardInset = Math.max(0, viewportBaselineHeightRef.current - height - offsetTop)
      const keyboardOpen = keyboardInset > 120
      setVisualViewportState((current) => (
        current.height === height
        && current.offsetTop === offsetTop
        && current.keyboardOpen === keyboardOpen
          ? current
          : { height, offsetTop, keyboardOpen }
      ))

    }
    const queueViewport = () => {
      if (!pendingFrame) pendingFrame = requestAnimationFrame(updateViewport)
    }

    updateViewport()
    viewport.addEventListener('resize', queueViewport)
    viewport.addEventListener('scroll', queueViewport)
    window.addEventListener('orientationchange', queueViewport)
    return () => {
      cancelAnimationFrame(pendingFrame)
      viewport.removeEventListener('resize', queueViewport)
      viewport.removeEventListener('scroll', queueViewport)
      window.removeEventListener('orientationchange', queueViewport)
    }
  }, [])

  useEffect(() => {
    if (!pedidoId || !meuId || !pedido) return
    const normalizedStatus = normalizeServiceAttendanceStatus({
      status: pedido.status,
      kind: conversationContextKind,
      type: pedido.tipo,
      record: pedido,
    })
    const participantIds = [pedido?.criador?.id, pedido?.aceite?.id]
      .map((value) => String(value || ''))
      .filter(Boolean)
    const attemptKey = `${meuId}:${pedidoId}`
    if (normalizedStatus !== ATENDIMENTO_STATUS.FINALIZADO
      || pedido?.atendimento?.recompensasContabilizadas === true
      || !participantIds.includes(String(meuId))
      || serviceAccountingAttemptRef.current === attemptKey) return

    serviceAccountingAttemptRef.current = attemptKey
    void contabilizarAtendimentoFinalizado({ pedidoId, expectedUid: meuId })
      .catch((error) => {
        debugChatWarning(
          'Nao foi possivel contabilizar o servico concluido:',
          error?.code || 'reward_request_failed',
        )
      })
  }, [conversationContextKind, meuId, pedido, pedidoId])

  useEffect(() => {
    const account = auth.currentUser
    if (!pedidoId || !meuId || account?.uid !== meuId) return
    let active = true
    let frame = 0
    let observedChat
    let observedLegacy
    const roots = {
      chats: ref(database, `chats/${pedidoId}`),
      mensagens: ref(database, `mensagens/${pedidoId}`),
    }
    const sources = { chats: emptyChatHistorySource(), mensagens: emptyChatHistorySource() }
    const session = {
      roots, sources, loading: false,
      current: () => active && auth.currentUser === account,
      publish: () => {
        if (!frame && session.current()) frame = requestAnimationFrame(publish)
      },
    }
    historySessionRef.current = session

    const publish = () => {
      frame = 0
      if (!session.current()) return
      const { chats, mensagens: legacy } = sources
      const ready = chats.ready && legacy.ready
      const canLoadEarlier = Object.values(sources).some(chatHistoryPageRequest)
      const messages = normalizeAndMergeChatMessages(
        Object.fromEntries([...chats.older, ...chats.live]),
        Object.fromEntries([...legacy.older, ...legacy.live]),
        CHAT_RENDER_LIMIT,
      )
      setHistoryView({
        messages, ready, uid: meuId, pedidoId, canLoadEarlier,
        failed: chats.error || legacy.error,
        atLimit: !canLoadEarlier && (chats.hasOlder || legacy.hasOlder),
      })
      if (ready && (observedChat !== chats.live || observedLegacy !== legacy.live)) {
        observedChat = chats.live
        observedLegacy = legacy.live
        const live = chats.older.length || legacy.older.length
          ? normalizeAndMergeChatMessages(Object.fromEntries(chats.live), Object.fromEntries(legacy.live))
          : messages
        const sound = messageSoundRef.current
        sound.observeChatMessages(meuId, pedidoId, sound.outroId, live)
      }
    }

    const unsubscribe = Object.entries(roots).map(([name, root]) => onValue(
      query(root, orderByKey(), limitToLast(CHAT_LIVE_PAGE_SIZE)),
      (snapshot) => {
        if (!session.current()) return
        sources[name] = updateLiveChatHistory(sources[name], chatHistoryRecords(snapshot))
        session.publish()
      },
      () => {
        if (!session.current()) return
        sources[name] = { ...emptyChatHistorySource(), ready: true, error: true }
        session.publish()
      },
    ))

    return () => {
      active = false
      cancelAnimationFrame(frame)
      historySessionRef.current = null
      unsubscribe.forEach((off) => off())
      const sound = messageSoundRef.current
      sound.observeChatMessages(meuId, pedidoId, sound.outroId, null)
    }
  }, [meuId, pedidoId])

  async function carregarHistoricoAnterior() {
    const session = historySessionRef.current
    if (!session?.current() || session.loading) return
    const requests = Object.entries(session.sources)
      .map(([name, source]) => [name, chatHistoryPageRequest(source)])
      .filter(([, request]) => request)
    if (!requests.length) return

    session.loading = true
    setLoadingEarlier(true)
    setEarlierFailed(false)
    try {
      const pages = await Promise.all(requests.map(async ([name, request]) => {
        const snapshot = await get(query(session.roots[name], orderByKey(), endBefore(request.before), limitToLast(request.limit)))
        return [name, request, chatHistoryRecords(snapshot)]
      }))
      if (!session.current()) return
      const scroller = chatRef.current
      if (scroller) {
        const bounds = scroller.getBoundingClientRect()
        const row = Array.from(scroller.querySelectorAll('[data-chat-message-row]'))
          .find((item) => item.getBoundingClientRect().bottom > bounds.top)
        if (row) historyAnchorRef.current = { row, top: row.getBoundingClientRect().top }
      }
      for (const [name, request, rows] of pages) {
        session.sources[name] = appendOlderChatHistory(session.sources[name], request, rows)
      }
      session.publish()
    } catch {
      if (session.current()) setEarlierFailed(true)
    } finally {
      session.loading = false
      if (session.current()) setLoadingEarlier(false)
    }
  }

  useEffect(() => {
    if (!pedido?.id || !meuId) return
    const mode = String(pedido?.aceite?.id || '') === String(meuId) ? 'corre' : 'cliente'
    const tipSessionKey = `${meuId}:${pedido.id}`
    if (chatOpenTipSessionKeys.has(tipSessionKey)) return
    chatOpenTipSessionKeys.add(tipSessionKey)
    showCorreAquiTipOnce(CONTEXTUAL_TIP_IDS.chatAberto, {
      id: CONTEXTUAL_TIP_IDS.chatAberto,
      mode,
      target: 'chat',
    })
  }, [meuId, pedido?.aceite?.id, pedido?.id])

  useEffect(() => {
    if (!pedidoId || !meuId) return undefined

    let cancelled = false
    const expectedUid = String(meuId)
    const conversationRef = ref(database, `conversas/${expectedUid}/${pedidoId}`)

    const markExistingConversationRead = async () => {
      try {
        const snapshot = await get(conversationRef)
        if (cancelled || auth.currentUser?.uid !== expectedUid || !snapshot.exists()) return
        await set(ref(database, `conversas/${expectedUid}/${pedidoId}/unread`), false)
      } catch (error) {
        if (!cancelled && auth.currentUser?.uid === expectedUid) {
          debugChatWarning('[CHAT] falha ao marcar conversa existente como lida', {
            pedidoId,
            uid: expectedUid,
            code: error?.code || null,
            message: error?.message || String(error),
          })
        }
      }
    }

    markExistingConversationRead()
    return () => {
      cancelled = true
    }
  }, [pedidoId, meuId])

  useEffect(() => {
    if (!pedidoId || typeof window === 'undefined') return undefined

    window.dispatchEvent(new CustomEvent('correaqui:active-chat', {
      detail: { pedidoId, active: true },
    }))
    window.dispatchEvent(new CustomEvent('correaqui:push-context', {
      detail: { context: 'primeiro_atendimento' },
    }))

    return () => {
      window.dispatchEvent(new CustomEvent('correaqui:active-chat', {
        detail: { pedidoId, active: false },
      }))
    }
  }, [pedidoId])

  useEffect(() => {
    if (!pedidoId || !meuId) return undefined
    let cancelled = false
    const expectedUid = String(meuId)

    const markMessageNotificationsRead = async () => {
      const roots = ['notifications', 'notificacoes']
      const results = await Promise.allSettled(roots.map(async (rootName) => {
        if (auth.currentUser?.uid !== expectedUid) return
        const rootRef = ref(database, `${rootName}/${expectedUid}`)
        const snapshot = await get(rootRef)
        if (cancelled || auth.currentUser?.uid !== expectedUid || !snapshot.exists()) return

        const updates = {}
        Object.entries(snapshot.val() || {}).forEach(([notificationId, notification]) => {
          const type = String(notification?.tipo || notification?.type || '').toLowerCase()
          const sameChat = String(notification?.pedidoId || notification?.conversaId || '') === String(pedidoId)
          if (sameChat && ['mensagem_chat', 'nova_mensagem'].includes(type) && notification?.lida !== true && notification?.read !== true) {
            updates[`${notificationId}/lida`] = true
            updates[`${notificationId}/read`] = true
            updates[`${notificationId}/lidaEm`] = Date.now()
          }
        })
        if (Object.keys(updates).length && auth.currentUser?.uid === expectedUid) {
          await update(rootRef, updates)
        }
      }))

      if (auth.currentUser?.uid === expectedUid && results.every((result) => result.status === 'rejected')) {
        debugChatWarning('[NOTIFICATIONS] não foi possível marcar as mensagens da conversa como lidas')
      }
    }

    void markMessageNotificationsRead()
    return () => {
      cancelled = true
    }
  }, [meuId, pedidoId])

  useEffect(() => {
    return () => {
      if (agradecimentoTimerRef.current) clearTimeout(agradecimentoTimerRef.current)
    }
  }, [])

  useEffect(() => {
    return () => {
      if (anexoSelecionado?.previewUrl) URL.revokeObjectURL(anexoSelecionado.previewUrl)
    }
  }, [anexoSelecionado?.previewUrl])

  function limparAnexoSelecionado() {
    if (anexoSelecionado?.previewUrl) URL.revokeObjectURL(anexoSelecionado.previewUrl)
    setAnexoSelecionado(null)
  }

  function selecionarArquivo(event, tipoForcado = '') {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return

    if (file.size > CHAT_ATTACHMENT_MAX_BYTES) {
      onToast?.({
        type: 'error',
        title: 'Arquivo grande demais',
        message: `Envie anexos de até ${formatarTamanho(CHAT_ATTACHMENT_MAX_BYTES)}.`,
      })
      return
    }

    const mime = mimeDoArquivoChat(file)
    const tipoDetectado = tipoAnexoPorArquivo(file)
    const tipo = tipoForcado || tipoDetectado
    if (!mime || (tipo !== 'imagem' && tipo !== 'audio') || tipo !== tipoDetectado) {
      onToast?.({
        type: 'error',
        title: 'Tipo de arquivo não aceito',
        message: 'Envie somente imagem JPG, PNG, WEBP ou áudio WEBM/MP4.',
      })
      return
    }

    const previewUrl = tipo === 'imagem' ? URL.createObjectURL(file) : ''
    limparAnexoSelecionado()
    setAnexoSelecionado({
      file,
      tipo,
      previewUrl,
      nome: file.name || (tipo === 'imagem' ? 'foto.jpg' : 'arquivo'),
      mime,
      tamanho: file.size || 0,
    })
  }

  async function subirArquivoChat(file, tipoForcado = '') {
    if (!file || !pedidoId || !meuId) return null
    if (!file.size || file.size > CHAT_ATTACHMENT_MAX_BYTES) {
      throw new Error('arquivo_grande')
    }

    const mime = mimeDoArquivoChat(file)
    const tipoDetectado = tipoAnexoPorArquivo(file)
    const tipo = tipoForcado || tipoDetectado
    if (!mime || (tipo !== 'imagem' && tipo !== 'audio') || tipo !== tipoDetectado) {
      throw new Error('tipo_arquivo_invalido')
    }
    const agora = Date.now()
    const nomeSeguro = limparNomeArquivo(file.name || `${tipo}-${agora}`)
    const safeFile = tipo === 'audio' ? await prepareChatVoiceFile(file, mime) : file
    if (!safeFile) throw new Error('tipo_arquivo_invalido')
    const url = await fileToDataUrl(safeFile)
    if (!isUrlAnexoChatSeguro(url, tipo)) throw new Error('url_anexo_invalida')

    return {
      tipo,
      url,
      nome: nomeSeguro,
      mime,
      tamanho: file.size || 0,
      storage: 'database_mvp',
    }
  }

  async function registrarMensagem({ texto: textoMsg = '', anexo = null, duracao = 0, skipNotification = false, voiceMessageId = '' }) {
    const expectedUid = String(meuId || '')
    const account = auth.currentUser
    if (chatSomenteLeitura || !pedidoId || !expectedUid || account?.uid !== expectedUid) return false

    const agora = Date.now()
    const textoSeguro = String(textoMsg || '').slice(0, LIMITE_TEXTO)
    const preview = (textoSeguro || previewAnexo(anexo, duracao) || 'Nova mensagem').slice(0, 96)
    const payload = {
      tipo: anexo?.tipo || 'texto',
      texto: textoSeguro,
      autor: nomeMeu,
      autorNome: nomeMeu,
      userId: expectedUid,
      hora: agora,
      criadoEm: agora,
      criadoEmServer: serverTimestamp(),
      ...(anexo ? { anexo } : {}),
      ...(anexo?.tipo === 'audio' ? { duracao: Math.min(Math.max(Number(duracao || 0), 0), 900) } : {}),
    }

    if (auth.currentUser?.uid !== expectedUid) return false
    let messageId = voiceMessageId
    if (voiceMessageId) {
      const messageRef = ref(database, `chats/${pedidoId}/${voiceMessageId}`)
      const confirmed = await confirmChatVoiceWrite({
        payload, isCurrent: () => auth.currentUser === account,
        write: (message) => set(messageRef, message), read: async () => (await get(messageRef)).val(),
      })
      if (!confirmed) return false
    } else {
      const messageRef = await push(ref(database, `chats/${pedidoId}`), payload)
      messageId = messageRef.key || `message_${agora}`
    }
    if (auth.currentUser !== account) return messageId
    scheduleConversationActivity({ conversationId: pedidoId, messageId, authUid: expectedUid })
    if (!skipNotification) playChatEffect(expectedUid, 'send')

    if (outroId) {
      if (skipNotification) return messageId

      const notificationId = createEventNotificationId({
        type: 'NOVA_MENSAGEM',
        sourceId: `${pedidoId}_${messageId}`,
        toUid: outroId,
        state: 'enviada',
      })
      if (auth.currentUser === account) void enviarPushParaUsuario(outroId, {
        type: 'nova_mensagem',
        pedidoId,
        conversaId: pedidoId,
        messageId,
        titulo: `Nova mensagem de ${nomeMeu}`,
        mensagem: preview,
        prioridade: 'normal',
        action: { label: 'Abrir conversa', screen: 'chat', id: pedidoId },
        notificationId,
        eventId: notificationId,
      })
    }
    return messageId
  }

  async function enviarAudioGravado() {
    const instance = voiceRecorder.current
    const draft = instance?.getState().draft
    const account = auth.currentUser
    if (!draft || chatSomenteLeitura || !pedidoId || !meuId || account?.uid !== meuId || sendActionLockRef.current) return

    sendActionLockRef.current = true
    setAnexando(true)
    setVoiceSendError('')
    try {
      if (voiceAttemptRef.current?.draft !== draft) {
        voiceAttemptRef.current = { draft, id: push(ref(database, `chats/${pedidoId}`)).key }
      }
      const attempt = voiceAttemptRef.current
      if (!attempt.id) throw new Error('voice_message_id_unavailable')
      const extension = draft.blob.type === 'audio/mp4' ? 'm4a' : 'webm'
      const file = new File([draft.blob], `audio.${extension}`, { type: draft.blob.type })
      const anexo = await subirArquivoChat(file, 'audio')
      if (auth.currentUser !== account || voiceRecorder.current !== instance || instance.getState().draft !== draft) return
      const sent = await registrarMensagem({ anexo, duracao: draft.duration, voiceMessageId: attempt.id })
      if (sent && voiceRecorder.current === instance) {
        voiceAttemptRef.current = null
        instance.cancel()
      }
    } catch (error) {
      if (auth.currentUser === account && voiceRecorder.current === instance) {
        const denied = String(error?.code || '').toLowerCase().includes('permission')
        setVoiceSendError(denied ? 'A conversa não aceitou o envio. Confira se ela continua ativa.'
          : error?.message === 'tipo_arquivo_invalido' ? 'Não foi possível ler esta gravação. Exclua o rascunho e grave novamente.'
            : 'Não foi possível enviar. Seu áudio está pronto para tentar novamente.')
      }
    } finally {
      sendActionLockRef.current = false
      setAnexando(false)
    }
  }

  const enviar = async (textoDireto = '') => {
    const t = String(textoDireto || texto).trim()
    const arquivo = anexoSelecionado?.file
    const voiceState = voiceRecorder.current?.getState()
    if (chatSomenteLeitura || (!t && !arquivo) || !pedidoId || enviando || anexando || sendActionLockRef.current
      || (voiceState && voiceState.phase !== 'idle')) return
    sendActionLockRef.current = true

    try {
      setEnviando(true)
      let anexo = null
      if (arquivo) {
        setAnexando(true)
        anexo = await subirArquivoChat(arquivo, anexoSelecionado?.tipo)
      }

      const sent = await registrarMensagem({ texto: t, anexo })
      if (!sent) return
      setTexto('')
      limparAnexoSelecionado()
    } catch (error) {
      debugChatWarning('Erro ao enviar mensagem:', error)
      const grande = error?.message === 'arquivo_grande'
      const invalido = error?.message === 'tipo_arquivo_invalido'
      onToast?.({
        type: 'error',
        title: grande ? 'Arquivo grande demais' : 'Falha ao enviar',
        message: grande
          ? `Envie anexos de até ${formatarTamanho(CHAT_ATTACHMENT_MAX_BYTES)}.`
          : invalido ? 'Anexe um arquivo de áudio WEBM ou M4A válido.' : 'Tente novamente em instantes.',
      })
    } finally {
      sendActionLockRef.current = false
      setEnviando(false)
      setAnexando(false)
    }
  }

  async function chamarAtencao() {
    const expectedUid = String(meuId || '')
    if (!pedidoId
      || !expectedUid
      || auth.currentUser?.uid !== expectedUid
      || !outroId
      || enviando
      || anexando
      || chamandoAtencao
      || attentionActionLockRef.current) return

    attentionActionLockRef.current = true
    try {
      setChamandoAtencao(true)
      const agora = Date.now()
      const notificationId = `notif_chamar_atencao_${agora}`
      const tituloPedido = pedido?.titulo || pedido?.servicoTitulo || pedidoTitulo || 'atendimento'
      const titulo = `${nomeMeu} chamou sua atencao`
      const mensagem = `${nomeMeu} esta aguardando voce na conversa sobre ${tituloPedido}.`
      const systemMessage = `${nomeMeu} chamou atencao na conversa.`

      if (auth.currentUser?.uid !== expectedUid) return
      const messageStored = await registrarMensagem({ texto: systemMessage, skipNotification: true })
      if (!messageStored || auth.currentUser?.uid !== expectedUid) return

      await enviarPushParaUsuario(outroId, {
        type: 'chamar_atencao_chat',
        pedidoId,
        conversaId: pedidoId,
        messageId: messageStored,
        titulo,
        mensagem,
        prioridade: 'alta',
        action: { label: 'Abrir conversa', screen: 'chat', id: pedidoId },
        notificationId,
      })

      onToast?.({ type: 'success', title: 'Aviso enviado', message: `${outroNome} recebeu um alerta para abrir a conversa.` })
    } catch (error) {
      if (auth.currentUser?.uid !== expectedUid) return
      debugChatWarning('Erro ao chamar atencao:', error)
      onToast?.({ type: 'error', title: 'Nao foi possivel avisar', message: 'Tente novamente em instantes.' })
    } finally {
      attentionActionLockRef.current = false
      setChamandoAtencao(false)
    }
  }

  async function finalizarAtendimento({ confirmado = false } = {}) {
    if (!pedido) return
    if (!pedidoId || !meuId || etapaProcessando || anexando || attendanceActionLockRef.current) return

    const status = normalizeServiceAttendanceStatus({
      status: pedido.status,
      kind: conversationContextKind,
      type: pedido.tipo,
      record: pedido,
    })
    const souCliente = String(pedido?.criador?.id || '') === String(meuId)
    const souTrabalhador = String(pedido?.aceite?.id || '') === String(meuId)
    const nextStatus = souTrabalhador && status === ATENDIMENTO_STATUS.EM_ANDAMENTO
      ? ATENDIMENTO_STATUS.A_CAMINHO
      : souTrabalhador && status === ATENDIMENTO_STATUS.A_CAMINHO
        ? ATENDIMENTO_STATUS.CHEGOU
        : souTrabalhador && status === ATENDIMENTO_STATUS.CHEGOU
          ? ATENDIMENTO_STATUS.AGUARDANDO_CONFIRMACAO
          : souCliente && status === ATENDIMENTO_STATUS.AGUARDANDO_CONFIRMACAO
            ? ATENDIMENTO_STATUS.FINALIZADO
            : ''

    if (!nextStatus) {
      onToast?.({ type: 'info', title: 'Etapa indisponível', message: 'A próxima etapa precisa ser confirmada pelo participante correto.' })
      return
    }

    if ([ATENDIMENTO_STATUS.A_CAMINHO, ATENDIMENTO_STATUS.AGUARDANDO_CONFIRMACAO].includes(nextStatus) && !confirmado) {
      setConfirmacaoFinalizacaoAberta(true)
      return
    }

    attendanceActionLockRef.current = true
    try {
      setEtapaProcessando(acaoAtendimento?.id || nextStatus)
      const agora = Date.now()
      const profissionalNome = pedido?.aceite?.nome || 'Profissional'
      const clienteNome = pedido?.criador?.nome || 'Cliente'
      const actorName = souCliente ? clienteNome : profissionalNome
      const evento = nextStatus === ATENDIMENTO_STATUS.A_CAMINHO
        ? 'atendimento_a_caminho'
        : nextStatus === ATENDIMENTO_STATUS.CHEGOU
          ? 'atendimento_chegou'
          : nextStatus === ATENDIMENTO_STATUS.AGUARDANDO_CONFIRMACAO
            ? 'finalizacao_solicitada'
            : 'atendimento_finalizado'
      const textoEvento = nextStatus === ATENDIMENTO_STATUS.A_CAMINHO
        ? `✓ ${profissionalNome} informou que está a caminho.`
        : nextStatus === ATENDIMENTO_STATUS.CHEGOU
          ? `✓ ${profissionalNome} informou que chegou ao local.`
          : nextStatus === ATENDIMENTO_STATUS.AGUARDANDO_CONFIRMACAO
            ? `✓ ${profissionalNome} solicitou a finalização do atendimento.`
            : '✓ Atendimento finalizado com sucesso.'
      const patch = nextStatus === ATENDIMENTO_STATUS.A_CAMINHO
        ? { aCaminhoEm: agora, aCaminhoPor: { id: meuId, nome: actorName } }
        : nextStatus === ATENDIMENTO_STATUS.CHEGOU
          ? { chegouEm: agora, chegouPor: { id: meuId, nome: actorName } }
          : nextStatus === ATENDIMENTO_STATUS.AGUARDANDO_CONFIRMACAO
            ? { finalizacaoSolicitadaEm: agora, finalizacaoSolicitadaPor: { id: meuId, nome: actorName } }
            : { finalizadoEm: agora, finalizadoPor: { id: meuId, nome: actorName } }
      const notificationId = outroId ? createEventNotificationId({
        type: evento,
        sourceId: pedidoId,
        toUid: outroId,
        state: nextStatus,
      }) : ''
      const notificationTitle = nextStatus === ATENDIMENTO_STATUS.A_CAMINHO
        ? 'Profissional a caminho'
        : nextStatus === ATENDIMENTO_STATUS.CHEGOU
          ? 'Seu profissional chegou'
          : nextStatus === ATENDIMENTO_STATUS.AGUARDANDO_CONFIRMACAO
            ? 'Confirme a conclusão'
            : 'Serviço concluído ✅'
      const notificationMessage = nextStatus === ATENDIMENTO_STATUS.A_CAMINHO
        ? `${profissionalNome} informou que está indo até você.`
        : nextStatus === ATENDIMENTO_STATUS.CHEGOU
          ? `${profissionalNome} informou que chegou ao local.`
          : nextStatus === ATENDIMENTO_STATUS.AGUARDANDO_CONFIRMACAO
            ? `${profissionalNome} solicitou a finalização do atendimento.`
            : 'O cliente confirmou a conclusão do atendimento.'
      const notificationAction = nextStatus === ATENDIMENTO_STATUS.FINALIZADO
        ? { label: 'Ver histórico', screen: 'ver_historico', id: pedidoId }
        : { label: 'Abrir atendimento', screen: 'chat', id: pedidoId }
      if (conversationContextKind === 'privateRequest') {
        await transitionPrivateAttendance({
          requestId: pedidoId,
          expectedStatus: status,
          nextStatus,
        })
      } else {
        await transitionAtendimento({
          database,
          pedidoId,
          actorUid: meuId,
          expectedStatus: status,
          nextStatus,
          atendimentoPatch: patch,
          topLevelPatch: nextStatus === ATENDIMENTO_STATUS.A_CAMINHO
            ? { aCaminhoEm: agora, aCaminhoPor: { id: meuId, nome: actorName } }
            : { ...patch, ...(nextStatus === ATENDIMENTO_STATUS.FINALIZADO ? { avaliacaoPendente: true } : {}) },
          eventWrite: outroId ? {
            counterpartUid: outroId,
            conversation: {
              id: pedidoId,
              actorName,
              nextStatus,
              text: textoEvento,
              timestamp: serverTimestamp(),
              title: pedidoTitulo || pedido?.titulo || 'Corre aqui',
              categoryName: pedido?.categoriaNome || pedido?.categoriaLabel || '',
              value: pedido?.valor ?? null,
            },
          } : null,
        })
      }

      await registrarMensagemSistemaConfiavel({
        pedidoId,
        eventType: evento,
        contextKind: conversationContextKind,
      })
      if (outroId) {
        await enviarPushParaUsuario(outroId, {
          type: evento,
          pedidoId,
          conversaId: pedidoId,
          titulo: notificationTitle,
          mensagem: notificationMessage,
          prioridade: 'alta',
          action: notificationAction,
          notificationId,
          eventId: notificationId,
        })
      }
      if (nextStatus === ATENDIMENTO_STATUS.CHEGOU) {
        showCorreAquiTipOnce(CONTEXTUAL_TIP_IDS.cheguei, {
          id: CONTEXTUAL_TIP_IDS.cheguei,
          target: 'progresso',
        })
      } else if (nextStatus === ATENDIMENTO_STATUS.AGUARDANDO_CONFIRMACAO) {
        showCorreAquiTipOnce(CONTEXTUAL_TIP_IDS.solicitarConclusao, {
          id: CONTEXTUAL_TIP_IDS.solicitarConclusao,
          target: 'progresso',
        })
      } else if (nextStatus === ATENDIMENTO_STATUS.FINALIZADO) {
        showCorreAquiTipOnce(CONTEXTUAL_TIP_IDS.conclusaoConfirmada, {
          id: CONTEXTUAL_TIP_IDS.conclusaoConfirmada,
          evaluationActive: true,
        })
      }
      onToast?.({ type: 'success', title: 'Atendimento atualizado', message: textoEvento })
    } catch (error) {
      debugChatWarning('Erro ao avançar atendimento no chat:', error)
      onToast?.({ type: 'error', title: 'Falha no atendimento', message: error?.message || 'Tente novamente.' })
    } finally {
      attendanceActionLockRef.current = false
      setEtapaProcessando('')
    }
  }

  async function cancelarAtendimento() {
    if (!pedido || !pedidoId || !meuId || etapaProcessando || attendanceActionLockRef.current) return
    const status = normalizeServiceAttendanceStatus({
      status: pedido.status,
      kind: conversationContextKind,
      type: pedido.tipo,
      record: pedido,
    })
    if ([ATENDIMENTO_STATUS.FINALIZADO, ATENDIMENTO_STATUS.CANCELADO, ATENDIMENTO_STATUS.ABERTO].includes(status)) return

    const selectedReason = ATTENDANCE_CANCELLATION_REASONS.find((item) => item.code === cancelamentoMotivoCodigo)
    const reason = cancelamentoMotivoCodigo === 'outro' ? cancelamentoOutro : selectedReason?.label
    const cancellation = validateAttendanceCancellation({ reasonCode: cancelamentoMotivoCodigo, reason })
    if (!cancellation.ok) {
      onToast?.({ type: 'info', title: 'Informe o motivo', message: 'Selecione um motivo para cancelar o atendimento.' })
      return
    }

    const souCliente = String(pedido?.criador?.id || '') === String(meuId)
    const souTrabalhador = String(pedido?.aceite?.id || '') === String(meuId)
    if (!souCliente && !souTrabalhador) return

    const agora = Date.now()
    const actorName = souCliente
      ? pedido?.criador?.nome || 'Cliente'
      : pedido?.aceite?.nome || 'Profissional'
    const counterpartUid = souCliente ? pedido?.aceite?.id : pedido?.criador?.id
    const roleLabel = souCliente ? 'cliente' : 'profissional'
    const textoEvento = `Atendimento cancelado pelo ${roleLabel}.`
    const notificationId = counterpartUid ? createEventNotificationId({
      type: 'atendimento_cancelado',
      sourceId: pedidoId,
      toUid: counterpartUid,
      state: ATENDIMENTO_STATUS.CANCELADO,
    }) : ''
    attendanceActionLockRef.current = true
    try {
      setEtapaProcessando('cancel')
      if (conversationContextKind === 'privateRequest') {
        await transitionPrivateAttendance({
          requestId: pedidoId,
          expectedStatus: status,
          nextStatus: ATENDIMENTO_STATUS.CANCELADO,
          reasonCode: cancellation.reasonCode,
          reason: cancellation.reason,
        })
      } else {
        const actor = { id: meuId, nome: actorName }
        await transitionAtendimento({
          database,
          pedidoId,
          actorUid: meuId,
          expectedStatus: status,
          nextStatus: ATENDIMENTO_STATUS.CANCELADO,
          atendimentoPatch: { canceladoEm: agora, canceladoPor: actor },
          topLevelPatch: {
            canceladoEm: agora,
            canceladoPor: actor,
            canceladoNaEtapa: status,
            motivoCodigo: cancellation.reasonCode,
            motivo: cancellation.reason,
          },
          eventWrite: counterpartUid ? {
            counterpartUid,
            conversation: {
              id: pedidoId,
              actorName,
              nextStatus: ATENDIMENTO_STATUS.CANCELADO,
              text: textoEvento,
              timestamp: serverTimestamp(),
              title: pedidoTitulo || pedido?.titulo || 'Corre aqui',
              categoryName: pedido?.categoriaNome || pedido?.categoriaLabel || '',
              value: pedido?.valor ?? null,
            },
          } : null,
        })
      }

      await registrarMensagemSistemaConfiavel({
        pedidoId,
        eventType: 'atendimento_cancelado',
        contextKind: conversationContextKind,
      })
      if (counterpartUid) {
        await enviarPushParaUsuario(counterpartUid, {
          type: 'atendimento_cancelado',
          pedidoId,
          conversaId: pedidoId,
          titulo: 'Atendimento cancelado',
          mensagem: textoEvento,
          prioridade: 'alta',
          action: { label: 'Ver conversa', screen: 'chat', id: pedidoId },
          notificationId,
          eventId: notificationId,
        })
      }
      setCancelamentoAberto(false)
      setCancelamentoMotivoCodigo('')
      setCancelamentoOutro('')
      onToast?.({ type: 'success', title: 'Atendimento cancelado', message: 'O cancelamento foi registrado no histórico.' })
    } catch (error) {
      debugChatWarning('Erro ao cancelar atendimento no chat:', error)
      onToast?.({ type: 'error', title: 'Não foi possível cancelar', message: error?.message || 'Tente novamente.' })
    } finally {
      attendanceActionLockRef.current = false
      setEtapaProcessando('')
    }
  }

  async function salvarAvaliacaoNoChat() {
    if (!pedido?.id || salvandoAvaliacao || ratingActionLockRef.current || pedido?.avaliacao || serviceRecord?.avaliacao) return
    const criadorId = String(pedido?.criador?.id || '')
    const avaliadoId = String(pedido?.aceite?.id || '')
    if (!meuId || criadorId !== String(meuId) || !avaliadoId) return

    ratingActionLockRef.current = true
    try {
      setSalvandoAvaliacao(true)
      if (conversationContextKind === 'privateRequest') {
        await savePrivateRequestServiceRating({
            pedido,
            nota: avaliacaoNota,
            comentario: avaliacaoComentario,
          })
      } else {
        await saveCanonicalServiceRating({
            database,
            pedido,
            clienteId: meuId,
            clienteNome: nomeMeu,
            nota: avaliacaoNota,
            comentario: avaliacaoComentario,
          })
      }

      const notificationId = createEventNotificationId({
        type: 'avaliacao_recebida',
        sourceId: pedido.id,
        toUid: avaliadoId,
        state: 'recebida',
      })
      await enviarPushParaUsuario(avaliadoId, {
        type: 'avaliacao_recebida',
        pedidoId: pedido.id,
        conversaId: pedido?.conversaId || pedido.id,
        titulo: 'Você recebeu uma avaliação ⭐',
        mensagem: 'Veja como foi seu atendimento.',
        prioridade: 'media',
        action: { label: 'Ver avaliações', screen: 'avaliacoes', id: pedido.id },
        notificationId,
        eventId: notificationId,
      })

      setAvaliacaoAberta(false)
      setAvaliacaoComentario('')
      setAgradecimentoAvaliacao(true)
      if (agradecimentoTimerRef.current) clearTimeout(agradecimentoTimerRef.current)
      agradecimentoTimerRef.current = setTimeout(() => setAgradecimentoAvaliacao(false), 2400)
    } catch (error) {
      debugChatWarning('Erro ao avaliar pelo chat:', error)
      onToast?.({ type: 'error', title: 'Falha ao avaliar', message: error?.message || 'Tente novamente.' })
    } finally {
      ratingActionLockRef.current = false
      setSalvandoAvaliacao(false)
    }
  }

  const onKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      enviar()
    }
  }

  const overlayAberto = detalhesPedidoAberto
    || confirmacaoFinalizacaoAberta
    || menuAtendimentoAberto
    || cancelamentoAberto
    || avaliacaoAberta
  const operacaoAutoritativaAtiva = Boolean(
    etapaProcessando || enviando || anexando || chamandoAtencao || salvandoAvaliacao
  )

  const fecharOverlays = useCallback(() => {
    setDetalhesPedidoAberto(false)
    setConfirmacaoFinalizacaoAberta(false)
    setMenuAtendimentoAberto(false)
    setCancelamentoAberto(false)
    setAvaliacaoAberta(false)
  }, [])

  useEffect(() => {
    const handlePopState = () => {
      overlayHistoryClosingRef.current = false
      if (!overlayHistoryMarkerRef.current) return
      if (operacaoAutoritativaAtiva) {
        const marker = overlayHistoryMarkerRef.current
        window.history.pushState(
          { ...(window.history.state || {}), correAquiChatOverlay: marker },
          '',
          window.location.href,
        )
        return
      }
      overlayHistoryMarkerRef.current = ''
      fecharOverlays()
    }
    window.addEventListener('popstate', handlePopState)
    return () => window.removeEventListener('popstate', handlePopState)
  }, [fecharOverlays, operacaoAutoritativaAtiva])

  useEffect(() => {
    if (!modoPagina) return

    const precisaProtegerHistorico = overlayAberto || operacaoAutoritativaAtiva
    if (precisaProtegerHistorico && !overlayHistoryMarkerRef.current) {
      const marker = `chat-overlay:${pedidoId}:${Date.now()}`
      window.history.pushState(
        { ...(window.history.state || {}), correAquiChatOverlay: marker },
        '',
        window.location.href,
      )
      overlayHistoryMarkerRef.current = marker
      return
    }

    if (!precisaProtegerHistorico && overlayHistoryMarkerRef.current) {
      const marker = overlayHistoryMarkerRef.current
      overlayHistoryMarkerRef.current = ''
      if (window.history.state?.correAquiChatOverlay === marker) {
        overlayHistoryClosingRef.current = true
        window.history.back()
      }
    }
  }, [modoPagina, operacaoAutoritativaAtiva, overlayAberto, pedidoId])

  const fecharChat = () => {
    if (
      attendanceActionLockRef.current
      || sendActionLockRef.current
      || attentionActionLockRef.current
      || ratingActionLockRef.current
      || overlayHistoryClosingRef.current
      || etapaProcessando
      || enviando
      || anexando
      || salvandoAvaliacao
    ) return

    if (overlayAberto) {
      fecharOverlays()
      return
    }
    if (closeNavigationLockRef.current) return
    closeNavigationLockRef.current = true
    voiceRecorder.current?.dispose()
    try {
      onClose?.()
    } catch {}
    setFechado(true)
  }

  useEffect(() => {
    sendActionLockRef.current = false
    attentionActionLockRef.current = false
    attendanceActionLockRef.current = false
    ratingActionLockRef.current = false
    closeNavigationLockRef.current = false
    overlayHistoryClosingRef.current = false
    setFechado(false)
    setDetalhesPedidoAberto(Boolean(initialDetailsOpen))
    setAvisoAtendimentoVisivel(true)
    setConfirmacaoFinalizacaoAberta(false)
    setMenuAtendimentoAberto(false)
    setCancelamentoAberto(false)
    setCancelamentoMotivoCodigo('')
    setCancelamentoOutro('')
    setEtapaProcessando('')
    setAvaliacaoAberta(false)
    setAvaliacaoNota(5)
    setAvaliacaoComentario('')
    setAgradecimentoAvaliacao(false)
  }, [initialDetailsOpen, pedidoId])

  const outroFoto = outroUser?.fotoURL || outroUser?.photoURL || ''
  const outroInicial = safeName(outroNome, 'C').slice(0, 1).toUpperCase()
  const outroOnline = outroUser?.online === true
  const outroLastSeen = outroUser?.lastSeen || outroUser?.presence?.lastSeen || outroUser?.presence?.updatedAt || 0
  const outroStatusLabel = outroOnline ? 'Online' : formatarUltimaPresenca(outroLastSeen)
  const outroStatusClass = outroOnline ? 'text-emerald-700' : 'text-slate-600'
  const outroDotClass = outroOnline
    ? 'bg-emerald-600'
    : 'bg-slate-500 shadow-none'
  const atendimento = pedido || serviceRecord || null
  const avaliacaoEfetiva = pedido?.avaliacao || serviceRecord?.avaliacao || null
  const pedidoStatus = normalizeServiceAttendanceStatus({
    status: atendimento?.status,
    kind: conversationContextKind,
    type: atendimento?.tipo,
    record: atendimento,
  })
  const pedidoStatusMeta = statusAtendimentoMeta(pedidoStatus)
  const souClienteAtendimento = String(atendimento?.criador?.id || '') === String(meuId || '')
  const souTrabalhadorAtendimento = String(atendimento?.aceite?.id || '') === String(meuId || '')
  const souParticipanteAtendimento = souClienteAtendimento || souTrabalhadorAtendimento
  const chatSomenteLeitura = Boolean(atendimento && pedidoStatus === ATENDIMENTO_STATUS.CANCELADO)
  const { recorder: voiceRecorder, capture } = useChatVoiceRecorder({
    uid: meuId, chatId: pedidoId, allowed: !fechado && !chatSomenteLeitura, beginChatCapture,
  })
  const voiceBusy = capture.phase !== 'idle'
  const voiceError = (capture.phase === 'review' ? voiceSendError : '') || voiceErrorMessage[capture.error]
  if (fechado) return null
  const podeCancelarAtendimento = Boolean(
    atendimento
    && souParticipanteAtendimento
    && ![
      ATENDIMENTO_STATUS.ABERTO,
      ATENDIMENTO_STATUS.FINALIZADO,
      ATENDIMENTO_STATUS.CANCELADO,
    ].includes(pedidoStatus)
  )
  const cancelamentoDepoisDoCaminho = [
    ATENDIMENTO_STATUS.A_CAMINHO,
    ATENDIMENTO_STATUS.CHEGOU,
    ATENDIMENTO_STATUS.AGUARDANDO_CONFIRMACAO,
  ].includes(pedidoStatus)
  const cancelamentoDepoisDaChegada = [
    ATENDIMENTO_STATUS.CHEGOU,
    ATENDIMENTO_STATUS.AGUARDANDO_CONFIRMACAO,
  ].includes(pedidoStatus)
  const motivoSelecionado = ATTENDANCE_CANCELLATION_REASONS.find((item) => item.code === cancelamentoMotivoCodigo)
  const motivoCancelamento = cancelamentoMotivoCodigo === 'outro' ? cancelamentoOutro : motivoSelecionado?.label
  const cancelamentoValido = validateAttendanceCancellation({
    reasonCode: cancelamentoMotivoCodigo,
    reason: motivoCancelamento,
  }).ok
  const acaoAtendimento = atendimento ? getPrimaryAttendanceAction({
    status: pedidoStatus,
    isClient: souClienteAtendimento,
    isWorker: souTrabalhadorAtendimento,
    hasRating: Boolean(avaliacaoEfetiva),
  }) : null
  const telefoneHref = getAuthorizedPhoneHref({
    publicProfile: outroUser?.publicProfile,
    serviceContact: outroUser?.serviceContact,
    pedidoStatus: atendimento?.status || outroUser?.requestStatus,
    isParticipant: souClienteAtendimento || souTrabalhadorAtendimento || outroUser?.privateRequestParticipant === true,
  })
  const pedidoTituloChat = atendimento?.titulo || atendimento?.servicoTitulo || pedidoTitulo || 'Serviço'
  const pedidoValorChat = attendancePricePresentation(atendimento)
  const pedidoDataChat = formatarDataPedido(atendimento?.atendimentoIniciadoEm || atendimento?.aceitoEm || atendimento?.criadoEm || atendimento?.createdAt)
  const categoriaMeta = getCategoryById(
    atendimento?.categoriaId || atendimento?.categoria || atendimento?.category || atendimento?.categoriaNome || atendimento?.categoriaLabel
  )
  const categoriaLabel = categoriaMeta?.label || atendimento?.categoriaNome || atendimento?.categoriaLabel || ''
  const categoriaAccent = categoriaMeta?.accent || '#facc15'
  const categoriaSoft = categoriaMeta?.soft || '#fff7cc'
  const pedidoIcon = atendimento?.categoriaIcon || atendimento?.icone || '⚡'
  const sugestoesVisiveis = (souClienteAtendimento ? SUGESTOES_CLIENTE : SUGESTOES_TRABALHADOR).filter((sugestao) => {
    if (pedidoStatus === ATENDIMENTO_STATUS.CANCELADO) return false
    return true
  })
  const notaRelacionada = outroUser?.nota || outroUser?.notaMedia || outroUser?.avaliacao || outroUser?.rating || ''
  const distanciaRelacionada = atendimento?.distanciaKm || atendimento?.distancia || atendimento?.localizacao?.distanciaKm || ''
  const distanciaLabel = typeof distanciaRelacionada === 'number'
    ? `${distanciaRelacionada.toFixed(1).replace('.', ',')} km`
    : String(distanciaRelacionada || '').trim()
  const tempoRelacionada = atendimento?.tempoEstimado || atendimento?.duracaoEstimada || ''
  const keyboardOpen = visualViewportState.keyboardOpen
  const containerClass = modoPagina
    ? 'fixed left-1/2 top-0 z-[100000] flex h-[100svh] min-h-0 w-full max-w-[900px] -translate-x-1/2 flex-col overflow-hidden border-x border-slate-200 bg-[#f3f6fc] text-slate-950 supports-[height:100dvh]:h-[100dvh]'
    : 'relative z-[9999] flex h-[min(92dvh,820px)] max-h-[calc(100dvh-0.75rem)] w-full max-w-[440px] flex-col overflow-hidden rounded-[24px] border border-slate-200 bg-[#f3f6fc] text-slate-950 shadow-xl sm:max-w-[560px] sm:rounded-[28px]'
  const containerStyle = visualViewportState.height
    ? modoPagina
      ? { height: visualViewportState.height, top: visualViewportState.offsetTop }
      : { maxHeight: Math.max(320, visualViewportState.height - 12) }
    : undefined
  const nomeServicoCurto = pedidoTituloChat.length > 46 ? `${pedidoTituloChat.slice(0, 46).trim()}...` : pedidoTituloChat
  const acionarEtapaAtendimento = (action) => {
    if (!action || etapaProcessando || enviando || anexando || voiceBusy || attendanceActionLockRef.current || sendActionLockRef.current) return
    if (action.id === 'rate') {
      setAvaliacaoNota(5)
      setAvaliacaoComentario('')
      setAvaliacaoAberta(true)
      return
    }
    if (action.confirm || action.clientDecision) {
      setConfirmacaoFinalizacaoAberta(true)
      return
    }
    void finalizarAtendimento()
  }
  return (
    <div
      className={containerClass}
      style={containerStyle}
      data-tutorial="chat"
      data-keyboard-open={keyboardOpen ? 'true' : 'false'}
    >
      <div className="shrink-0 border-b border-slate-200 bg-white px-3 pb-2 pt-[max(0.4rem,env(safe-area-inset-top))] sm:px-5 sm:pb-3 sm:pt-[max(0.75rem,env(safe-area-inset-top))]">
        <div className="flex h-12 items-center gap-2 sm:h-16 sm:gap-3">
          <button
            type="button"
            onClick={fecharChat}
            aria-label={modoPagina ? 'Voltar' : 'Fechar conversa'}
            className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-slate-700 transition hover:bg-slate-100 active:scale-95 sm:h-11 sm:w-11"
          >
            {modoPagina ? <IconBack className="h-5 w-5 sm:h-6 sm:w-6" /> : <IconClose className="h-4 w-4 sm:h-5 sm:w-5" />}
          </button>

          <div className="relative h-10 w-10 shrink-0 overflow-visible rounded-full border border-cyan-300/30 bg-gradient-to-br from-blue-700 to-violet-600 sm:h-12 sm:w-12">
            {outroFoto ? (
              <div
                className="h-full w-full overflow-hidden rounded-full bg-cover bg-center"
                style={{ backgroundImage: `url(${JSON.stringify(outroFoto)})` }}
                aria-hidden="true"
              />
            ) : (
              <div className="grid h-full w-full place-items-center text-sm font-black text-white sm:text-lg">{outroInicial}</div>
            )}
            <span className={`absolute bottom-0 right-0 h-3 w-3 rounded-full border-2 border-white sm:h-3.5 sm:w-3.5 ${outroDotClass}`} />
          </div>
          <div className="min-w-0 flex-1 leading-tight">
            <div className="truncate text-[17px] font-black tracking-tight text-slate-950 sm:text-xl">{outroNome}</div>
            <div className="hidden">
              <span>Você: <b className="text-slate-700">{nomeMeu}</b></span>
              <span className="h-1 w-1 rounded-full bg-slate-600" />
              <span>Outro: <b className="text-slate-700">{outroNome}</b></span>
            </div>
            <div className={`mt-0.5 flex items-center gap-1 text-[11px] font-bold sm:text-xs ${outroStatusClass}`}>
              <span className={`h-2 w-2 rounded-full ${outroDotClass}`} />
              {outroStatusLabel}
            </div>
            {(notaRelacionada || distanciaLabel || tempoRelacionada) ? (
              <div className="mt-1 flex min-w-0 items-center gap-2 overflow-hidden text-[9px] font-bold text-slate-600 sm:text-[11px]">
                {notaRelacionada ? <span className="text-amber-700">★ {notaRelacionada}</span> : null}
                {distanciaLabel ? <span>⌖ {distanciaLabel}</span> : null}
                {tempoRelacionada ? <span>◷ {tempoRelacionada}</span> : null}
              </div>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
            <div className="hidden rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10px] font-black text-slate-700 sm:px-3 sm:py-1.5 sm:text-xs">
              {mensagens.length} msg
            </div>
            <button
              type="button"
              onClick={fecharChat}
              aria-label={modoPagina ? 'Voltar' : 'Fechar conversa'}
              className="hidden h-8 w-8 place-items-center rounded-xl border border-slate-200 bg-slate-50 text-base font-black text-white transition hover:bg-slate-100 active:scale-95 sm:h-10 sm:w-10 sm:rounded-2xl sm:text-xl"
            >
              {modoPagina ? '←' : '×'}
            </button>
            {telefoneHref ? (
              <a
                href={telefoneHref}
                className="grid h-9 w-9 place-items-center rounded-full border border-amber-200 bg-amber-50 text-amber-800 transition hover:bg-amber-100 active:scale-95 sm:h-11 sm:w-11"
                aria-label={`Ligar para ${outroNome}`}
                title="Abrir telefone"
              >
                <IconPhone className="h-4 w-4 sm:h-5 sm:w-5" />
              </a>
            ) : null}
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  if (attendanceActionLockRef.current || sendActionLockRef.current || etapaProcessando || enviando || anexando) return
                  setMenuAtendimentoAberto((open) => !open)
                }}
                disabled={Boolean(etapaProcessando || enviando || anexando)}
                className="grid h-9 w-9 place-items-center rounded-full border border-slate-200 bg-slate-50 text-slate-700 transition hover:bg-slate-100 active:scale-95 sm:h-11 sm:w-11"
                aria-label="Mais opções do atendimento"
                aria-haspopup="menu"
                aria-expanded={menuAtendimentoAberto}
              >
                <IconMore className="h-4 w-4 sm:h-5 sm:w-5" />
              </button>
              {menuAtendimentoAberto ? (
                <div
                  role="menu"
                  className="absolute right-0 top-[calc(100%+0.5rem)] z-30 w-52 overflow-hidden rounded-2xl border border-slate-200 bg-white p-1.5 shadow-lg"
                >
                  {podeCancelarAtendimento ? (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMenuAtendimentoAberto(false)
                        setCancelamentoMotivoCodigo('')
                        setCancelamentoOutro('')
                        setCancelamentoAberto(true)
                      }}
                      className="flex min-h-10 w-full items-center rounded-xl px-3 text-left text-sm font-black text-red-700 transition hover:bg-red-500/10"
                    >
                      Cancelar atendimento
                    </button>
                  ) : (
                    <div className="px-3 py-2 text-xs font-semibold text-slate-600">
                      Nenhuma ação disponível.
                    </div>
                  )}
                </div>
              ) : null}
            </div>
          </div>
        </div>

        <div className="hidden mt-2 gap-1.5 overflow-x-auto pb-0.5 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden sm:flex-wrap sm:gap-2">
          <div className="shrink-0 rounded-full border border-emerald-400/20 bg-emerald-500/10 px-2.5 py-1 text-[10px] font-bold text-emerald-800 sm:px-3 sm:py-1.5 sm:text-xs">
            100% do valor combinado fica com quem faz o serviço
          </div>
          <div className="shrink-0 rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-[10px] font-bold text-slate-700 sm:px-3 sm:py-1.5 sm:text-xs">
            {statusConversa}
          </div>
        </div>
      </div>

      {deveMostrarAnuncio ? (
        <div className="border-b border-slate-200 bg-white px-4 py-2">
          <div className="rounded-2xl border border-yellow-400/20 bg-yellow-500/10 px-3 py-2 text-xs text-amber-800">
            Espaço para anúncio leve em breve.
          </div>
        </div>
      ) : null}

      {!keyboardOpen ? (
      <div className="shrink-0 bg-slate-50 px-3 pb-1 pt-2 sm:px-5 sm:pb-2 sm:pt-3">
        <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
          <div className="flex min-h-[66px] items-center gap-2.5 p-2.5 sm:min-h-[74px] sm:gap-3 sm:p-3">
            <div
              className="grid h-11 w-11 shrink-0 place-items-center rounded-[14px] border text-xl shadow-[0_10px_22px_rgba(15,23,42,0.2)] sm:h-12 sm:w-12 sm:text-2xl"
              style={{ backgroundColor: categoriaSoft, borderColor: categoriaAccent, color: categoriaAccent }}
              aria-label={categoriaLabel || 'Categoria do serviço'}
              title={categoriaLabel || undefined}
            >
              <span className="grid h-8 w-8 place-items-center rounded-full bg-white/75 shadow-sm">
                {categoriaMeta?.emoji || pedidoIcon}
              </span>
            </div>
            <div className="min-w-0 flex-1">
              {categoriaLabel ? (
                <div className="truncate text-[8px] font-black uppercase tracking-[0.14em] sm:text-[9px]" style={{ color: categoriaAccent }}>
                  {categoriaLabel}
                </div>
              ) : null}
              <div className="truncate text-[14px] font-black leading-tight text-slate-950 sm:text-base">{nomeServicoCurto}</div>
              <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[10px] font-black text-slate-600 sm:text-[11px]">
                <span className="truncate text-emerald-700" title={pedidoValorChat.label}>{pedidoValorChat.value}</span>
                <span className="text-slate-600">•</span>
                <span className="truncate">{pedidoStatusMeta.label}</span>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                if (attendanceActionLockRef.current || sendActionLockRef.current || etapaProcessando || enviando || anexando) return
                setDetalhesPedidoAberto((v) => !v)
              }}
              disabled={Boolean(etapaProcessando || enviando || anexando)}
              className="flex h-8 shrink-0 items-center gap-1 rounded-full border border-slate-200 bg-slate-50 px-2.5 text-[10px] font-black text-slate-700 transition hover:bg-slate-100 active:scale-[0.98] sm:h-9 sm:px-3 sm:text-[11px]"
            >
              Detalhes
              <IconChevronDown className={`h-4 w-4 transition ${detalhesPedidoAberto ? 'rotate-180' : ''}`} />
            </button>
          </div>

          {detalhesPedidoAberto ? (
            <motion.div
              initial={reduzirMovimento ? false : { opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              className="overflow-hidden border-t border-slate-200 px-3 pb-3 pt-2 sm:px-4 sm:pb-3 sm:pt-3"
            >
              <div className="grid gap-2 text-[11px] font-semibold leading-snug text-slate-700 sm:grid-cols-[1fr_auto] sm:text-xs">
                <p className="max-h-20 overflow-y-auto break-words pr-1">
                  {atendimento?.descricao || atendimento?.descricaoPedido || 'Detalhes não informados para este serviço.'}
                </p>
                <span className="rounded-full border border-slate-200 bg-slate-50 px-3 py-1 text-[11px] font-black text-slate-700">{pedidoDataChat}</span>
              </div>
            </motion.div>
          ) : null}
        </div>
      </div>
      ) : null}

      {!keyboardOpen ? <AttendanceProgress
        status={pedidoStatus}
        action={acaoAtendimento}
        loadingActionId={etapaProcessando}
        disabled={enviando || anexando || voiceBusy || salvandoAvaliacao}
        reducedMotion={reduzirMovimento}
        rating={avaliacaoEfetiva}
        onAction={acionarEtapaAtendimento}
        onRate={() => acionarEtapaAtendimento(acaoAtendimento)}
      /> : null}

      {atendimento && pedidoId && (souClienteAtendimento || souTrabalhadorAtendimento) ? (
        <AttendanceNegotiation
          key={`${meuId}:${conversationContextKind}:${pedidoId}`}
          record={atendimento}
          attendanceId={pedidoId}
          kind={conversationContextKind}
          uid={meuId}
          isProfessional={souTrabalhadorAtendimento}
        />
      ) : null}

      <div
        ref={chatRef}
        onScroll={(event) => {
          const element = event.currentTarget
          shouldStickToBottomRef.current = element.scrollHeight - element.scrollTop - element.clientHeight <= 96
        }}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain bg-[#f3f6fc] px-3 py-3 [scrollbar-gutter:stable] sm:px-5 sm:py-4"
      >
        {avisoAtendimentoVisivel ? (
          <div className="mb-2 flex justify-center sm:mb-3">
            <button
              type="button"
              onClick={() => setAvisoAtendimentoVisivel(false)}
              className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-emerald-400/20 bg-emerald-500/[0.09] px-2.5 py-1 text-[10px] font-bold text-emerald-800 transition hover:bg-emerald-500/15 sm:px-3 sm:py-1.5 sm:text-[11px]"
              aria-label="Fechar aviso de atendimento"
            >
              <IconShield className="h-4 w-4 shrink-0 text-emerald-700" />
              <span className="truncate">
                {pedidoStatus === ATENDIMENTO_STATUS.FINALIZADO
                  ? 'Histórico do atendimento. Mensagens preservadas.'
                  : pedidoStatus === ATENDIMENTO_STATUS.CANCELADO
                    ? 'Atendimento cancelado. A conversa permanece somente para consulta.'
                  : 'Atendimento ativo. Tudo fica registrado no app.'}
              </span>
              <IconClose className="h-3.5 w-3.5 shrink-0 text-slate-600" />
            </button>
          </div>
        ) : null}

        {visibleHistory.failed ? (
          <p role="status" className="mb-2 rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-900">
            Parte do histórico está indisponível. Reabra a conversa para tentar de novo.
          </p>
        ) : null}
        {visibleHistory.canLoadEarlier ? (
          <div className="mb-3 text-center">
            <button type="button" onClick={() => void carregarHistoricoAnterior()} disabled={loadingEarlier}
              className="min-h-11 rounded-full bg-white px-4 text-xs font-bold text-blue-800 disabled:opacity-60">
              {loadingEarlier ? 'Carregando…' : 'Mostrar mensagens anteriores'}
            </button>
            {earlierFailed ? <p role="status" className="mt-1 text-xs text-rose-700">Falha ao carregar. Verifique a conexão e tente novamente.</p> : null}
          </div>
        ) : visibleHistory.atLimit ? (
          <p className="mb-2 text-center text-xs text-slate-600">Limite de histórico exibido nesta abertura.</p>
        ) : null}
        {mensagens.length === 0 && !visibleHistory.ready ? (
          <div role="status" aria-label="Carregando conversa" className="space-y-3 py-2">
            {['w-3/5', 'ml-auto w-2/5', 'w-1/2'].map((width) => (
              <div key={width} aria-hidden="true" className={`h-12 rounded-2xl bg-slate-200/80 ${width}`} />
            ))}
          </div>
        ) : mensagens.length === 0 ? (
          <div className="grid h-full min-h-[150px] place-items-center text-center sm:min-h-[240px]">
            <div className="max-w-xs sm:max-w-sm">
              <div className="mx-auto grid h-11 w-11 place-items-center rounded-2xl border border-slate-200 bg-slate-50 text-xl sm:h-14 sm:w-14 sm:text-2xl">
                💬
              </div>
              <div className="mt-2 text-base font-black text-slate-950 sm:mt-4 sm:text-lg">Combine tudo por aqui</div>
              <p className="mt-1 text-xs leading-relaxed text-slate-600 sm:mt-2 sm:text-sm">
                Combine os detalhes na conversa. Para registrar o valor do serviço, use a proposta.
              </p>
            </div>
          </div>
        ) : (
          <ChatMessageTimeline mensagens={mensagens} meuId={meuId} outroFoto={outroFoto} outroInicial={outroInicial} outroNome={outroNome} />
        )}
      </div>

      <div
        className="relative z-20 shrink-0 border-t border-slate-200 bg-white px-2.5 py-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] sm:px-5 sm:py-3 sm:pb-[max(0.75rem,env(safe-area-inset-bottom))]"
        data-chat-composer="true"
      >
        {chatSomenteLeitura ? (
          <div className="rounded-2xl border border-red-400/15 bg-red-500/[0.07] px-3 py-2 text-center text-xs font-bold text-slate-700">
            Conversa encerrada após o cancelamento. O histórico continua disponível.
          </div>
        ) : null}
        <input
          ref={cameraInputRef}
          type="file"
          accept="image/*"
          capture="environment"
          className="hidden"
          onChange={(e) => selecionarArquivo(e, 'imagem')}
        />
        <input
          ref={arquivoInputRef}
          type="file"
          accept={ACCEPT_ANEXOS}
          className="hidden"
          onChange={(e) => selecionarArquivo(e)}
        />

        {!keyboardOpen && !voiceBusy && !pedido && !chatSomenteLeitura ? (
          <div className="mb-1.5 flex touch-pan-x gap-1.5 overflow-x-auto overscroll-x-contain [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden sm:mb-2 sm:gap-2">
            <button
              type="button"
              onClick={chamarAtencao}
              disabled={!outroId || enviando || anexando || voiceBusy || chamandoAtencao}
              className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full border border-orange-400/25 bg-orange-500/10 px-2.5 text-[10px] font-black text-orange-800 transition hover:bg-orange-500/15 active:scale-[0.97] disabled:opacity-50"
            >
              <IconBell className="h-4 w-4 text-orange-700" />
              {chamandoAtencao ? 'Enviando' : 'Chamar'}
            </button>
            <button
              type="button"
              onClick={() => cameraInputRef.current?.click()}
              disabled={!pedidoId || enviando || anexando || voiceBusy}
              className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full border border-blue-400/25 bg-blue-500/[0.08] px-2.5 text-[10px] font-black text-blue-800 transition hover:bg-blue-500/15 disabled:opacity-50"
            >
              <IconCamera className="h-4 w-4 text-blue-700" />
              Foto
            </button>
          </div>
        ) : null}

        {!keyboardOpen && !voiceBusy && !chatSomenteLeitura ? (
          <div className="relative mb-1.5 sm:mb-2">
            <div className="flex touch-pan-x snap-x gap-1.5 overflow-x-auto overscroll-x-contain pr-7 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              {sugestoesVisiveis.map((sugestao) => (
              <button
                key={sugestao.label}
                type="button"
                onClick={() => enviar(sugestao.texto)}
                disabled={enviando || anexando || !!anexoSelecionado}
                className="inline-flex h-7 shrink-0 snap-start items-center gap-1.5 rounded-full border border-slate-200 bg-slate-50 px-2.5 text-[10px] font-bold text-slate-700 transition hover:border-emerald-400/30 hover:bg-emerald-500/[0.08] active:scale-[0.98] disabled:pointer-events-none disabled:opacity-50 sm:h-8 sm:px-3 sm:text-[11px]"
              >
                <span aria-hidden="true">{sugestao.icon}</span>
                {sugestao.label}
              </button>
              ))}
            </div>
            <div className="pointer-events-none absolute inset-y-0 right-0 w-8 bg-gradient-to-l from-white to-transparent" aria-hidden="true" />
          </div>
        ) : null}

        {anexoSelecionado && !voiceBusy ? (
          <div className="mb-1.5 overflow-hidden rounded-2xl border border-slate-200 bg-slate-50 sm:mb-2">
            <div className="flex items-center gap-2 p-2 sm:gap-3 sm:p-2.5">
              {anexoSelecionado.tipo === 'imagem' ? (
                <div
                  className="h-11 w-11 shrink-0 rounded-xl bg-slate-100 bg-cover bg-center sm:h-14 sm:w-14"
                  style={{ backgroundImage: `url(${JSON.stringify(anexoSelecionado.previewUrl)})` }}
                  aria-label={anexoSelecionado.nome}
                />
              ) : anexoSelecionado.tipo === 'video' ? (
                <div className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-slate-100 text-lg sm:h-14 sm:w-14 sm:text-xl">🎥</div>
              ) : anexoSelecionado.tipo === 'audio' ? (
                <div className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-emerald-600 text-lg sm:h-14 sm:w-14 sm:text-xl">🎤</div>
              ) : (
                <div className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-slate-100 text-lg sm:h-14 sm:w-14 sm:text-xl">📎</div>
              )}
              <div className="min-w-0 flex-1">
                <div className="truncate text-xs font-black text-slate-950 sm:text-sm">{anexoSelecionado.nome}</div>
                <div className="mt-0.5 text-[11px] font-semibold text-slate-600 sm:text-xs">
                  {previewAnexo(anexoSelecionado)} {anexoSelecionado.tamanho ? `· ${formatarTamanho(anexoSelecionado.tamanho)}` : ''}
                </div>
              </div>
              <button
                type="button"
                onClick={limparAnexoSelecionado}
                className="grid h-8 w-8 shrink-0 place-items-center rounded-xl border border-slate-200 bg-slate-100 text-base font-black text-slate-700 hover:bg-slate-100 sm:h-10 sm:w-10 sm:rounded-2xl sm:text-lg"
                aria-label="Remover anexo"
              >
                ×
              </button>
            </div>
          </div>
        ) : null}

        {voiceError && !chatSomenteLeitura ? (
          <p role="status" className="mb-1.5 rounded-lg bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-800">{voiceError}</p>
        ) : null}

        <div className={chatSomenteLeitura ? 'hidden' : 'flex min-w-0 items-end gap-1.5 sm:gap-2'}>
          {!voiceBusy ? (
            <>
              <button
                type="button"
                onClick={() => arquivoInputRef.current?.click()}
                disabled={!pedidoId || enviando || anexando}
                className="grid size-11 shrink-0 place-items-center rounded-full bg-slate-100 text-slate-700 transition hover:bg-slate-200 active:scale-95 disabled:opacity-50"
                title="Anexar"
                aria-label="Anexar"
              >
                <IconPlus className="h-5 w-5 sm:h-6 sm:w-6" />
              </button>
              <textarea
                value={texto}
                onChange={(e) => setTexto(e.target.value.slice(0, LIMITE_TEXTO))}
                onKeyDown={onKeyDown}
                aria-label="Mensagem"
                placeholder={anexoSelecionado ? 'Adicionar legenda...' : 'Digite sua mensagem...'}
                rows={1}
                onFocus={() => {
                  requestAnimationFrame(() => {
                    if (chatRef.current) chatRef.current.scrollTop = chatRef.current.scrollHeight
                  })
                  window.setTimeout(() => {
                    if (chatRef.current) chatRef.current.scrollTop = chatRef.current.scrollHeight
                  }, 180)
                }}
                className="max-h-24 min-h-11 min-w-0 flex-1 resize-none overflow-y-auto rounded-[22px] border border-slate-200 bg-slate-50 px-3 py-3 text-base leading-snug text-slate-950 outline-none [field-sizing:content] placeholder:text-slate-500 focus:border-blue-500 focus:ring-2 focus:ring-blue-100 sm:px-4 sm:text-sm"
              />
            </>
          ) : capture.draft ? (
            <ChatVoiceReview draft={capture.draft} sending={anexando} onSend={enviarAudioGravado}
              onDiscard={() => {
                voiceAttemptRef.current = null
                setVoiceSendError('')
                voiceRecorder.current?.cancel()
              }} />
          ) : <ChatRecordingStatus recorder={voiceRecorder} capture={capture} />}
          <ChatVoiceMic recorder={voiceRecorder} capture={capture} disabled={!pedidoId || enviando || anexando || chatSomenteLeitura} />
          {!voiceBusy && (texto.trim() || anexoSelecionado || enviando) ? (
            <button type="button" aria-label={enviando || anexando ? 'Enviando mensagem' : 'Enviar mensagem'}
              onClick={() => enviar()} disabled={enviando || anexando}
              className="grid size-11 shrink-0 place-items-center rounded-full bg-blue-700 text-white transition hover:bg-blue-800 active:scale-95 disabled:opacity-50">
              {enviando || anexando ? '…' : <IconSend className="h-5 w-5" />}
            </button>
          ) : null}
        </div>
      </div>

      {confirmacaoFinalizacaoAberta ? (
        <div className="fixed inset-0 z-[100001] flex items-center justify-center bg-slate-950/35 p-4 backdrop-blur-sm">
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-labelledby="confirmar-finalizacao-titulo"
            initial={reduzirMovimento ? false : { opacity: 0, y: 14, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            transition={reduzirMovimento ? { duration: 0 } : { duration: 0.2 }}
            className="w-full max-w-sm rounded-[22px] border border-emerald-300/20 bg-white p-4 text-slate-950 shadow-xl"
          >
            <div className="grid h-11 w-11 place-items-center rounded-full bg-emerald-500/15 text-emerald-700">
              <IconCheck className="h-6 w-6" />
            </div>
            <h2 id="confirmar-finalizacao-titulo" className="mt-3 text-lg font-black">
              {acaoAtendimento?.id === 'en_route'
                ? 'Confirmar que você está a caminho?'
                : acaoAtendimento?.clientDecision
                ? 'Confirmar que o serviço foi concluído?'
                : 'Solicitar conclusão do serviço?'}
            </h2>
            <p className="mt-1.5 text-sm leading-relaxed text-slate-700">
              {acaoAtendimento?.id === 'en_route'
                ? 'Use esta etapa quando o combinado estiver fechado e você realmente iniciar o deslocamento.'
                : acaoAtendimento?.clientDecision
                ? 'Confirme somente se tudo o que foi combinado realmente foi entregue.'
                : 'O cliente receberá o pedido para confirmar se tudo combinado foi entregue.'}
            </p>
            <div className="mt-4 grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setConfirmacaoFinalizacaoAberta(false)}
                disabled={Boolean(etapaProcessando)}
                className="min-h-11 rounded-xl border border-slate-200 bg-slate-50 text-sm font-black text-slate-700 hover:bg-slate-100 disabled:opacity-50"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => {
                  setConfirmacaoFinalizacaoAberta(false)
                  finalizarAtendimento({ confirmado: true })
                }}
                disabled={Boolean(etapaProcessando)}
                className="min-h-11 rounded-xl bg-blue-700 px-2 text-sm font-black text-white hover:bg-blue-800 disabled:opacity-50"
              >
                {acaoAtendimento?.id === 'en_route'
                  ? 'Estou a caminho'
                  : acaoAtendimento?.clientDecision ? 'Confirmar' : 'Solicitar'}
              </button>
            </div>
          </motion.div>
        </div>
      ) : null}

      {cancelamentoAberto ? (
        <div className="fixed inset-0 z-[100002] flex items-center justify-center bg-slate-950/35 p-4 backdrop-blur-sm">
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-labelledby="cancelar-atendimento-titulo"
            initial={reduzirMovimento ? false : { opacity: 0, y: 14, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            transition={reduzirMovimento ? { duration: 0 } : { duration: 0.2 }}
            className="max-h-[88dvh] w-full max-w-md overflow-y-auto rounded-[24px] border border-red-300/20 bg-white p-4 text-slate-950 shadow-xl sm:p-5"
          >
            <div className="grid h-11 w-11 place-items-center rounded-full bg-red-500/12 text-xl text-red-700" aria-hidden="true">×</div>
            <h2 id="cancelar-atendimento-titulo" className="mt-3 text-lg font-black">Cancelar atendimento?</h2>
            <p className="mt-1.5 text-sm leading-relaxed text-slate-700">
              {cancelamentoDepoisDaChegada
                ? 'O profissional já informou que chegou. Confirme o cancelamento e registre o motivo para preservar o histórico do atendimento.'
                : cancelamentoDepoisDoCaminho
                  ? 'O profissional já iniciou o deslocamento. Cancele somente se realmente necessário e informe o motivo.'
                  : 'O atendimento será encerrado para os dois participantes. O motivo ficará apenas no registro privado.'}
            </p>
            <fieldset className="mt-4 grid gap-2">
              <legend className="mb-1 text-xs font-black uppercase tracking-[0.12em] text-slate-600">Motivo</legend>
              {ATTENDANCE_CANCELLATION_REASONS.map((reason) => (
                <label
                  key={reason.code}
                  className={`flex min-h-10 cursor-pointer items-center gap-2 rounded-xl border px-3 text-sm font-bold transition ${cancelamentoMotivoCodigo === reason.code
                    ? 'border-red-300 bg-red-50 text-red-800'
                    : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'}`}
                >
                  <input
                    type="radio"
                    name="motivo-cancelamento-atendimento"
                    value={reason.code}
                    checked={cancelamentoMotivoCodigo === reason.code}
                    onChange={(event) => setCancelamentoMotivoCodigo(event.target.value)}
                    className="accent-red-500"
                  />
                  {reason.label}
                </label>
              ))}
            </fieldset>
            {cancelamentoMotivoCodigo === 'outro' ? (
              <textarea
                value={cancelamentoOutro}
                onChange={(event) => setCancelamentoOutro(event.target.value.slice(0, 160))}
                maxLength={160}
                rows={3}
                placeholder="Descreva brevemente o motivo"
                className="mt-3 w-full resize-none rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-950 outline-none placeholder:text-slate-500 focus:border-red-400/35"
              />
            ) : null}
            <p className="mt-3 text-xs leading-relaxed text-slate-600">
              O cancelamento não aplica penalidade automática de reputação. O registro poderá ser usado em análise futura de suporte.
            </p>
            <div className="mt-4 grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setCancelamentoAberto(false)}
                disabled={etapaProcessando === 'cancel'}
                className="min-h-11 rounded-xl border border-slate-200 bg-slate-50 text-sm font-black text-slate-700 hover:bg-slate-100 disabled:opacity-50"
              >
                Voltar
              </button>
              <button
                type="button"
                onClick={cancelarAtendimento}
                disabled={!cancelamentoValido || etapaProcessando === 'cancel'}
                className="min-h-11 rounded-xl bg-red-700 px-2 text-sm font-black text-white hover:bg-red-800 disabled:cursor-not-allowed disabled:opacity-45"
              >
                {etapaProcessando === 'cancel' ? 'Cancelando...' : 'Confirmar cancelamento'}
              </button>
            </div>
          </motion.div>
        </div>
      ) : null}

      <AvaliacaoAtendimentoModal
        pedido={avaliacaoAberta && pedido && !avaliacaoEfetiva ? { ...pedido, status: ATENDIMENTO_STATUS.FINALIZADO } : null}
        tone="light"
        nota={avaliacaoNota}
        comentario={avaliacaoComentario}
        salvando={salvandoAvaliacao}
        onNotaChange={setAvaliacaoNota}
        onComentarioChange={setAvaliacaoComentario}
        onEnviar={salvarAvaliacaoNoChat}
        onAgoraNao={() => setAvaliacaoAberta(false)}
      />

      {agradecimentoAvaliacao ? (
        <motion.div
          initial={reduzirMovimento ? false : { opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          className="fixed bottom-[max(1rem,env(safe-area-inset-bottom))] left-1/2 z-[100004] w-[calc(100%-2rem)] max-w-sm -translate-x-1/2 rounded-2xl border border-amber-300/25 bg-white px-4 py-3 text-center shadow-lg"
          role="status"
        >
          <div className="font-black text-amber-800">Obrigado pela avaliação!</div>
          <div className="mt-0.5 text-xs font-semibold text-slate-700">Ela já faz parte do histórico deste atendimento.</div>
        </motion.div>
      ) : null}
    </div>
  )
}
