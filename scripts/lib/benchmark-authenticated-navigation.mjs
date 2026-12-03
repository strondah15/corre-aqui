const MENU = '[data-account-profile-menu]'
const CLIENT_HOME = '#profissionais-corres'
const SETTINGS = '[data-account-page="config"]'
const PORTFOLIO = '[data-account-page="profissional"]'
const SEARCH = 'input[aria-label="Buscar profissionais e serviços"]'
const PRO = '#profissionais-corres [aria-label="Tipo de perfil"] button:nth-child(2)'
const LEAFLET = '.leaflet-container'
const PROFILE_BACK = '[data-account-page] button[aria-label="Voltar"]'
const CHAT_LIST = 'button[title="Conversas"]'
const CHAT_FIELD = '[aria-label="Mensagem"]'
const CHAT_ROW = 'Participante do ensaio'
const AGENDA = 'Minha agenda'
const QUERY = 'manutenção sintética'
const WARM_CYCLES = 3

const js = JSON.stringify
const visible = (selector) => `visible(${js(selector)})`
const missing = (selector) => `!visible(${js(selector)})`
const click = (selector) => `find(${js(selector)})?.click()`
const textIn = (selector, chunk) => `[...document.querySelectorAll(${js(selector)})].some((el) => isVisible(el) && el.textContent.trim().includes(${js(chunk)}))`
const clickLabel = (root, label) => `[...document.querySelectorAll(${js(root + ' button')})].find((el) => isVisible(el) && el.textContent.trim().includes(${js(label)}))?.click()`

function pageCode(expression) {
  return `(() => {
    const isVisible = (el) => Boolean(el?.getClientRects().length && !el.closest('[hidden]'));
    const find = (selector) => [...document.querySelectorAll(selector)].find(isVisible);
    const visible = (selector) => Boolean(find(selector));
    return ${expression};
  })()`
}

