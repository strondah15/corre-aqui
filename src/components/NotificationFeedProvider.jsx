'use client'

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { onAuthStateChanged } from 'firebase/auth'
import { auth, database } from '@/lib/firebase'
import { limitToLast, onValue, query, ref, serverTimestamp, set, update } from '@/lib/firebaseDebug'
import { trustedNotificationId } from '@/lib/notificationPolicy'
import { isChatNotificationFor, mergeNotificationFeed, notificationReadPatch } from '@/lib/notificationInbox'
import {
  createNotificationAudio,
  createNotificationSoundSession,
  NOTIFICATION_SOUND_URL,
  resolveNotificationSoundPreferences,
} from '@/lib/notificationSound'

const FEED_LIMIT = 80
const emptyEntries = Object.freeze([])
const emptyFeed = Object.freeze({
  uid: '', legacy: emptyEntries, modern: emptyEntries, items: emptyEntries, unreadCount: 0,
  legacyStatus: 'loading', modernStatus: 'loading', preferences: null,
})
const FeedContext = createContext(null)
const ActionsContext = createContext(null)
const emptyActions = {
  changeSound: async () => false, previewSound: async () => false,
  observeOpenOrders: () => {}, isActiveChat: () => false,
  changeChatEffects: async () => false, observeChatMessages: () => {},
  markNotificationsRead: async () => false,
  beginChatCapture: () => ({ ready: Promise.resolve(), release: () => {} }), playChatEffect: () => {},
}

function currentChatId() {
  return /^\/chat\/([A-Za-z0-9_-]+)\/?$/.exec(window.location.pathname)?.[1] || ''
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

  const markNotificationsRead = useCallback(async (uid, itemIds) => {
    const session = runtimeRef.current
    if (!session?.isCurrent() || uid !== session.user.uid) return false
    const ids = new Set(itemIds)
    const items = session.items.filter((item) => ids.has(item.id) && !item.read)
    const pending = items.map((item) => session.pendingReads.get(item.id)).filter(Boolean)
    const fresh = items.filter((item) => !session.pendingReads.has(item.id))
    const patch = notificationReadPatch(uid, fresh, serverTimestamp())
    if (Object.keys(patch).length) {
      const write = update(ref(database), patch).then(() => true, () => false)
      for (const item of fresh) session.pendingReads.set(item.id, write)
      pending.push(write)
      void write.then(() => fresh.forEach((item) => session.pendingReads.delete(item.id)))
    }
    return (await Promise.all(pending)).every(Boolean) && session.isCurrent()
  }, [])

  useEffect(() => onAuthStateChanged(auth, setUser), [])
  useEffect(() => {
    const updateChat = (event) => {
      const id = String(event.detail?.pedidoId || '')
      if (event.detail?.active === false && mentionsChat.current !== id) return
      mentionsChat.current = event.detail?.active === false ? '' : id
      runtimeRef.current?.sound.setActiveChat(mentionsChat.current || currentChatId())
      runtimeRef.current?.markOpenChatRead()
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
    let activeChat = ''
    let attempted = new Set()
    const session = { user, isCurrent, sound, items: emptyEntries, pendingReads: new Map(), markOpenChatRead }
    runtimeRef.current = session
    sound.setActiveChat(mentionsChat.current || currentChatId())

    function markOpenChatRead() {
      if (!isCurrent()) return
      const chatId = mentionsChat.current || currentChatId()
      if (chatId !== activeChat) {
        activeChat = chatId
        attempted = new Set()
      }
      const ids = session.items.filter((item) => !item.read && !attempted.has(item.id) && isChatNotificationFor(item, chatId))
        .map((item) => item.id)
      if (!ids.length) return
      ids.forEach((id) => attempted.add(id))
      void markNotificationsRead(uid, ids)
    }

    function updateRoot(key, status, entries) {
      if (!isCurrent()) return
      feed = { ...feed, [key]: entries, [`${key}Status`]: status }
      session.items = mergeNotificationFeed(uid, feed.legacy, feed.modern)
      feed.items = session.items
      feed.unreadCount = feed.items.filter((item) => !item.read).length
      setSnapshot(feed)
      if (feed.legacyStatus === 'loading' || feed.modernStatus === 'loading') return
      sound.setActiveChat(mentionsChat.current || currentChatId())
      sound.observe('notifications', [...feed.legacy, ...feed.modern].map(([id, notification]) => ({ id, notification })))
      markOpenChatRead()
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
  }, [markNotificationsRead, user])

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
    changeChatEffects, beginChatCapture, playChatEffect, observeChatMessages, markNotificationsRead,
  }), [changeSound, isActiveChat, observeOpenOrders, previewSound, changeChatEffects, beginChatCapture, playChatEffect, observeChatMessages, markNotificationsRead])

  const feed = user && snapshot.user === user && auth.currentUser === user ? snapshot : emptyFeed
  const badgeCount = feed.preferences?.enabled === false ? 0 : feed.unreadCount
  useEffect(() => {
    if (badgeCount) navigator.setAppBadge?.(badgeCount)?.catch(() => {})
    else navigator.clearAppBadge?.()?.catch(() => {})
  }, [badgeCount])

  return <ActionsContext.Provider value={actions}>
    <FeedContext.Provider value={feed}>{children}</FeedContext.Provider>
  </ActionsContext.Provider>
}
