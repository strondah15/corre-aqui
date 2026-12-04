# Busca nacional de profissionais

## Beta inicial no Spark

Em 02/12/2026, a ativação do índice nacional foi adiada. O projeto `corre-aqui-staging` retornou `billingEnabled=false` e ponteiro vazio. O Preview usa a busca de transição quando `professionalSearchIndexV1/active` está vazio. A descoberta inicial consulta até 17 fichas públicas. Cada consulta paginada lê até 41 fichas por chave, processa até 40 e retorna até 12 resultados. **Ver todos os profissionais** mantém a navegação entre regiões. Um perfil relevante que venha depois na ordem do banco pode aparecer numa página posterior.

A transição pesquisa nome, especialidade, categoria e título e descrição dos serviços ativos. Com um endereço selecionado, classifica o resultado conforme o raio e a modalidade do serviço correspondente. A ordenação geográfica vale dentro da página. Endereços salvos são consultados sob o UID autenticado. A resposta traz o grupo de cobertura e os dados públicos do perfil, sem devolver a base privada nem as coordenadas do cliente.

| Fluxo | Dependência no beta |
| --- | --- |
| Login Google e notificações FCM | Firebase Auth e Cloud Messaging |
| Busca de transição, pedidos, agenda e catálogo | Firebase Realtime Database e APIs Next.js no Preview |
| Novos áudios e imagens do chat | RTDB. Um arquivo de 900 KiB pode ocupar cerca de 1,23 MB em base64 por download. Medir o impacto da abertura e reabertura de conversas. |
| Fotos de perfil e Portfólio 2.0 | Integração ImgBB já existente. Depende da configuração e da disponibilidade do provedor. |
| Índice nacional e seus gatilhos | Carga privada e Cloud Functions. A instalação fica para a etapa futura com Blaze. |