// All actions use the synthetic application UI in the same isolated Chrome profile.
// Measurements here cover the action-to-render transition, not native touch latency.
export async function benchmarkAuthenticatedNavigation({ cdp, evaluate, until, navigate, afterPaint }) {
  const rows = []
  const checks = []
  const faults = []
  let mode = ''
  let round = ''

  const page = (expression, awaitPromise = false) => evaluate(pageCode(expression), awaitPromise)
  const wait = (condition, label) => until(() => page(condition), label, 13_000)

  async function dismissTutorial() {
    const tutorial = '[aria-modal="true"][aria-label="Assistente Corre Aqui"]'
    if (!await page(visible(tutorial))) return
    await page(clickLabel(tutorial, 'Agora nao'))
    await wait(missing(tutorial), 'dispensar introdução')
    await afterPaint()
  }

  async function step(label, action, ready) {
    await dismissTutorial()
    const readPosition = () => evaluate('({ document: globalThis.__correPerf.documentId, scroll: window.scrollY })')
    const before = await readPosition()
    const result = await page(`new Promise((resolve) => {
      const initial = performance.now();
      const perf = globalThis.__correPerf;
      const taskCount = perf.longTasks;
      const taskTime = perf.longTaskMs;
      let gateFrames = 0;
      let longestFrameMs = 0;
      let lastFrameMs = initial;
      const tick = (now) => {
        if (visible('[data-install-banner-block="auth-transition"],[data-install-banner-block="splash"]')) gateFrames++;
        longestFrameMs = Math.max(longestFrameMs, now - lastFrameMs);
        lastFrameMs = now;
        if (${ready}) {
          requestAnimationFrame(() => resolve({
            ms: Math.round(performance.now() - initial), gateFrames,
            longestFrameMs: Math.round(longestFrameMs),
            tasks: perf.longTasks - taskCount, taskMs: Math.round(perf.longTaskMs - taskTime),
          }));
        } else if (now - initial > 10_000) resolve(null);
        else requestAnimationFrame(tick);
      };
      ${action};
      requestAnimationFrame(tick);
    })`, true)
    if (!result) throw new Error(label)
    const after = await readPosition()
    rows.push({
      mode, round, label, ...result,
      documentChanged: before.document !== after.document,
      scrollBefore: before.scroll,
      scrollAfter: after.scroll,
    })
  }

  async function check(name, code, measurement) {
    const pass = Boolean(await page(code))
    checks.push({ mode, round, name, pass, ...measurement })
  }

  async function account(profile) {
    await step('Perfil', click(profile), visible(MENU))
    await step('Configurações', clickLabel(MENU, 'Configurações'), visible(SETTINGS))
    await step('Configurações → Perfil', click(PROFILE_BACK), visible(MENU))
    await step('Portfólio', clickLabel(MENU, 'Portfólio de serviços'), textIn(PORTFOLIO, 'Nenhum serviço cadastrado'))
    await step('Portfólio → Perfil', click(PROFILE_BACK), visible(MENU))
    await step('Perfil → Home', click('button[aria-label="Fechar perfil"]'), `${missing(MENU)} && ${missing('[data-account-page]')}`)
  }

  async function map(button) {
    await step('Mapa', click(button), visible(LEAFLET))
    await step('Mapa → Home', click('button[title="Fechar"]'), missing(LEAFLET))
  }

  async function client() {
    const filterReady = `find(${js(PRO)})?.getAttribute('aria-pressed') === 'true'`
    const searchReady = `find(${js(SEARCH)})?.value === ${js(QUERY)}`
    await dismissTutorial()
    await wait(textIn(CLIENT_HOME, 'Manutenção sintética 1'), 'aguardar busca inicial')
    if (!await page(searchReady)) {
      await page(`(() => { const input = find(${js(SEARCH)}); input.focus(); input.select(); })()`)
      await cdp.send('Input.insertText', { text: QUERY })
      await page(`find(${js(SEARCH)})?.blur()`)
    }
    await wait(searchReady, 'aplicar busca')
    if (!await page(filterReady)) await page(click(PRO))
    await wait(filterReady, 'aplicar filtro')
    await wait(textIn(CLIENT_HOME, 'Manutenção sintética 1'), 'aguardar resultado dos filtros')
    await evaluate("window.scrollTo({ top: 130, behavior: 'instant' })")
    await afterPaint()
    const scroll = await evaluate('window.scrollY')
    const sameScroll = `Math.abs(window.scrollY - ${scroll}) <= 10`
    const checkScroll = async (label) => check(label, `${scroll > 0} && ${sameScroll}`, {
      before: scroll,
      after: await evaluate('window.scrollY'),
    })
    await account('button[title="Abrir perfil"]')
    await map('button[title="Mapa"]')
    await check('busca depois dos painéis', searchReady)
    await check('filtro depois dos painéis', filterReady)
    await checkScroll('rolagem depois dos painéis')

    await step('Lista de conversas', click(CHAT_LIST), textIn('button', CHAT_ROW))
    await step('Abrir conversa', clickLabel('body', CHAT_ROW), visible(CHAT_FIELD))
    const returnedHome = `location.pathname === '/cliente' && ${visible(CLIENT_HOME)}`
    await step('Voltar pelo histórico', 'history.back()', returnedHome)
    await step('Avançar pelo histórico', 'history.forward()', visible(CHAT_FIELD))
    await step('Voltar pelo chat', click('main button[aria-label="Voltar"]'), returnedHome)
    if (await page(textIn('button', CHAT_ROW))) {
      await step('Conversas → Home', click('button[aria-label="Fechar"]'), `${visible(CLIENT_HOME)} && !(${textIn('button', CHAT_ROW)})`)
    }
    await wait(textIn(CLIENT_HOME, 'Manutenção sintética 1'), 'aguardar resultados depois do histórico')
    await check('busca depois do histórico', searchReady)
    await check('filtro depois do histórico', filterReady)
    await checkScroll('rolagem depois do histórico')
  }

  async function worker() {
    await account('button[title="Abrir menu da conta"]')
    await step('Agenda', click('button[title="Agenda"]'), textIn('h2', AGENDA))
    await step('Agenda → Home', click('button[title="Início"]'), `${visible('input[placeholder="buscar trabalho perto"]')}`)
    await step('Central de chat', click('button[title="Chat"]'), `${visible('[aria-label="Central de comunicação"]')}`)
    await step('Central de chat → Home', click('button[title="Início"]'), `${visible('input[placeholder="buscar trabalho perto"]')}`)
    await map('button[title="Pedidos no mapa"]')
  }

  for (const [destination, home, journey] of [
    ['cliente', SEARCH, client],
    ['corre', '[data-tutorial="categorias"] button', worker],
  ]) {
    mode = destination
    round = 'frio'
    try {
      await cdp.send('Network.setCacheDisabled', { cacheDisabled: true })
      await navigate('/' + mode)
      await wait(visible(home), 'abrir Home')
      await journey()
      await cdp.send('Network.setCacheDisabled', { cacheDisabled: false })
      for (let cycle = 1; cycle <= WARM_CYCLES; cycle++) {
        // First warm pass fills the browser cache. The remaining repeated
        // transitions can reuse both browser and App Router caches.
        round = cycle === 1 ? 'preencher-cache' : 'aquecido'
        await journey()
      }
    } catch (error) {
      faults.push({ mode, round, step: error?.message || 'erro de transição' })
    }
  }
  return { rows, checks, faults }
}
