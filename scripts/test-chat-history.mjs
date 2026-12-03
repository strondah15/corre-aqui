import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  appendOlderChatHistory, CHAT_LIVE_PAGE_SIZE, CHAT_RENDER_LIMIT, chatHistoryPageRequest,
  chatHistoryRecords, emptyChatHistorySource, updateLiveChatHistory,
} from '../src/lib/chatHistory.js'
import { normalizeAndMergeChatMessages } from '../src/lib/chatMessageCompatibility.js'

const rows = (start, count) => Array.from({ length: count }, (_, index) => {
  const position = start + index
  return ['msg-' + String(position).padStart(5, '0'), { texto: 'mensagem', hora: 1_700_000_000_000 + position }]
})
const sourceAt = (start) => updateLiveChatHistory(emptyChatHistorySource(), rows(start, CHAT_LIVE_PAGE_SIZE))

test('cada fonte usa o cursor exclusivo do registro mais antigo, sem repetir o registro de fronteira', () => {
  const recent = sourceAt(80)
  const request = chatHistoryPageRequest(recent)
  assert.deepEqual(request, { before: 'msg-00080', limit: CHAT_LIVE_PAGE_SIZE })
  const older = appendOlderChatHistory(recent, request, rows(56, CHAT_LIVE_PAGE_SIZE))
  assert.deepEqual(chatHistoryPageRequest(older), { before: 'msg-00056', limit: CHAT_LIVE_PAGE_SIZE })
  assert.deepEqual([...older.older, ...older.live], rows(56, 48))
  const emptyPage = appendOlderChatHistory(older, chatHistoryPageRequest(older), [])
  assert.equal(chatHistoryPageRequest(emptyPage), null)
})

test('100 atualizações do chat preservam continuidade e limitam a retenção por fonte', () => {
  let source = sourceAt(80)
  source = appendOlderChatHistory(source, chatHistoryPageRequest(source), rows(56, CHAT_LIVE_PAGE_SIZE))
  const pending = chatHistoryPageRequest(source)
  source = updateLiveChatHistory(source, rows(81, CHAT_LIVE_PAGE_SIZE))
  source = appendOlderChatHistory(source, pending, rows(32, CHAT_LIVE_PAGE_SIZE))
  assert.deepEqual([...source.older, ...source.live], rows(32, 73))
  for (let start = 82; start <= 181; start++) {
    source = updateLiveChatHistory(source, rows(start, CHAT_LIVE_PAGE_SIZE))
    assert.ok(source.older.length + source.live.length <= CHAT_RENDER_LIMIT / 2)
  }
  const retained = [...source.older, ...source.live]
  assert.deepEqual(retained, rows(105, 100))
  assert.equal(chatHistoryPageRequest(source), null)
})

test('página atrasada após reconexão com lacuna não sobrescreve o histórico atual', () => {
  const source = sourceAt(80)
  const request = chatHistoryPageRequest(source)
  const replaced = updateLiveChatHistory(source, rows(150, CHAT_LIVE_PAGE_SIZE))
  assert.equal(appendOlderChatHistory(replaced, request, rows(56, CHAT_LIVE_PAGE_SIZE)), replaced)
  assert.deepEqual(chatHistoryPageRequest(replaced), { before: 'msg-00150', limit: CHAT_LIVE_PAGE_SIZE })
  assert.deepEqual(chatHistoryRecords({ forEach: (read) => read({ key: '9', val: () => ({ texto: 'ordem do Firebase' }) }) }),
    [['9', { texto: 'ordem do Firebase' }]])
})

test('histórico carregado conserva as mídias mais próximas e limita bytes retidos', () => {
  const recent = sourceAt(80)
  const newPage = rows(56, 24).map(([id, record]) => [id, { ...record, anexo: { url: 'A'.repeat(1_200_000) } }])
  const loaded = appendOlderChatHistory(recent, chatHistoryPageRequest(recent), newPage)
  assert.deepEqual(loaded.older.map(([id]) => id), newPage.slice(-6).map(([id]) => id))
  assert.equal(loaded.hasOlder, true)
  assert.equal(chatHistoryPageRequest(loaded), null)
})

test('a mesclagem preserva precedência canônica e ordenação nas páginas antigas', () => {
  const canonical = Object.fromEntries(rows(1, 48))
  const legacy = Object.fromEntries(rows(0, 48).map(([key, message]) => [key, { ...message, texto: 'legada' }]))
  const merged = normalizeAndMergeChatMessages(canonical, legacy, CHAT_RENDER_LIMIT)
  assert.equal(merged.length, 49)
  assert.equal(merged[0].texto, 'legada')
  assert.equal(merged[1].texto, 'mensagem')
  assert.equal(merged.at(-1).id, 'msg-00048')
})
