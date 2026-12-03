'use client'

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { onAuthStateChanged } from 'firebase/auth'
import { auth, database } from '@/lib/firebase'
import { limitToLast, onValue, query, ref, set } from '@/lib/firebaseDebug'
import { trustedNotificationId } from '@/lib/notificationPolicy'
import {
  createNotificationAudio,
  createNotificationSoundSession,
  NOTIFICATION_SOUND_URL,
  resolveNotificationSoundPreferences,
} from '@/lib/notificationSound'

const FEED_LIMIT = 80
const emptyEntries = Object.freeze([])
const emptyFeed = Object.freeze({
  uid: '', legacy: emptyEntries, modern: emptyEntries,
  legacyStatus: 'loading', modernStatus: 'loading', preferences: null,
})
const FeedContext = createContext(null)
const ActionsContext = createContext(null)
const emptyActions = {
  changeSound: async () => false, previewSound: async () => false,
  observeOpenOrders: () => {}, isActiveChat: () => false,
  changeChatEffects: async () => false, observeChatMessages: () => {},
  beginChatCapture: () => ({ ready: Promise.resolve(), release: () => {} }), playChatEffect: () => {},
}

function currentChatId() {
  return /^\/chat\/([A-Za-z0-9_-]+)\/?$/.exec(window.location.pathname)?.[1] || ''
}

export function notificationFeedWindow(entries, limit) {
  return Object.fromEntries(entries.slice(-limit))
}

export function useNotificationFeed(expectedUid) {
  const feed = useContext(FeedContext) || emptyFeed
  const actions = useNotificationActions()
  return { ...actions, feed: expectedUid !== undefined && expectedUid !== feed.uid ? emptyFeed : feed }
}

export function useNotificationActions() {
  return useContext(ActionsContext) || emptyActions
}

