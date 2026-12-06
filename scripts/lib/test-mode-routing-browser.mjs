import assert from 'node:assert/strict'

const chooser = '[data-mode-selection-screen]'
const clientHome = '#profissionais-corres'
const workerHome = '[data-tutorial="lista-pedidos"]'
const settings = '[data-account-page="config"]'
const profileMenu = '[data-account-profile-menu]'
const workerMenu = 'button[title="Ganhos"]'
const switchMode = 'button[aria-label="Trocar modo"]'
const hire = 'button[aria-label="Quero contratar"]'
const work = 'button[aria-label="Quero trabalhar"]'

export async function testModeRoutingInBrowser({ cdp, evaluate, until, navigate, afterPaint, changeFixtureAccount }) {
  const visible = (selector) => `Boolean(document.querySelector(${JSON.stringify(selector)})?.getClientRects().length)`
  const waitFor = (selector, message) => until(() => evaluate(visible(selector)), message)
  const click = async (selector) => {
    await waitFor(selector, `localizar ${selector}`)
    await evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`)
  }
  const clickLabel = async (root, label) => {
    const clicked = `(() => {
      const buttons = [...document.querySelectorAll(${JSON.stringify(root + ' button')})];
      const button = buttons.find((item) => item.getClientRects().length && item.textContent.includes(${JSON.stringify(label)}));
      if (!button || button.disabled) return false;
      button.click();
      return true;
    })()`
    return until(() => evaluate(clicked), `acionar ${label}`)
  }
  const expectMode = async (mode, name) => {
    const heading = mode === 'cliente' ? clientHome : workerMenu
    await waitFor(heading, name)
    await afterPaint()
    const result = await evaluate(`({
      clientHome: ${visible(clientHome)},
      workerMenu: ${visible(workerMenu)},
      renderedMode: document.querySelector('[data-app-mode]')?.dataset.appMode,
    })`)
    assert.deepEqual(result, { clientHome: mode === 'cliente', workerMenu: mode === 'corre', renderedMode: mode }, name)
  }
  const openPicker = async () => {
    await click(switchMode)
    await waitFor(chooser, 'abrir seletor pelo cabeçalho')
    assert.equal(await evaluate("new URLSearchParams(location.search).get('modo')"), 'escolher')
  }
  const logout = async () => {
    await openPicker()
    await click('button[data-mode-selection-settings]')
    await click('[data-settings-section="account"] h2 button')
    await clickLabel(settings, 'Sair da conta')
    await clickLabel('[role="alertdialog"][aria-labelledby="logout-confirm-title"]', 'Sair')
    await until(() => evaluate("document.body.innerText.includes('Entrar com Google') && !document.querySelector('[data-app-mode]')"), 'encerrar a sessão atual')
    assert.equal(await evaluate("localStorage.getItem('modoApp')"), null)
  }

  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 })
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 })
  await navigate('/')
  await waitFor(chooser, 'abrir escolha de modo')
  await evaluate(`(() => {
    for (const key of ['PrincipalConcluido', 'ClientePulado', 'TrabalharPulado']) {
      localStorage.setItem('correAquiTutorial' + key, 'true')
    }
    sessionStorage.setItem('correAqui:listState:v2:cliente', JSON.stringify({
      uid: 'performance-fixture', modoApp: 'corre', tab: 'agenda',
      filtro: 'abertos', busca: '', scrollY: 0, ts: Date.now(),
    }))
  })()`)
  await click(hire)
  await until(() => evaluate(`${visible(clientHome)} || ${visible(workerHome)} || ${visible(workerMenu)}`), 'renderizar conteúdo após escolher Cliente')
  await afterPaint()
  const result = await evaluate(`({
    clientHome: ${visible(clientHome)},
    workerMenu: ${visible(workerMenu)},
    renderedMode: localStorage.getItem('modoApp'),
  })`)
  console.log(JSON.stringify({ case: 'Quero contratar com cache cruzado da Agenda', ...result }))
  assert.deepEqual(result, { clientHome: true, workerMenu: false, renderedMode: 'cliente' })

  const historyLength = await evaluate('history.length')
  await click('button[title="Abrir perfil"]')
  await clickLabel(profileMenu, 'Agenda')
  await waitFor(workerMenu, 'abrir Agenda pelo menu Cliente')
  await evaluate("window.dispatchEvent(new Event('pagehide'))")
  assert.equal(await evaluate("JSON.parse(sessionStorage.getItem('correAqui:listState:v2:corre')).modoApp"), 'corre')
  await click('button[title="Início"]')
  await openPicker()
  await click(work)
  await expectMode('corre', 'Quero trabalhar pelo cabeçalho')
  await click('button[title="Agenda"]')
  await until(() => evaluate("document.body.innerText.includes('Minha agenda')"), 'abrir a Agenda pelo menu Corre')
  await click('button[title="Início"]')
  assert.equal(await evaluate('history.length'), historyLength)

  await evaluate('sessionStorage.clear()')
  await navigate('/')
  await expectMode('corre', 'reabrir sem a sessão de navegação anterior')
  await navigate('/cliente')
  await expectMode('cliente', 'a rota Cliente mantém seu modo explícito')
  await openPicker()
  await evaluate("window.__correFixture.workProfileDelayMs = 1500")
  await click(work)
  await until(() => evaluate("document.body.textContent.includes('Verificando perfil publico')"), 'iniciar consulta profissional atrasada')
  await click(hire)
  await expectMode('cliente', 'escolha Cliente durante consulta profissional')
  await evaluate('new Promise(resolve => setTimeout(resolve, 1600))', true)
  await expectMode('cliente', 'a resposta atrasada mantém a última escolha')

  await navigate('/termos')
  await navigate('/')
  await expectMode('cliente', 'recarregar o último modo')
  await evaluate('history.back()')
  await until(() => evaluate("location.pathname === '/termos'"), 'Voltar do navegador sem redirecionamento')
  await evaluate('history.forward()')
  await expectMode('cliente', 'avançar mantendo o modo Cliente')

  await navigate('/corre')
  await expectMode('corre', 'a rota Corre mantém seu modo explícito')
  await openPicker()
  await click(hire)
  await expectMode('cliente', 'alternar de Corre para Cliente pelo cabeçalho')
  await logout()

  await changeFixtureAccount(true)
  await navigate('/')
  await waitFor(chooser, 'segunda conta começa com sua própria preferência')
  await afterPaint()
  assert.equal(await evaluate("document.querySelector('[data-app-mode]')?.dataset.appMode ?? null"), null)
  await click(work)
  await expectMode('corre', 'preferência independente da segunda conta')
  await logout()
  await changeFixtureAccount(false)
  await navigate('/')
  await expectMode('cliente', 'primeira conta recupera a própria escolha')
  console.log('PASS · Cliente, Corre, abre/recarga, cabeçalho, Voltar, Agenda, corrida entre escolhas e troca de conta')
}
