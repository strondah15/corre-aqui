export const CHAT_LIVE_PAGE_SIZE = 24
const CHAT_HISTORY_SOURCE_LIMIT = 100
const CHAT_HISTORY_ATTACHMENT_LIMIT = 8 * 1024 * 1024
export const CHAT_RENDER_LIMIT = CHAT_HISTORY_SOURCE_LIMIT * 2

export function emptyChatHistorySource() {
  return { live: [], older: [], hasOlder: false, limited: false, ready: false, error: false }
}

export function chatHistoryRecords(snapshot) {
  const records = []
  snapshot.forEach((child) => { records.push([child.key, child.val()]) })
  return records
}

function retainChatHistory(rows, maxOlder) {
  let index = rows.length
  let media = 0
  while (index > 0 && rows.length - index < maxOlder) {
    const message = rows[index - 1][1]
    const attached = message?.anexo ?? message?.attachment ?? message?.arquivo
    const url = typeof attached === 'string' ? attached : attached?.url
    media += (typeof url === 'string' ? url.length : 0)
      + (typeof message?.audio === 'string' ? message.audio.length : 0)
    if (media > CHAT_HISTORY_ATTACHMENT_LIMIT) break
    index--
  }
  return { older: rows.slice(index), limited: index > 0 }
}

export function updateLiveChatHistory(source, live) {
  const overlap = live.length === CHAT_LIVE_PAGE_SIZE
    ? source.live.findIndex(([id]) => id === live[0][0])
    : -1
  const rows = overlap >= 0 ? [...source.older, ...source.live.slice(0, overlap)] : []
  const { older, limited } = retainChatHistory(rows, CHAT_HISTORY_SOURCE_LIMIT - live.length)
  return {
    live,
    older,
    hasOlder: overlap >= 0 ? source.hasOlder || limited : live.length === CHAT_LIVE_PAGE_SIZE,
    limited: limited || (overlap >= 0 && source.limited),
    ready: true,
    error: false,
  }
}

export function chatHistoryPageRequest(source) {
  const limit = Math.min(CHAT_LIVE_PAGE_SIZE, CHAT_HISTORY_SOURCE_LIMIT - source.live.length - source.older.length)
  const before = (source.older[0] || source.live[0])?.[0]
  return source.hasOlder && !source.limited && before && limit > 0 ? { before, limit } : null
}

export function appendOlderChatHistory(source, request, rows) {
  if (chatHistoryPageRequest(source)?.before !== request.before) return source
  const { older, limited } = retainChatHistory([...rows, ...source.older], CHAT_HISTORY_SOURCE_LIMIT - source.live.length)
  return {
    ...source,
    older,
    limited,
    hasOlder: rows.length === request.limit || limited,
  }
}