export default function NotificationFeedProvider({ children }) {
  const [user, setUser] = useState(null)
  const [snapshot, setSnapshot] = useState(emptyFeed)
  const runtimeRef = useRef(null)
  const mentionsChat = useRef('')

  useEffect(() => onAuthStateChanged(auth, setUser), [])
  useEffect(() => {
    const updateChat = (event) => {
      const id = String(event.detail?.pedidoId || '')
      if (event.detail?.active === false && mentionsChat.current !== id) return
      mentionsChat.current = event.detail?.active === false ? '' : id
      runtimeRef.current?.sound.setActiveChat(mentionsChat.current || currentChatId())
    }
    window.addEventListener('correaqui:active-chat', updateChat)
    return () => window.removeEventListener('correaqui:active-chat', updateChat)
  }, [])

  useEffect(() => {
    if (!user?.uid) return undefined
    const uid = user.uid
    let active = true
    let feed = { ...emptyFeed, user, uid }
    const isCurrent = () => active && auth.currentUser === user
    const audio = createNotificationAudio({
      createContext: () => {
        const AudioContext = window.AudioContext || window.webkitAudioContext
        return AudioContext ? new AudioContext() : null
      },
      fetchAudio: async (signal) => {
        const response = await fetch(NOTIFICATION_SOUND_URL, { signal })
        if (!response.ok) throw new Error('notification_sound_unavailable')
        return response.arrayBuffer()
      },
    })
    const sound = createNotificationSoundSession({
      uid, audio, isCurrent,
      isVisible: () => document.visibilityState === 'visible',
      storage: {
        getItem: (key) => window.localStorage.getItem(key),
        setItem: (key, value) => window.localStorage.setItem(key, value),
      },
      locks: navigator.locks,
    })
    runtimeRef.current = { user, isCurrent, sound }
    sound.setActiveChat(mentionsChat.current || currentChatId())

    function updateRoot(key, status, entries) {
      if (!isCurrent()) return
      feed = { ...feed, [key]: entries, [`${key}Status`]: status }
      setSnapshot(feed)
      if (feed.legacyStatus === 'loading' || feed.modernStatus === 'loading') return
      sound.setActiveChat(mentionsChat.current || currentChatId())
      sound.observe('notifications', [...feed.legacy, ...feed.modern].map(([id, notification]) => ({ id, notification })))
    }

    function subscribeRoot(key, root) {
      return onValue(
        query(ref(database, `${root}/${uid}`), limitToLast(FEED_LIMIT)),
        (snapshotValue) => {
          const entries = []
          snapshotValue.forEach((child) => { entries.push([child.key, child.val()]) })
          updateRoot(key, 'ready', entries)
        },
        () => updateRoot(key, 'error', emptyEntries),
      )
    }

    const offLegacy = subscribeRoot('legacy', 'notificacoes')
    const offModern = subscribeRoot('modern', 'notifications')
    const offPreferences = onValue(ref(database, `users/${uid}`), (account) => {
      if (!isCurrent()) return
      const preferences = resolveNotificationSoundPreferences(account.val() || {})
      if (JSON.stringify(preferences) === JSON.stringify(feed.preferences)) return
      feed = { ...feed, preferences }
      sound.applyPreferences(preferences)
      setSnapshot(feed)
    }, () => {
      if (!isCurrent()) return
      sound.applyPreferences(null)
      feed = { ...feed, preferences: null }
      setSnapshot(feed)
    })

    const prepare = (event) => {
      if (!navigator.userActivation || navigator.userActivation.isActive) sound.prepareFromInteraction(event)
    }
    document.addEventListener('pointerup', prepare, true)
    document.addEventListener('keydown', prepare, true)
    document.addEventListener('visibilitychange', sound.visibilityChanged)
    return () => {
      active = false
      runtimeRef.current = null
      offLegacy()
      offModern()
      offPreferences()
      document.removeEventListener('pointerup', prepare, true)
      document.removeEventListener('keydown', prepare, true)
      document.removeEventListener('visibilitychange', sound.visibilityChanged)
      sound.dispose()
    }
  }, [user])

  const changeAudioPreference = useCallback(async (field, enabled, expectedUid) => {
    const session = runtimeRef.current
    if (!session?.isCurrent() || (expectedUid && session.user.uid !== expectedUid)) return false
    try {
      await set(ref(database, `users/${session.user.uid}/settings/ui/${field}`), enabled === true)
      return session.isCurrent()
    } catch {
      return false
    }
  }, [])

  const changeSound = useCallback((enabled, uid) => changeAudioPreference('notificationSoundEnabled', enabled, uid), [changeAudioPreference])
  const changeChatEffects = useCallback((uid, enabled) => changeAudioPreference('chatEffectsEnabled', enabled, uid), [changeAudioPreference])
  const previewSound = useCallback(async () => runtimeRef.current?.sound.preview() ?? false, [])
  const isActiveChat = useCallback((id) => Boolean(id && (mentionsChat.current || currentChatId()) === id), [])
  const beginChatCapture = useCallback((uid) => {
    const session = runtimeRef.current
    return session?.isCurrent() && session.user.uid === uid ? session.sound.beginChatCapture() : null
  }, [])
  const playChatEffect = useCallback((uid, name) => {
    const session = runtimeRef.current
    if (session?.isCurrent() && session.user.uid === uid) session.sound.playChatEffect(name)
  }, [])
  const observeChatMessages = useCallback((uid, chatId, counterpart, messages) => {
    const session = runtimeRef.current
    if (!session?.isCurrent() || session.user.uid !== uid) return
    const scope = `chat:${chatId}`
    if (!messages) { session.sound.resetScope(scope); return }
    if (!counterpart || !isActiveChat(chatId)) return
    session.sound.setActiveChat(chatId)
    session.sound.observe(scope, messages.filter((msg) => msg.renderKind === 'message' && msg.userId === counterpart).map((msg) => ({
      id: trustedNotificationId({ type: 'nova_mensagem', sourceId: chatId, toUid: uid, messageId: msg.id }),
      notification: { tipo: 'nova_mensagem', conversaId: chatId, fromUid: counterpart, toUid: uid, criadoEm: msg.timestampMs },
    })), true)
  }, [isActiveChat])
  const observeOpenOrders = useCallback((uid, orders, eligibleIds) => {
    const session = runtimeRef.current
    if (!session?.isCurrent() || session.user.uid !== uid) return
    if (!orders) {
      session.sound.resetScope('openOrders')
      return
    }
    session.sound.observe('openOrders', orders.map((order) => ({
      id: order.id,
      eligible: eligibleIds.has(order.id),
      notification: {
        tipo: 'novo_pedido', pedidoId: order.id,
        fromUid: order.criador?.id, criadoEm: order.criadoEm,
      },
    })))
  }, [])

  const actions = useMemo(() => ({
    changeSound, previewSound, isActiveChat, observeOpenOrders,
    changeChatEffects, beginChatCapture, playChatEffect, observeChatMessages,
  }), [changeSound, isActiveChat, observeOpenOrders, previewSound, changeChatEffects, beginChatCapture, playChatEffect, observeChatMessages])

  const feed = user && snapshot.user === user && auth.currentUser === user ? snapshot : emptyFeed
  return <ActionsContext.Provider value={actions}>
    <FeedContext.Provider value={feed}>{children}</FeedContext.Provider>
  </ActionsContext.Provider>
}