O Spark permite 100 conexões simultâneas por banco, 1 GB armazenado e 10 GB de download por mês. Uma conexão pode corresponder a uma aba, dispositivo ou servidor com sessão do RTDB aberta. O Cloud Storage do Firebase exige Blaze até para buckets antigos. Na homologação, conferir as mídias antigas que ainda apontem para um bucket Firebase. [Preços e limites do Firebase](https://firebase.google.com/pricing/) · [Requisitos do Cloud Storage](https://firebase.google.com/docs/storage/faqs-storage-changes-announced-sept-2024)

### Sinais para reavaliar o Blaze

| Indicador | Referência inicial |
| --- | --- |
| Conexões do RTDB | Picos recorrentes de 70 conexões simultâneas |
| Dados armazenados | Uso de 0,8 GB ou projeção de atingir 1 GB no mês seguinte |
| Downloads do RTDB | Projeção de 8 GB no ciclo mensal da franquia |
| Latência da busca | p95 acima de 800 ms na rede móvel em rodadas repetidas |
| Relevância e crescimento | Perfis de referência ficam após a primeira página em mais de 10% das consultas do roteiro fixo, ou a entrada de novas regiões torna isso recorrente |

Os limiares são operacionais e podem ser ajustados após medir o beta. Acompanhar semanalmente a aba **Uso** do Realtime Database e em dias de rodada de testes. Usar o inspetor de rede para registrar duração, códigos HTTP e tamanho da resposta da busca no Android, com e sem texto e endereço. Contabilizar páginas até a primeira correspondência esperada. Essas medições do navegador cobrem a resposta da API. Para os bytes do Firebase, comparar a série de downloads do painel e usar o profiler do RTDB em rodadas curtas de busca e chat. Registrar somente totais, sem termos, endereços nem UIDs. [Monitoramento de uso do RTDB](https://firebase.google.com/docs/database/usage/monitor-usage)

Uma queda de relevância aponta para ativação do índice. Se o crescimento vier principalmente de mídia ou conexões, dimensionar esses fluxos antes de estimar o benefício do índice. Retomar a instalação somente após decisão sobre custo, faturamento e identidade de execução no Staging.

## Fluxo de consulta

A API autenticada consulta `professionalSearchIndexV1`, uma projeção privada no mesmo Firebase Realtime Database. As fontes de verdade são o perfil público, o catálogo ativo, o marcador de portfólio e a área de atendimento. A busca lê endereços salvos somente no caminho do usuário autenticado.

Cada segmento reúne perfis de uma célula da base de atendimento. O índice invertido cruza as listas de ocorrência dos termos com o modo, a categoria e as células que podem cobrir o endereço. O vocabulário normalizado preserva busca por nome e serviço, sinônimos, prefixo, acentos, singular e plural e pequenas diferenças de digitação. Os resumos dos segmentos descartam partições incompatíveis antes da leitura. Em seguida, a busca verifica integralmente o texto do perfil e do serviço selecionado e calcula a cobertura exata em linha reta sobre a base aproximada já adotada no aplicativo.

A ordem global dos grupos é cobertura confirmada, remoto, fora da área e área ainda não confirmada. Dentro de cada grupo, o texto tem precedência, seguido da distância nas visitas cobertas e do UID como último desempate. A primeira página de cada grupo considera todos os candidatos que possam entrar nela. Com endereço, a descoberta já usa essa ordem. Sem texto, endereço ou categoria, a seção inicial verifica até 24 sugestões por modo da geração ativa, distribuídas entre partições regionais. Retorna até 12 perfis sem ler blocos de pesquisa. O botão **Ver todos os profissionais** abre a consulta nacional paginada. Sem uma geração ativa, a seção inicial consulta até 17 perfis da fonte pública.

O resumo de cada segmento inclui o melhor peso textual e o primeiro UID possíveis por termo. A consulta lê os segmentos em ordem de melhor resultado possível. Ela encerra a leitura quando os segmentos restantes só podem produzir resultados abaixo da página. A seleção mantém a mesma ordem de uma avaliação exaustiva.

As páginas usam um cursor assinado com conta, filtros, referência, geração e posição. O prazo de dez minutos é medido a partir da primeira página. Durante esse prazo, novas gerações entram em novas buscas. Em cada página, o backend reconfirma a visibilidade, o serviço ativo, a correspondência dos termos e a cobertura antes de responder. Revogações valem imediatamente. A revalidação consome até 60 candidatos por resposta quando o índice está atrasado, com cursor para continuar a mesma ordem. A API devolve até 12 resultados. Os endereços do cliente, a base, os resumos e as distâncias internas ficam no servidor.

## Atualização e retenção

A projeção usa blocos imutáveis e comprimidos, endereçados por SHA-256. O ponteiro `active` só muda por comparação transacional após os novos blocos estarem gravados. O índice mantém uma partição privada de localização por UID, para localizar e retirar a ficha anterior quando a base muda. Ao receber uma alteração, o atualizador relê a fonte atual e regrava os blocos afetados. Eventos repetidos com a mesma projeção produzem o mesmo conteúdo. Alterações concorrentes que perderem a troca do ponteiro serão refeitas a partir da geração atual.

O adaptador de eventos `createProfessionalSearchIndexWorker` registra `onValueWritten` com repetição, valida a instância e chama o atualizador para os caminhos abaixo.

- `publicProfiles/{uid}`
- `professionalServices/{uid}`
- `publicPortfolio/{uid}`
- `professionalWorkPreferences/{uid}`
- `users/{uid}/portfolioSchemaVersion`

Os sinais de presença e de disponibilidade imediata são consultados ao montar a resposta. A cadência de atualização do índice é determinada pelos eventos das fontes de busca.

A remoção do perfil público ou de um serviço os retira da nova geração. O armazenamento de gerações antigas e blocos compartilhados permite concluir buscas abertas. Manter os blocos durante a ativação e as verificações. Uma coleta futura deve calcular os blocos referenciados pela geração ativa e pelas gerações que possam ter cursores vigentes, além de preservar uma margem operacional após a substituição. Executar essa coleta em operação separada, com relatório prévio e atualizador pausado ou exclusão mútua com a publicação. Os dados de origem ficam fora do escopo de coleta.

## Ativação futura no Staging

1. Usar exclusivamente `corre-aqui-staging`, instância `corre-aqui-staging-default-rtdb` em `us-central1`. O preflight de 01/12 confirmou ausência de faturamento vinculado, Cloud Functions v2 desabilitada e ponteiro vazio. Antes de instalar, confirmar Blaze autorizado, APIs de Functions, Cloud Run, Eventarc, Cloud Build e Artifact Registry, permissões de deploy e identidade de execução exclusiva desse projeto. A identidade precisa ler as cinco fontes e gravar a projeção. [Eventos do RTDB](https://firebase.google.com/docs/functions/database-events) · [Faturamento de Cloud Functions](https://firebase.google.com/docs/functions/faq-and-troubleshooting) · [Permissões do Eventarc](https://docs.cloud.google.com/eventarc/standard/docs/functions/roles-permissions)
2. Conferir a negação padrão das Rules publicadas para a nova raiz privada. As leituras da arquitetura usam chaves conhecidas e o índice nativo dessas chaves. [Indexação do Realtime Database](https://firebase.google.com/docs/database/security/indexing-data)
3. Empacotar o adaptador com o SDK oficial. Registrar cada função apenas na instância Staging, em `us-central1`, com escala mínima de zero e a identidade revisada. Instalar o consumidor antes da carga. Os eventos da carga inicial falham de forma recuperável até existir uma geração. Fazer a carga paginada com `readSearchIndexBackfill` e validar contagem, elegibilidade e digests. A janela de repetição da segunda geração é de 24 horas. Se houver um intervalo sem processamento além dessa janela, reconstruir a projeção pelas fontes canônicas. [Repetição de eventos](https://firebase.google.com/docs/functions/retries)
4. Publicar a geração privada pelo ponteiro transacional quando os gatilhos estiverem prontos. Confirmar que as alterações concorrentes foram reaplicadas. Validar nome, categoria, serviço, cobertura, remoto, paginação, edição e exclusão com registros controlados de homologação. Medir o tempo, os bytes com cache vazio e aquecido e a execução dos gatilhos no link fixo.
5. Em caso de rollback, trocar o digest ativo por `paused` usando `store.pause(digest)`. A busca volta à consulta de transição e os cursores nacionais expiram. Os gatilhos ignoram eventos enquanto o índice estiver pausado. Para voltar, usar CAS de `paused` para `rebuilding` **antes** de reler as fontes. Eventos durante a reconstrução são repetidos. Publicar a partir de `rebuilding` com `resume: true`. A troca de ponteiro preserva as gerações anteriores e os dados de origem.

As Rules remotas têm negação na raiz, sem curinga ou exceção para a projeção. A publicação do código no Preview é independente da instalação dos gatilhos. A busca mantém a consulta de transição enquanto o ponteiro está vazio, pausado ou em reconstrução. No Emulator, os testes entregam eventos ao adaptador após mudar as fontes locais. Entrega nativa, carga inicial e medições remotas dependem do desbloqueio da instalação.

## Validação reproduzível

```powershell
npm.cmd run test:professional-search
npm.cmd run test:professional-search-index
npm.cmd run test:professional-search-index:emulator
npm.cmd run benchmark:professional-search
```

A medição sintética usa 54 municípios, 27 unidades federativas, até três serviços por perfil e consultas com cache vazio e aquecido. Os bytes são medidos sobre os valores serializados lidos e sobre o JSON da página. A medição não inclui RTT real, TLS, autenticação, latência de função remota ou franquias consumidas por outros fluxos. A descarga do RTDB tem cobrança marginal de US$ 1 por GB e o armazenamento de US$ 5 por GB-mês no Blaze, após as franquias. [Cobrança do Realtime Database](https://firebase.google.com/docs/database/usage/billing) · [Preços do Firebase](https://firebase.google.com/pricing)

### Consulta específica com endereço

Em cada base, o UID do profissional relevante vinha após todos os outros. A busca devolveu esse profissional na posição 1 com cache vazio e em todas as 20 repetições com cache aquecido.

| Profissionais | Perfis nas partições baixadas a frio | Candidatos ranqueados | Perfis de origem consultados | KB lidos frio / quente | ms frio / p95 quente |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 1.000 | 29 | 6 | 5 | 107,6 / 3,3 | 29,9 / 10,9 |
| 10.000 | 1.546 | 33 | 12 | 263,4 / 7,6 | 127,7 / 13,8 |
| 100.000 | 16.055 | 81 | 12 | 681,6 / 7,7 | 1.036,1 / 19,3 |

Na base de 100 mil, a consulta comum com endereço leu 137,7 KB a frio e 7,9 KB a quente. A navegação sem termos nem endereço leu 1,00 MB a frio e 3,9 KB a quente. Os valores da geração ativa com seus blocos ocupavam 4,03 MB. Uma edição de título gravou aproximadamente 34 KB em quatro operações, incluindo a troca do ponteiro. Uma mudança de célula pode regravar blocos das duas regiões.

### Descoberta inicial com amostra regional

| Profissionais | KB lidos frio / quente | ms frio / p95 quente | Blocos de pesquisa lidos |
| ---: | ---: | ---: | ---: |
| 1.000 | 11,37 / 3,97 | 4,36 / 2,49 | 0 |
| 10.000 | 11,46 / 3,97 | 1,74 / 0,60 | 0 |
| 100.000 | 11,47 / 3,97 | 2,07 / 1,07 | 0 |

Na mesma execução com 100 mil perfis, a consulta nacional sem filtro leu 1.015,81 KB a frio. A descoberta inicial leu 11,47 KB, uma redução de 98,9%. Com 100 mil aberturas mensais e 90% de cache aquecido, a estimativa é de 0,47 GB, ou cerca de US$ 0,47 na tarifa marginal do RTDB. Esses valores descrevem o teste local sintético.

Para dimensionar os gatilhos em `us-central1`, 10 mil execuções de 300 ms com 1 vCPU e 512 MiB somariam cerca de US$ 0,08 de Cloud Run a preços marginais, antes de franquias. Eventarc Standard não cobra a publicação de eventos de fontes Google. A estimativa deixa de fora transporte, downloads do RTDB, logs, build, imagens do Artifact Registry e retenção das gerações. [Preços do Cloud Run](https://cloud.google.com/run/pricing) · [Preços do Eventarc](https://cloud.google.com/eventarc/pricing)

Para 100 mil páginas por mês da consulta específica, supondo 90% de cache aquecido, a descarga estimada é de 7,51 GB, ou US$ 7,51 na faixa marginal do RTDB. Armazenar apenas os valores do índice ativo custaria cerca de US$ 0,02 por mês na faixa marginal. Gerações retidas e a distribuição real de consultas alteram esses valores. Com a CPU local medida e a tarifa de São Paulo como referência, a parcela de CPU da Vercel seria cerca de US$ 0,82 antes das franquias. A memória provisionada, a latência de rede, os eventos e o consumo total da conta ainda precisam ser medidos no Staging. [Preços regionais da Vercel](https://vercel.com/docs/functions/usage-and-pricing)
