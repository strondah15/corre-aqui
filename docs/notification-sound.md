# Identidade sonora das notificações

O MP3 local tem 11.948 bytes e o mesmo SHA-256 do arquivo aprovado. O app carrega e decodifica o áudio quando recebe uma interação válida em primeiro plano. Um único contexto de áudio toca um aviso por vez e mantém um intervalo mínimo de dois segundos entre avisos automáticos. Eventos que chegam durante uma rajada são consumidos sem criar fila de reprodução.

O layout compartilha uma assinatura por coleção privada de notificações. A Central, o contador e o cartão de aviso usam essas mesmas leituras. O primeiro snapshot serve de referência para descartar o histórico. O som respeita categoria, leitura, autoria, sessão e conversa aberta. Quando Web Locks e armazenamento local estão disponíveis, abas da mesma origem compartilham a deduplicação. A troca de conta encerra o contexto de áudio e remove as assinaturas da sessão anterior.

Novos pedidos usam a lista de pedidos disponíveis do modo Corre e seus filtros atuais. O backend grava propostas e aceites confirmados na coleção privada de avisos com um ID determinístico. O FCM continua cuidando dos avisos nativos já existentes. A preferência **Som das notificações** é salva por conta. **Ouvir som** é uma reprodução local solicitada pelo usuário.

## Comportamento por ambiente

| Cenário | Comportamento |
| --- | --- |
| Chrome Android ou desktop, página visível | O MP3 pode tocar para eventos novos depois de uma interação válida e com a configuração de som ativa. A opção **Ouvir som** permite testar a reprodução diretamente. |
| Aba oculta, minimizada ou PWA em segundo plano | A página interrompe a reprodução personalizada. Para eventos entregues pelo FCM, o Service Worker delega o aviso nativo ao navegador. |
| App fechado ou tela bloqueada | Um push elegível pode aparecer no sistema, conforme a permissão do site, o registro do dispositivo, o navegador e o Android. A reprodução do MP3 depende de uma página ativa. |
| PWA instalado em primeiro plano | Usa o mesmo MP3 e os mesmos controles da versão aberta no navegador. |
| Silencioso e Não Perturbe | O Android e o desktop controlam os avisos do sistema. O áudio em primeiro plano segue as configurações de mídia do dispositivo. A preferência do app controla a reprodução automática do MP3. |

A política de autoplay do Chrome aplica-se ao Web Audio. O Web Notifications delega o áudio nativo ao sistema e oferece a opção `silent` para solicitar um aviso silencioso. A entrega do FCM varia entre primeiro e segundo plano. [Autoplay no Chrome](https://developer.chrome.com/blog/autoplay/) · [Web Notifications](https://notifications.spec.whatwg.org/#dictdef-notificationoptions) · [Recepção FCM em apps Web](https://firebase.google.com/docs/cloud-messaging/web/receive-messages) · [Preferências de notificações e Não Perturbe no Android](https://support.google.com/android/answer/9079661).

## Homologação em aparelho

1. No Chrome Android, abra o Preview com duas contas de teste em dispositivos ou perfis diferentes.
2. Em **Configurações → Notificações**, use **Ouvir som**. Verifique o áudio com o volume de mídia ajustado.
3. Com o app aberto, envie uma mensagem da outra conta e faça uma proposta. Confira um aviso sonoro por evento e repita com o som desativado.
4. Repita um push existente em segundo plano, com a tela bloqueada e com o PWA instalado. Confira o alerta escolhido pelo sistema com o modo silencioso e o Não Perturbe ligados e desligados.
