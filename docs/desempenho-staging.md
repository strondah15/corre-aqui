# Desempenho e fluidez no Staging

## Mudanças e evidências

| Área | Causa observada | Mudança |
| --- | --- | --- |
| Navegação autenticada | O guard de cada rota remontava a inicialização de sessão, relia o perfil e recriava a presença. A seleção de modo também lia perfil privado e público antes de precisar deles. | Um guard no layout permanece montado ao navegar entre rotas protegidas. Na seleção de modo, as leituras do perfil de trabalho acontecem ao escolher Corre. O primeiro login conserva a vinheta e o fluxo de sincronização. |
| Histórico e estado | Links de termos, privacidade e segurança criavam novos documentos. A volta do chat podia recriar a rota da lista. | Links internos usam App Router com prefetch desligado. O botão Voltar usa a entrada anterior verificada na mesma origem quando disponível. A lista guarda a intenção de retorno com UID e validade de dez minutos. |
| Busca | Fechar e reabrir a lista descartava a página carregada e repetia a consulta. | A sessão guarda filtros, referência e páginas recentes em memória. Resultados de apresentação têm TTL de 20 s, limite de 120 itens por entrada e expiração no fim da sessão. Mudança de escopo cancela a requisição anterior. |
| Firebase e notificações | Reiniciar o guard reiniciava o listener de conexão da presença. O registro PWA acessava uma referência inexistente na troca de sessão. O perfil legado podia disparar nova normalização a partir de um snapshot otimista. | A presença mantém um listener de conexão no guard persistente. Chat e registro PWA consomem ações em contexto estável. A correção do perfil usa confirmação de servidor e deduplica a mesma tentativa. As duas assinaturas do chat passaram de 80 para 24 registros iniciais cada. |
| Conversas e áudio | Carregar histórico e decodificar as ondas antes de ouvir ocupava rede, memória e a thread principal. | Histórico paginado com âncora de rolagem, mídia carregada sob demanda e ondas analisadas na reprodução ou busca. O histórico retido usa limites por fonte e sinaliza quando atinge o teto da abertura. |
| Leaflet e rotas | Atualizações do painel reposicionavam a câmera. A mesma rota pedia a geometria completa a cada abertura. | Câmera e cache de até oito rotas por sessão, chamadas simultâneas deduplicadas e canceladas quando o último consumidor sai. O modal libera os recursos do mapa ao fechar. Prefetch ocioso da lista passou de até 12 para três destinos por rodada e respeita economia de dados. |
| Imagens e bundles | Fundo e imagens de marca pesados eram entregues diretamente como PNG. Mapa e editor de perfil eram baixados ao abrir a seleção de modo. | WebP pré-gerado, com dimensões originais. A marca, o pin e o corredor têm pixels visíveis idênticos. Mapa e perfil são carregados sob demanda com skeleton. |
| Rede e PWA | O service worker devolvia a página inicial em falhas de navegação. | A navegação usa rede com fallback HTML público e uma ação de tentar novamente. O cache do worker trata somente a lista de arquivos estáticos. A busca oferece nova tentativa após reconexão. |

As mudanças atuam na apresentação e no ciclo de vida. Aceite, autorização, identidade e operações financeiras continuam sendo verificados no backend. O índice nacional permanece inativo no Spark.

### Medições isoladas

| Medição | Antes | Depois |
| --- | ---: | ---: |
| Fundo da abertura | 1.998.178 bytes | 173.360 bytes |
| Logo, pin e corredor da abertura | 1.307.802 bytes | 405.608 bytes |
| Carga inicial de chat no conjunto sintético | 160 registros e 2.825.506 bytes JSON | 48 registros e 707.882 bytes JSON |
| p95 de parse e mesclagem do chat em Node | 7,96 ms | 1,67 ms |
| Rota OSRM de exemplo | 5.665 bytes JSON e 229 pontos | 777 bytes JSON e 16 pontos |

