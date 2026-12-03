import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { isChatNotificationFor, mergeNotificationFeed, notificationReadPatch, notificationTarget } from '../src/lib/notificationInbox.js'

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8')

const [
  centerSource,
  conversationsSource,
  noticesSource,
  mapSource,
  panelSource,
  feedSource,
  eventHostSource,
  clientHome,
  agendaSource,
  chatSource,
] = await Promise.all([
  read('../src/components/CorreCommunicationCenter.jsx'),
  read('../src/components/ListaConversas.jsx'),
  read('../src/components/CentralNotificacoes.jsx'),
  read('../src/components/Mapadinamico.jsx'),
  read('../src/components/CorrePainelPage.jsx'),
  read('../src/components/NotificationFeedProvider.jsx'),
  read('../src/components/EventNotificationHost.jsx'),
  read('../src/components/ClienteHome.jsx'),
  read('../src/components/AgendaProfissional.jsx'),
  read('../src/components/ChatMensagens.jsx'),
])

assert.match(centerSource, /initialTab = 'conversations'/, 'a central abre inicialmente em Conversas')
assert.match(centerSource, /role="tablist"/, 'abas possuem tablist acessível')
assert.match(centerSource, /role="tab"/, 'controles usam semântica de tab')
assert.match(centerSource, /role="tabpanel"/, 'conteúdo usa semântica de tabpanel')
assert.match(centerSource, /hidden=\{selectedTab !== 'conversations'\}/, 'Conversas permanece montada ao alternar abas')
assert.match(centerSource, /hidden=\{selectedTab !== 'notices'\}/, 'Avisos permanece montada para manter contadores em tempo real')
assert.match(centerSource, /label: 'Conversas'/, 'aba Conversas está disponível')
assert.match(centerSource, /label: 'Avisos'/, 'aba Avisos está disponível')
assert.match(centerSource, /compact: true/, 'a central ativa apenas a apresentação compacta')
assert.match(centerSource, /conversationCount \?\? localConversationCount/, 'contador de conversas não lidas alimenta a aba')
assert.match(centerSource, /feed\.unreadCount/, 'avisos e sino mostram o contador canônico')
assert.match(centerSource, /bg-white text-slate-950/, 'a central preserva a superfície clara aprovada')
assert.match(centerSource, /selectedTab === 'conversations' \|\| visited\.conversations/, 'abrir diretamente em Avisos não assina o índice de conversas')
assert.doesNotMatch(centerSource, /@\/lib\/firebase|firebaseDebug|onValue|update\(ref/, 'a central não altera a camada de dados')

assert.match(conversationsSource, /compact = false/, 'lista de conversas mantém o visual anterior por padrão')
assert.match(conversationsSource, /if \(compact\)/, 'lista possui apresentação compacta isolada')
assert.match(conversationsSource, /outroFotoURL/, 'linha compacta preserva foto ou avatar do participante')
assert.match(conversationsSource, /timeShort\(c\._timestampMs\)/, 'linha compacta apresenta o horário da interação')
assert.match(conversationsSource, /c\.unread/, 'linha compacta preserva o indicador de não lidas')
assert.match(conversationsSource, /onUnreadCountChange\?\.\(totalNaoLidas\)/, 'total não lido é reportado à central')
assert.match(conversationsSource, /onClick=\{\(\) => abrirConversa\(c\.pedidoId\)\}/, 'linha compacta preserva a abertura da conversa')
assert.match(conversationsSource, /set\(ref\(database, `conversas\/\$\{expectedUid\}\/\$\{pedidoId\}\/unread`\), false\)/, 'marcação de leitura existente foi preservada')
assert.match(conversationsSource, /Nenhuma conversa aqui/, 'estado vazio de Conversas é explícito')
assert.match(conversationsSource, /bg-white text-slate-950/, 'linhas de Conversas usam fundo claro e texto legível')

assert.match(noticesSource, /Não lidas/, 'lista oferece filtro de itens não lidos')
assert.match(noticesSource, /onClick=\{\(\) => openNotice\(item\)\}/, 'linha compacta preserva acesso ao conteúdo completo')
assert.match(noticesSource, /onClick=\{\(\) => void markRead\(\[item.id\]\)\}/, 'marcação individual de aviso foi preservada')
assert.match(noticesSource, /onClick=\{markAll\}/, 'marcação de todos os avisos exibidos')
assert.doesNotMatch(noticesSource, /onValue\(|from ['"]framer-motion/, 'avisos compactos usam o feed sem listeners ou animação extra')
assert.match(feedSource, /const offLegacy = subscribeRoot\('legacy', 'notificacoes'\)/, 'listener legado compartilhado')
assert.match(feedSource, /const offModern = subscribeRoot\('modern', 'notifications'\)/, 'listener moderno compartilhado')
assert.match(feedSource, /offLegacy\(\)[\s\S]*offModern\(\)/, 'troca de conta encerra os dois listeners')
assert.match(feedSource, /uid !== session\.user\.uid/, 'não marca como lida uma notificação da conta anterior')
assert.match(feedSource, /notificationReadPatch\(uid, fresh, serverTimestamp\(\)\)/, 'monta atualização por espelho com horário do servidor')
assert.match(feedSource, /update\(ref\(database\), patch\)/, 'um update atômico mantém os espelhos consistentes')
assert.match(eventHostSource, /markNotificationsRead\(uid, \[item\.id\]\)/, 'o aviso de evento reutiliza a escrita canônica')
assert.doesNotMatch(chatSource, /markMessageNotificationsRead/, 'o chat não reassina nem relê o feed a cada abertura')
for (const source of [noticesSource, mapSource, eventHostSource]) {
  assert.match(source, /useNotificationFeed\(/, 'consumidor reutiliza o feed')
  assert.doesNotMatch(source, /query\(ref\(database, `(?:notifications|notificacoes)\//, 'consumidor não reinstala uma assinatura do feed')
}
assert.match(noticesSource, /Nenhum aviso por aqui/, 'estado vazio de Avisos é explícito')
assert.match(noticesSource, /bg-white text-slate-950/, 'linhas de Avisos usam fundo claro e texto legível')

const bottomTabHandler = mapSource.slice(
  mapSource.indexOf('const onBottomTab = (id) =>'),
  mapSource.indexOf('const profileFabCount'),
)
assert.match(
  bottomTabHandler,
  /if \(id === 'inbox'\) \{\s*setCorreCommunicationTab\('conversations'\)\s*setTab\('inbox'\)/,
  'Chat na barra inferior abre inicialmente a aba Conversas',
)
assert.match(mapSource, /activeTab: correCommunicationTab/, 'central integrada ao inbox principal do modo Corre')
assert.match(mapSource, /initialTab: 'notices', onClose: fecharComunicacao/, 'sino Corre e Agenda abre Avisos sem trocar a tela anterior')
assert.match(mapSource, /clientePainelBaixo === 'notificacoes' \? 'notices' : 'conversations'/, 'Cliente abre a mesma central')
for (const source of [mapSource, clientHome, agendaSource]) {
  assert.match(source, /data-notification-bell/, 'cada sino abre a central pelo mesmo contrato')
  assert.match(source, /<NotificationBadge count=\{notificacoes/, 'cada sino mostra a mesma contagem')
}
assert.match(mapSource, /modoApp === 'corre' && tab !== 'inbox' && !openIA/, 'controle flutuante não cobre a central de comunicação')
assert.match(mapSource, /pb-\[var\(--bottom-bar-safe-space\)\]/, 'inbox reserva a área segura da barra inferior')

assert.match(panelSource, /<CorreCommunicationCenter/, 'rota dedicada do inbox também usa a central')
assert.match(panelSource, /tipo === 'agenda' \? \(\s*<button[^>]*data-notification-bell[\s\S]*NotificationBadge count=\{feed\.unreadCount\}/, 'Agenda dedicada expõe o sino no cabeçalho visível com o mesmo contador')
assert.match(panelSource, /initialTab=\{noticesOpen \? 'notices' : 'conversations'\}/, 'rota dedicada mantém Conversas como primeira aba')

const uid = 'test-user'
const legacy = [
  ['legacy-key', { id: 'shared', tipo: 'mensagem_chat', pedidoId: 'a', criadoEm: 40, lida: true }],
  ['message-original', { tipo: 'mensagem_chat', pedidoId: 'a', criadoEm: 40, mensagem: 'Olá' }],
]
const modern = [
  ['modern-key', { id: 'shared', tipo: 'nova_mensagem', conversaId: 'a', criadoEm: 40 }],
  ['message-other', { tipo: 'mensagem_chat', pedidoId: 'a', criadoEm: 41, mensagem: 'Olá' }],
  ['schedule', { eventId: 'schedule', tipo: 'agendamento_criado', privateRequestId: 'b', criadoEm: 50, toUid: uid }],
  ['unrelated', { eventId: 'unrelated', criadoEm: 51, toUid: 'other-user' }],
]
const items = mergeNotificationFeed(uid, legacy, modern)
assert.deepEqual(items.map(({ id }) => id), ['schedule', 'message-other', 'message-original', 'shared'])
assert.equal(items.filter(({ read }) => !read).length, 3)
assert.equal(items.find(({ id }) => id === 'shared').read, true)
assert.equal(items.filter((item) => isChatNotificationFor(item, 'a')).length, 3)
assert.deepEqual(mergeNotificationFeed('', legacy, modern), [])
assert.equal(mergeNotificationFeed('other-user', [], modern).some(({ id }) => id === 'schedule'), false)
assert.equal(mergeNotificationFeed(uid, legacy, [...modern, ['after', { createdAt: 99 }]])[0].id, 'after')

const chosen = items.filter(({ read }) => !read)
const patch = notificationReadPatch(uid, chosen, { '.sv': 'timestamp' })
assert.equal(Object.keys(patch).length, 12)
assert.equal(patch['notifications/test-user/schedule/read'], true)
assert.deepEqual(patch['notificacoes/test-user/message-original/lidaEm'], { '.sv': 'timestamp' })
assert.ok(Object.keys(patch).every((path) => path.split('/')[1] === uid))
assert.deepEqual(notificationReadPatch('../invalid', chosen, 0), {})
const mirroredUnread = mergeNotificationFeed(uid, [['old', { eventId: 'mirrored' }]], [['new', { eventId: 'mirrored' }]])
assert.equal(Object.keys(notificationReadPatch(uid, mirroredUnread, 100)).length, 8)
assert.deepEqual(notificationTarget({ tipo: 'nova_mensagem', conversaId: 'a' }), { screen: 'chat', id: 'a' })
assert.deepEqual(notificationTarget({ tipo: 'agendamento_criado', privateRequestId: 'b' }), { screen: 'agenda', id: 'b' })
assert.deepEqual(notificationTarget({ tipo: 'pedido_direto_criado', privateRequestId: 'c' }), { screen: 'privateRequestDetails', id: 'c' })
assert.deepEqual(notificationTarget({ tipo: 'corre_aceito', pedidoId: 'd', action: { screen: 'pedido' } }), { screen: 'pedido', id: 'd' })
assert.deepEqual(notificationTarget({ tipo: 'avaliacao_recebida', pedidoId: 'e' }), { screen: 'professionalReviews', id: 'e' })
assert.deepEqual(notificationTarget({ subscriptionKind: 'client', action: { screen: 'notifications', id: 'client' } }), { screen: 'subscriptions', id: '' })
assert.equal(notificationTarget({ url: 'https://example.invalid', pedidoId: '../other' }), null)

console.log('PASS: central de comunicação preserva destinos, não lidas, troca de conta e listeners existentes.')