O chat usou 500 registros fictícios por fonte, com anexo bruto de 64 KiB a cada cinco registros e 40 repetições do parse. A consulta de rota usou coordenadas públicas de exemplo. A distância e o tempo retornados pelo OSRM foram iguais. O teste local abriu a mesma rota 100 vezes dentro da validade do cache e registrou uma consulta simulada. Esses bytes representam o JSON, excluindo os custos do protocolo. [Opções de resposta do OSRM](https://project-osrm.org/docs/v5.24.0/api/)

### Chrome em laboratório

Comparamos o commit `5761d89` com o candidato usando o mesmo viewport de 390 × 844, CPU 4× mais lenta e rede fria de 150 ms de RTT, 1,6 Mbps de download e 750 kbps de upload. O teste aquecido fez 100 transições entre login, termos e privacidade em loopback. Após o ajuste de carregamento das entradas autenticadas, repetimos a abertura pública a frio e dez transições com zero recarregamentos e zero erros.

| Medição | Antes | Depois |
| --- | ---: | ---: |
| Transferência na abertura de `/` | 3,97 MB | 1,13 MB |
| JavaScript na abertura de `/` | 476 KB | 370 KB |
| LCP na abertura de `/` | 7,27 s | 1,79 s |
| LCP de `/login` | 1,55 s | 1,62 s |
| CLS de `/login` | 0,33 | 0 |
| Recargas completas nas 100 transições | 100 | 0 |
| Tempo p95 nas transições | 714 ms | 216 ms |
| Transferência nas transições | 381 KB | 117 KB |
| Heap JavaScript após coleta de lixo e estresse | 11,96 MB | 7,21 MB |
| Listeners do DOM após o estresse | 1.945 | 643 |

Os listeners do DOM são medidos pelo Chrome. A fixture autenticada contou separadamente oito assinaturas lógicas do Firebase em Cliente e nove no Corre em ambas as versões, com duas leituras explícitas por abertura direta. Ela substitui o transporte do Firebase em loopback. Os endpoints que precisam verificar uma credencial real responderam com erro de autenticação ou configuração, como previsto no ensaio. A fixture confirmou a renderização de Cliente e Corre e a correção da exceção de notificações. Nas entradas diretas, a transferência caiu de 3,35 MB para 974 KB em Cliente e de 3,24 MB para 862 KB em Corre. O LCP ficou em 8,06 s e 7,94 s, ante 7,19 s e 7,28 s na referência. Antecipar o mapa reduziu o LCP da primeira tentativa de otimização, que tinha sido de 9,00 s e 8,21 s. O início autenticado continua prioritário para investigação no Android. Os números do Chrome descrevem cenários locais com dados fictícios e janela de medição controlada.

## Segunda etapa do carregamento autenticado

O LCP nas duas rotas é a imagem de fundo `/cliente-home-map-bg-v3.webp` na área principal do painel. Mantivemos o mesmo elemento, arquivo e tamanho renderizado.

Na referência, o navegador só iniciou a consulta `accounts:lookup` depois de baixar e avaliar o JavaScript inicial. A confirmação de sessão ainda aguardava a leitura do perfil e uma gravação de presença redundante para liberar o painel. Em Cliente, o código de `ClienteHome` começava a baixar depois dessa espera. O Leaflet já era carregado sob demanda, mas seu CSS chegava junto dos estilos globais.

- A confirmação do usuário pelo SDK agora libera o painel sem esperar a sincronização do perfil. A sincronização verifica a identidade atual, e a seleção de modo continua sendo a autoridade sobre o modo escolhido. A publicação de presença permanece no ciclo autenticado, com a atualização específica do painel quando aplicável.
- As entradas diretas em `/cliente` e `/corre` mostram o estado de restauração da sessão enquanto aguardam o SDK. A vinheta inicial continua na raiz. A imagem do painel começa a baixar em paralelo com os demais recursos.
- O código de `ClienteHome` chega com a rota direta de Cliente. Os outros pontos de entrada mantêm o carregamento sob demanda. Os mapas baixam seu CSS ao abrir, com as mesmas regras de estilo. As fontes Geist sem uso saíram da folha inicial.

O ensaio usa Chrome com viewport de 390 × 844, CPU 4×, RTT de 150 ms, download de 1,6 Mbps e upload de 750 kbps. O transporte Firebase recebe dados fictícios via loopback e o navegador bloqueia o tráfego externo. A chamada de autenticação medida tem resposta sintética. O teste indica quando a consulta começou e não mede latência do Firebase real. As APIs que exigem credenciais reais falham como esperado nesse cenário.

| Medição a frio | Cliente antes | Cliente depois | Corre antes | Corre depois |
| --- | ---: | ---: | ---: | ---: |
| LCP publicado na primeira etapa | 8,06 s | 5,13 s | 7,94 s | 4,86 s |
| LCP no trace instrumentado | 8,41 s | 5,13 s | 7,77 s | 4,86 s |
| Painel renderizado | 7,80 s | 4,60 s | 6,76 s | 4,66 s |
| Resultado da lista essencial exibido | 8,50 s | 5,80 s | 7,86 s | 4,98 s |
| Toque até foco da busca ou seleção da categoria | 172 ms | 269 ms | 131 ms | 119 ms |
| Tempo em tarefas longas na janela do ensaio | 2,42 s | 2,23 s | 1,05 s | 0,98 s |
| Transferência HTTP | 972.713 B | 800.255 B | 860.573 B | 686.176 B |
| Leituras, assinaturas e escritas na fixture RTDB | 2 / 8 / 10 | 2 / 8 / 9 | 2 / 9 / 13 | 2 / 9 / 12 |

O trace instrumentado repetiu o commit de referência `4db7935` com o mesmo perfil de rede e CPU. O LCP e a duração das tarefas longas variaram entre execuções. Em uma segunda medição do build final, o LCP ficou em 5,07 s e 4,87 s. O início de `accounts:lookup` passou de aproximadamente 5,0 s para 3,8 s em Cliente e de 4,1 s para 3,5 s em Corre. A meta de 2,5 s segue em aberto.

A lista essencial exibiu o resultado vazio da fixture. O teste de toque fechou a introdução do Assistente quando ela estava à frente do controle. A busca de Cliente respondeu ao toque, com tempo maior nessa amostra. O JavaScript inicial ainda soma cerca de 446 kB em Cliente e 428 kB em Corre. As tarefas de inicialização e a hidratação continuam relevantes para o tempo restante. O ensaio confirmou que o Leaflet só monta ao abrir o mapa e preserva o estilo da área.

Para repetir o trace local, usar `CORRE_PERF_LOCAL_FIXTURE=1` e `CORRE_PERF_TRACE_STARTUP=1` com o benchmark e um build de produção configurado para a fixture offline. `CORRE_PERF_SMOKE_MAP=1` inclui a abertura do mapa após a medição. Rodar uma versão por vez, com o build concluído, para evitar disputa da CPU. Os toques medem exemplos de controles em laboratório. O INP de campo exige medições no dispositivo durante o uso real. [Atribuição do LCP](https://web.dev/articles/optimize-lcp)

## Ajuste final de imagem, toque e navegação

O fundo do painel mantém a mesma composição, posição e opacidade. Em viewports abaixo de 768 px, a vinheta, a seleção de modo e os painéis reutilizam o mesmo WebP de 1248 × 832, com 119.230 bytes. Em viewports maiores, permanece o arquivo de 1536 × 1024 e 173.360 bytes. A redução móvel é de 31,2%. As entradas diretas de Cliente e Corre declaram o preload com a mesma condição de largura aplicada pelo CSS. Pin, corredor e animação da vinheta foram preservados.

Em um recorte central equivalente à área visível no Cliente a DPR 2, a variante móvel obteve SSIM de luminância de 0,983. Os candidatos AVIF de 64 a 85 kB ficaram próximos nessa métrica. Em 20 decodificações intercaladas com o Sharp em um worker, a mediana foi de 61 ms no WebP original, 42 ms no móvel e de 132 a 153 ms nos AVIF. Mantivemos o WebP para conservar a compatibilidade e o tempo de decodificação no ensaio. O resultado do Sharp descreve a biblioteca local. O contraste fino em telas DPR 3 ainda depende da validação física.

A tela inicial do Cliente aceita as mesmas atualizações de conta e de portfólio, mas evita renderizações quando as propriedades permanecem iguais. O handler de rolagem só consulta posição e altera o estado da busca flutuante quando ela pertence ao Corre. O histórico e o carregamento assíncrono do perfil mantêm as mesmas regras e os mesmos listeners.

O benchmark de laboratório usa `CORRE_PERF_STARTUP_REPEATS=6` para repetir a abertura. A primeira visita de cada perfil do navegador fica separada das demais porque o tutorial pode estar presente. O cache HTTP permanece desativado nas aberturas. A instrumentação coleta a resposta do controle, Event Timing e quadros longos, sem carregar bibliotecas de telemetria na aplicação. `CORRE_PERF_IMAGE_TRACE=1` ativa o trace diagnóstico em uma rodada separada. `CORRE_PERF_AUTH_NAVIGATION=1` testa a navegação entre superfícies autenticadas com dados fictícios. [Decomposição da latência de interação](https://developer.chrome.com/docs/modern-web-guidance/guides/performance/identify-inp-causes)

| Mediana das cinco repetições após a sessão inicial | Cliente antes → depois | Corre antes → depois |
| --- | ---: | ---: |
| LCP | 4,04 → 3,46 s | 4,00 → 3,39 s |
| Painel renderizado | 3,83 → 3,05 s | 3,85 → 3,03 s |
| Resultado da lista essencial exibido | 4,34 → 3,29 s | 4,18 → 3,19 s |
| Transferência total | 700 → 646 kB | 682 → 628 kB |
| Tempo na rede do fundo, incluindo competição com outros recursos | 3,60 → 3,35 s | 3,51 → 3,29 s |
| Intervalo entre o carregamento e a renderização do candidato LCP | 197 → 38 ms | 259 → 63 ms |
| Toque até foco da busca | 65 → 40 ms | — |

A rodada móvel do candidato solicitou uma única versão do fundo por documento nas 12 aberturas. A área do fundo medida pelo LCP permaneceu igual e o CLS não mudou. O preload descobriu o recurso cedo e o Chrome registrou prioridade inicial baixa, permitindo tráfego concorrente de JavaScript. O tempo de rede incluiu a transferência dos demais recursos. No trace do Chrome, a fase de pintura expõe a URL. Os eventos de decodificação usam referências internas sem a mesma URL, então a tabela usa a janela completa de carregamento a pintura e a decodificação isolada fica no ensaio do Sharp.

A medição anterior teve uma seleção já ativa em Corre após a primeira visita. Por isso, a série de toques daquele modo não serve para estimar uma mudança.

No trace de diagnóstico, o primeiro toque em Cliente ficou em 335 ms na referência e 260 ms na primeira versão do candidato. O quadro longo atribuiu 241 e 212 ms ao listener de `pointerup` que prepara o áudio de notificações. Os últimos retornos de sincronização do RTDB ocorreram antes do toque nas duas versões. A primeira amostra do build final ficou em 122 ms. As cinco amostras posteriores de Cliente ficaram entre 55 e 93 ms na referência e entre 31 e 47 ms no build final, sem tarefa longa sobreposta ao toque. A amostra anterior de 172 → 269 ms não demonstrou regressão sustentada. A ativação de áudio no gesto confiável foi preservada. O primeiro toque continua sendo um ponto para validar em Android.

A jornada autenticada reproduziu duas falhas da referência. Ao retornar do chat, a Home montava antes de receber o UID e gravava controles vazios no cache. Agora ela recupera a pesquisa, o modo e a categoria pela identidade vigente e grava o cache somente quando a pessoa altera um controle. Na primeira abertura do Portfólio, a dica podia selecionar o marcador homônimo da Home e deslocar a página ao fundo. A busca do marcador foi limitada ao painel profissional.

Em 100 transições por versão, com os mesmos limites de rede e CPU, foram abertos Perfil, Configurações, Portfólio, Agenda, Chat, Mapa e Home. No build final, as 24 verificações de busca, filtro e rolagem passaram, incluindo Voltar e Avançar no histórico e o botão Voltar do Chat. A posição da primeira visita ficou nos 130 px usados pelo ensaio, em vez de saltar para 472 px. Nenhuma transição fez nova carga de documento, mostrou a vinheta ou gerou exceção JavaScript.

| Tempo da ação ao conteúdo renderizado | Referência | Build final |
| --- | ---: | ---: |
| Cache frio, mediana / p95 (25 transições) | 156 / 713 ms | 114 / 748 ms |
| Cache aquecido, mediana / p95 (50 transições) | 61 / 251 ms | 62 / 261 ms |

A primeira abertura da conversa foi a operação mais longa, com 1,41 s no candidato e 383 a 425 ms nas duas rodadas aquecidas. A agenda passou de 369 ms a frio para 58 a 72 ms aquecida. Os tempos variaram conforme a tela e não demonstraram melhora geral das transições. A jornada valida a interface com uma conversa sintética e uma resposta simulada do Portfólio. Permissão de localização, latência de push, teclado e gestos reais continuam para a homologação física.

## Validação reproduzível

```powershell
node --test scripts/test-navigation-performance.mjs scripts/test-map-navigation-resources.mjs scripts/test-chat-history.mjs scripts/test-chat-voice.mjs scripts/test-notification-sound.mjs
npm.cmd test
npm.cmd run test:rules
npm.cmd run lint
npm.cmd run build -- --webpack
git diff --check
```

O teste de cache percorre 100 alternâncias com relógio simulado de 30 min. O teste do histórico simula 100 chegadas de mensagens. Os testes cobrem retenção, troca de conta, validade, prefetch e respostas atrasadas. Os testes do service worker verificam navegação com rede indisponível, retorno da rede e exclusão das APIs do cache. O benchmark usa um Chrome isolado e um build de produção servido em loopback.

Com o build local servido na porta 3310, executar `node scripts/benchmark-public-navigation.mjs http://127.0.0.1:3310 50` para repetir as cem transições. O terceiro argumento opcional define a duração em minutos, até 30. Para testar o fallback do service worker, servir o build em `127.0.0.2` e usar esse endereço no mesmo comando. O Chrome mostrou a página **Sem conexão** ao perder o acesso a uma rota ainda não aberta e voltou ao login quando o transporte foi restabelecido.

### Homologação física

Usar as contas de homologação existentes. Em Android básico, medir a primeira abertura e o retorno ao app na versão instalada. Alternar Wi-Fi e dados móveis durante busca, conversa e pedido. Abrir e fechar perfis e mapa repetidamente, voltar pelo botão do sistema, voltar após bloqueio de tela e trocar de conta. Em conversa longa, carregar páginas antigas, ouvir áudio, confirmar a posição de leitura e observar a sessão por 30 minutos reais.

Registrar latência, tamanho de respostas, memória usada pelo navegador e a aba Uso do RTDB. Tratar 100 ms de resposta visual, INP de 200 ms, LCP de 2,5 s, CLS de 0,1 e fluidez perto de 60 FPS como metas independentes. Os Core Web Vitals de campo são avaliados no 75º percentil. [Métricas e limiares de campo](https://web.dev/articles/vitals)
