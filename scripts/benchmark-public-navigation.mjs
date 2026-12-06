// Run against a locally served production build. Uses a fresh Chrome profile and loopback only.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { createServer, request as httpRequest } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { browserFixtureResponse, browserFixtureSource } from './lib/benchmark-browser-fixture.mjs'
import { benchmarkAuthenticatedNavigation } from './lib/benchmark-authenticated-navigation.mjs'
import { testModeRoutingInBrowser } from './lib/test-mode-routing-browser.mjs'

const targetOrigin = new URL(process.argv[2] ?? 'http://127.0.0.1:3310')
const cycles = Number(process.argv[3] ?? 50)
const enduranceMinutes = Number(process.argv[4] ?? 0)
const useFixture = process.env.CORRE_PERF_LOCAL_FIXTURE === '1'
const traceStartup = useFixture && process.env.CORRE_PERF_TRACE_STARTUP === '1'
const smokeMap = traceStartup && process.env.CORRE_PERF_SMOKE_MAP === '1'
const authenticatedNavigation = useFixture && process.env.CORRE_PERF_AUTH_NAVIGATION === '1'
const testModeRouting = useFixture && process.env.CORRE_TEST_MODE_ROUTING === '1'
const repeats = traceStartup ? Number(process.env.CORRE_PERF_STARTUP_REPEATS || 1) : 1
const traceImage = traceStartup && process.env.CORRE_PERF_IMAGE_TRACE === '1'
assert.match(targetOrigin.origin, /^http:\/\/127\.0\.0\.[12]:\d+$/)
assert.equal(targetOrigin.href, `${targetOrigin.origin}/`)
assert.ok(Number.isInteger(cycles) && cycles >= 1 && cycles <= 200)
assert.ok(Number.isInteger(enduranceMinutes) && enduranceMinutes >= 0 && enduranceMinutes <= 30)
assert.ok(Number.isInteger(repeats) && repeats >= 1 && repeats <= 16)
assert.ok(!traceImage || repeats === 1, 'O trace de imagem é uma execução diagnóstica separada')

async function until(check, label, timeout = 35_000) {
  const end = Date.now() + timeout
  do {
    const result = await check().catch(() => null)
    if (result) return result
    await delay(110)
  } while (Date.now() < end)
  throw new Error(`Tempo excedido: ${label}`)
}

function connect(url) {
  const ws = new WebSocket(url)
  const ready = new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true })
    ws.addEventListener('error', reject, { once: true })
  })
  const pending = new Map()
  const listeners = new Map()
  let sequence = 0

  ws.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data)
    const done = pending.get(message.id)
    if (done) {
      pending.delete(message.id)
      clearTimeout(done.timer)
      if (message.error) done.reject(new Error(`${done.method}: ${message.error.message}`))
      else done.resolve(message.result)
      return
    }
    listeners.get(message.method)?.(message.params)
  })
  ws.addEventListener('close', () => {
    for (const pendingCommand of pending.values()) {
      clearTimeout(pendingCommand.timer)
      pendingCommand.reject(new Error(`Conexão CDP encerrada: ${pendingCommand.method}`))
    }
    pending.clear()
  })

  return {
    async send(method, params = {}) {
      await ready
      return new Promise((resolve, reject) => {
        const id = ++sequence
        const timer = setTimeout(() => {
          pending.delete(id)
          reject(new Error(`Tempo excedido em CDP: ${method}`))
        }, 15_000)
        pending.set(id, { method, timer, resolve, reject })
        ws.send(JSON.stringify({ id, method, params }))
      })
    },
    on(event, handler) { listeners.set(event, handler) },
    close() { ws.close() },
  }
}

function round(value) { return Number(value.toFixed(2)) }

async function networkSwitch(target) {
  let connected = true
  const server = createServer((incoming, outgoing) => {
    if (!connected || !incoming.url?.startsWith('/')) {
      incoming.socket.destroy()
      return
    }
    const upstream = httpRequest(target, {
      path: incoming.url, method: incoming.method, headers: incoming.headers,
    }, (response) => {
      outgoing.writeHead(response.statusCode, response.headers)
      response.pipe(outgoing)
    })
    upstream.on('error', () => outgoing.destroy())
    outgoing.on('close', () => upstream.destroy())
    incoming.pipe(upstream)
  })
  server.listen(0, target.hostname)
  await once(server, 'listening')
  return {
    origin: new URL(`http://${target.hostname}:${server.address().port}`),
    setConnected(value) { connected = value },
    close() { server.closeAllConnections(); server.close() },
  }
}

async function run() {
  const tempRoot = await realpath(os.tmpdir())
  const profile = await mkdtemp(path.join(tempRoot, 'corre-public-perf-'))
  assert.equal(path.dirname(await realpath(profile)), tempRoot)
  const chromePath = process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
  // A nonworking proxy with explicit loopback bypass also isolates requests from workers.
  const chrome = spawn(chromePath, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--disable-background-networking', '--disable-features=Translate,MediaRouter,OptimizationHints',
    '--remote-debugging-port=0', '--proxy-server=http://127.0.0.1:4', '--proxy-bypass-list=127.0.0.1;127.0.0.2;localhost',
    `--user-data-dir=${profile}`, 'about:blank',
  ], { stdio: 'ignore', windowsHide: true })
  let launchError
  chrome.on('error', (error) => { launchError = error })
  let cdp
  let browser
  let simulatedLink

  try {
    // CDP network emulation is scoped to the page. A loopback socket drop also reaches the worker.
    simulatedLink = targetOrigin.hostname === '127.0.0.2' ? await networkSwitch(targetOrigin) : null
    const origin = simulatedLink?.origin ?? targetOrigin
    const active = await until(
      async () => (await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).trim().split(/\r?\n/),
      'inicializar o Chrome isolado', 20_000,
    ).catch((error) => { throw launchError || error })
    const endpoint = `127.0.0.1:${Number(active[0])}`
    browser = connect(`ws://${endpoint}${active[1]}`)
    const targets = await (await fetch(`http://${endpoint}/json/list`)).json()
    cdp = connect(targets.find((target) => target.type === 'page').webSocketDebuggerUrl)

    for (const domain of ['Page', 'Runtime', 'Network', 'Performance']) await cdp.send(`${domain}.enable`)
    await cdp.send('Page.bringToFront')
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true })
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 })
    await cdp.send('Network.setCacheDisabled', { cacheDisabled: true })
    const mobile = { offline: false, latency: 150, downloadThroughput: 200_000, uploadThroughput: 93_750, connectionType: 'cellular4g' }
    const fast = { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }
    await cdp.send('Network.emulateNetworkConditions', mobile)

    const network = new Map()
    const faults = { javascript: 0, localHttp4xx: 0, localHttp5xx: 0, externalAttempts: 0 }
    const exceptionTypes = new Map()
    const failedLocalPaths = new Map()
    cdp.on('Runtime.exceptionThrown', ({ exceptionDetails }) => {
      faults.javascript++
      const type = exceptionDetails.exception?.className ?? 'unknown'
      const symbol = /^ReferenceError: (\w+) is not defined\b/.exec(exceptionDetails.exception?.description ?? '')?.[1]
      const label = symbol ? `${type} ${symbol}` : type
      exceptionTypes.set(label, (exceptionTypes.get(label) ?? 0) + 1)
    })
    cdp.on('Network.requestWillBeSent', ({ requestId, request, type, timestamp, initiator }) => {
      const local = request.url.startsWith(`${origin.origin}/`)
      const authLookup = traceStartup && request.url.startsWith('https://identitytoolkit.googleapis.com/v1/accounts:lookup?')
      if (local || authLookup) {
        const url = new URL(request.url)
        const source = url.pathname === '/_next/image' && url.searchParams.get('url')?.startsWith('/')
          ? url.searchParams.get('url').split('?')[0] : null
        network.set(requestId, { type, size: 0, start: timestamp, pathname: url.pathname, source,
          method: request.method, initiator: initiator?.type, priority: request.initialPriority, local })
      }
      if (!local && request.url.startsWith('http')) faults.externalAttempts++
    })
    cdp.on('Network.responseReceived', ({ requestId, response, timestamp }) => {
      const row = network.get(requestId)
      if (!row) return
      row.status = response.status
      row.headersReceived = timestamp
      if (!row.local) return
      if (response.status >= 500) faults.localHttp5xx++
      else if (response.status >= 400) faults.localHttp4xx++
      if (response.status >= 400) {
        const pathname = new URL(response.url).pathname
        if (/^\/api\/[a-z0-9/-]+$/.test(pathname)) {
          const key = `${response.status} ${pathname}`
          failedLocalPaths.set(key, (failedLocalPaths.get(key) ?? 0) + 1)
        }
      }
    })
    cdp.on('Network.resourceChangedPriority', ({ requestId, newPriority }) => {
      const row = network.get(requestId)
      if (row) row.finalPriority = newPriority
    })
    cdp.on('Network.loadingFinished', ({ requestId, encodedDataLength, timestamp }) => {
      const row = network.get(requestId)
      if (row) {
        row.size = encodedDataLength
        row.finished = timestamp
      }
    })

    await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*' }] })
    let secondaryFixture = false
    const useNavigationData = authenticatedNavigation || testModeRouting
    cdp.on('Fetch.requestPaused', ({ requestId, request }) => {
      const fixtureResponse = useFixture ? browserFixtureResponse(request, origin.origin, {
        navigation: useNavigationData, secondary: secondaryFixture,
      }) : null
      if (fixtureResponse) {
        const responseHeaders = [
          { name: 'content-type', value: 'application/json' },
          { name: 'access-control-allow-origin', value: origin.origin },
          { name: 'access-control-allow-headers', value: '*' },
          { name: 'access-control-allow-methods', value: 'GET, POST, OPTIONS' },
        ]
        const body = Buffer.from(JSON.stringify(fixtureResponse)).toString('base64')
        cdp.send('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders, body }).catch(() => {})
        return
      }
      const local = request.url.startsWith(`${origin.origin}/`) || !/^https?:/.test(request.url)
      const action = local ? 'Fetch.continueRequest' : 'Fetch.failRequest'
      cdp.send(action, local ? { requestId } : { requestId, errorReason: 'BlockedByClient' }).catch(() => {})
    })

    const installFixture = () => cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: browserFixtureSource(origin.origin, {
        trace: traceStartup, navigation: useNavigationData, secondary: secondaryFixture,
      }),
    })
    let fixtureScript = useFixture ? await installFixture() : null
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `
      globalThis.__correPerf = {
        documentId: Math.random().toString(36), lcpMs: 0, cls: 0, longTasks: 0, longTaskMs: 0, interactions: [],
        lcpCandidates: [], startup: {}, longTaskTrace: [], frames: [], eventTimings: [],
        shiftWindow: { total: 0, start: 0, last: 0 },
      }
      const perf = globalThis.__correPerf
      const observe = (type, callback, options = {}) => {
        if (!PerformanceObserver.supportedEntryTypes.includes(type)) return
        new PerformanceObserver((entries) => entries.getEntries().forEach(callback)).observe({ type, buffered: true, ...options })
      }
      observe('largest-contentful-paint', (entry) => {
        perf.lcpMs = entry.startTime
        if (!${traceStartup}) return
        const element = entry.element
        const url = entry.url ? new URL(entry.url, location.origin) : null
        perf.lcpCandidates.push({
          atMs: entry.startTime, renderMs: entry.renderTime, loadMs: entry.loadTime, area: entry.size,
          tag: element?.localName || null, id: element?.id || null,
          classList: element ? [...element.classList].slice(0, 12) : [],
          text: !url && element ? element.textContent.trim().slice(0, 100) : null,
          font: element ? getComputedStyle(element).fontFamily : null,
          image: url?.pathname || null,
          source: url?.pathname === '/_next/image' ? url.searchParams.get('url')?.split('?')[0] : null,
        })
      })
      observe('layout-shift', (entry) => {
        if (entry.hadRecentInput) return
        const window = perf.shiftWindow
        if (!window.total || entry.startTime - window.last > 1000 || entry.startTime - window.start > 5000) {
          window.start = entry.startTime
          window.total = 0
        }
        window.last = entry.startTime
        window.total += entry.value
        perf.cls = Math.max(perf.cls, window.total)
      })
      observe('longtask', (entry) => {
        perf.longTasks++
        perf.longTaskMs += entry.duration
        if (${traceStartup} && perf.longTaskTrace.length < 35) {
          perf.longTaskTrace.push({ startMs: entry.startTime, durationMs: entry.duration })
        }
      })
      observe('event', (entry) => {
        if (!entry.interactionId || perf.interactions.length >= 200) return
        perf.interactions.push(entry.duration)
        if (${traceStartup}) perf.eventTimings.push({
          name: entry.name, startMs: entry.startTime, inputDelayMs: entry.processingStart - entry.startTime,
          processingMs: entry.processingEnd - entry.processingStart, durationMs: entry.duration,
        })
      }, { durationThreshold: 16 })
      if (${traceStartup}) observe('long-animation-frame', (entry) => {
        if (perf.frames.length >= 40) return
        perf.frames.push({
          startMs: entry.startTime, durationMs: entry.duration, blockingMs: entry.blockingDuration,
          renderMs: entry.renderStart ? entry.startTime + entry.duration - entry.renderStart : 0,
          scripts: (entry.scripts || []).slice(0, 5).map((script) => {
            const url = script.sourceURL ? new URL(script.sourceURL, location.origin) : null
            return {
              path: url?.origin === location.origin ? url.pathname : null, invoker: script.invokerType,
              startMs: script.startTime, durationMs: script.duration, forcedStyleAndLayoutMs: script.forcedStyleAndLayoutDuration,
            }
          }),
        })
      })
      if (${traceStartup}) {
        const cliente = location.pathname === '/cliente'
        const control = cliente ? '#profissionais-corres' : '[data-tutorial="categorias"] button'
        const data = cliente ? '#profissionais-corres [role="status"]' : '[data-tutorial="lista-pedidos"]'
        let frame = null
        const mark = () => {
          frame = null
          const now = performance.now()
          if (document.querySelector('main[aria-busy="true"], [data-install-banner-block="auth-transition"]')) {
            perf.startup.gateVisibleMs ??= now
          }
          if (document.querySelector(control)) perf.startup.surfaceRenderedMs ??= now
          const element = document.querySelector(data)
          if (element && (cliente
            ? element.textContent.includes('Nenhum profissional encontrado')
            : element.textContent.includes('Nenhum trabalho para mostrar agora'))) {
            perf.startup.essentialEmptyRenderedMs ??= now
            observer.disconnect()
          }
        }
        const observer = new MutationObserver(() => {
          if (frame === null) frame = requestAnimationFrame(mark)
        })
        observer.observe(document, { childList: true, subtree: true, characterData: true })
      }
    ` })

    const evaluate = async (expression, awaitPromise = false) => {
      const { result, exceptionDetails } = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise })
      if (exceptionDetails) throw new Error('Avaliação no documento retornou erro')
      return result.value
    }
    const navigate = (url) => cdp.send('Page.navigate', { url: `${origin.origin}${url}` })
    const waitFor = (pathname) => until(() => evaluate(`location.pathname === ${JSON.stringify(pathname)} && document.readyState === 'complete' && document.body.innerText.length > 40`), `abrir ${pathname}`)
    const afterPaint = () => evaluate('new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))', true)
    if (testModeRouting) {
      try {
        await testModeRoutingInBrowser({
          cdp, evaluate, until, navigate, afterPaint,
          async changeFixtureAccount(secondary) {
            await cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: fixtureScript.identifier })
            secondaryFixture = secondary
            fixtureScript = await installFixture()
          },
        })
      } catch (error) {
        const page = await evaluate(`({
          path: location.pathname, heading: document.querySelector('h1')?.textContent,
          fixtureReady: Boolean(window.__correFixture),
        })`).catch(() => null)
        console.error(JSON.stringify({ page, exceptions: Object.fromEntries(exceptionTypes) }))
        throw error
      }
      return
    }
    const currentPerf = () => evaluate('globalThis.__correPerf')
    const mem = async () => {
      await cdp.send('HeapProfiler.collectGarbage')
      const { metrics } = await cdp.send('Performance.getMetrics')
      const wanted = ['JSHeapUsedSize', 'Nodes', 'JSEventListeners', 'Documents', 'Frames']
      return Object.fromEntries(metrics.filter((entry) => wanted.includes(entry.name)).map(({ name, value }) => [name, value]))
    }
    async function testFixtureTap(page) {
      const tutorialDismissed = await evaluate(`(() => {
        const intro = document.querySelector('[aria-modal="true"][aria-label="Assistente Corre Aqui"]');
        const later = [...(intro?.querySelectorAll('button') || [])].find((button) => button.textContent.trim() === 'Agora nao');
        if (!later) return false;
        later.click();
        return true;
      })()`)
      if (tutorialDismissed) {
        await until(() => evaluate('!document.querySelector(\'[aria-modal="true"][aria-label="Assistente Corre Aqui"]\')'), 'encerrar introdução do assistente')
        await afterPaint()
      }
      const target = await evaluate(`(() => {
        const cliente = ${page === '/cliente'};
        const targets = [...document.querySelectorAll(cliente
          ? 'input[aria-label="Buscar profissionais e serviços"]'
          : '[data-tutorial="categorias"] button:not([title="Todos"])')];
        let obscuredBy = null;
        for (const element of targets.filter((item) => item.offsetWidth > 0 && !item.disabled)) {
          if (!cliente && element.querySelector('span')?.classList.contains('ring-blue-500/45')) continue;
          element.scrollIntoView({ block: 'center', inline: 'nearest' });
          const rect = element.getBoundingClientRect();
          const x = Math.round(rect.x + rect.width / 2), y = Math.round(rect.y + rect.height / 2);
          const hit = document.elementFromPoint(x, y);
          if (!element.contains(hit)) {
            if (hit) obscuredBy ??= {
              tag: hit.localName,
              ariaModal: Boolean(hit.closest('[aria-modal="true"]')),
              classes: [...hit.classList].slice(0, 6),
            };
            continue;
          }
          const perf = window.__correPerf;
          const before = element.querySelector('span')?.className;
          element.addEventListener('pointerdown', (event) => {
            perf.tapInputMs = event.timeStamp;
            const verify = () => {
              const changed = cliente ? document.activeElement === element : before !== element.querySelector('span')?.className;
              if (changed) perf.tapPaintMs = performance.now() - perf.tapInputMs;
              else if (performance.now() - perf.tapInputMs < 5000) requestAnimationFrame(verify);
            };
            requestAnimationFrame(verify);
          }, { once: true });
          return { point: { x, y } };
        }
        return { point: null, obscuredBy };
      })()`)
      if (!target.point) return { tapToNextFrameMs: null, tapFailure: target.obscuredBy ?? 'target-unavailable', tutorialDismissed }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [target.point] })
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      const response = await until(() => evaluate('globalThis.__correPerf.tapPaintMs'), `resposta ao toque ${page}`, 5_000)
        .then(round).catch(() => null)
      if (response === null) {
        return { tapToNextFrameMs: null, tapFailure: await evaluate('Number.isFinite(globalThis.__correPerf.tapInputMs) ? "no-ui-change" : "no-pointer-event"'), tutorialDismissed }
      }
      await afterPaint()
      const timing = await evaluate(`(() => {
        const perf = globalThis.__correPerf
        const start = perf.tapInputMs
        const end = start + perf.tapPaintMs
        return {
          tapInputMs: start,
          events: perf.eventTimings.filter((entry) => entry.startMs >= start - 20 && entry.startMs <= end + 150),
          longTasks: perf.longTaskTrace.filter((entry) => entry.startMs <= end && entry.startMs + entry.durationMs >= start),
          frames: perf.frames.filter((entry) => entry.startMs <= end && entry.startMs + entry.durationMs >= start),
        }
      })()`)
      return { tapToNextFrameMs: response, tutorialDismissed, tapTiming: timing }
    }
    async function cold(page, selector) {
      network.clear()
      await navigate(page)
      await waitFor(page)
      if (selector) {
        await until(() => evaluate(`Boolean(document.querySelector(${JSON.stringify(selector)}))`), `renderizar ${page} com usuário sintético`)
      }
      await afterPaint()
      await delay(1_250)
      const data = await currentPerf()
      const firebaseFixture = useFixture ? await evaluate('globalThis.__correFixture') : null
      const rows = [...network.values()]
      const initialRequest = rows[0]?.start ?? 0
      const localRows = rows.filter((row) => row.local)
      const largest = (type) => localRows.filter((row) => row.type === type).sort((a, b) => b.size - a.size).slice(0, 4)
        .map(({ pathname, size, start }) => ({ pathname, bytes: size, startMs: round((start - initialRequest) * 1_000) }))
      const startupTrace = traceStartup ? {
        milestones: data.startup, lcpCandidates: data.lcpCandidates, longTasks: data.longTaskTrace,
        bodyFont: await evaluate('getComputedStyle(document.body).fontFamily'),
        timeline: rows.filter(({ pathname, type, size }) => ['Document', 'Font', 'Stylesheet', 'Image'].includes(type)
          || pathname.startsWith('/api/') || pathname === '/v1/accounts:lookup'
          || (type === 'Script' && size >= 7000)).slice(0, 45)
          .map(({ pathname, source, type, start, headersReceived, finished, status, size, initiator, method, priority, finalPriority }) => ({
            pathname, source, type, method, initiator, priority, finalPriority, status, bytes: size,
            startMs: round((start - initialRequest) * 1_000),
            headersMs: headersReceived ? round((headersReceived - initialRequest) * 1_000) : null,
            endMs: finished ? round((finished - initialRequest) * 1_000) : null,
          })),
        ...await testFixtureTap(page),
      } : null
      return {
        path: page, lcpMs: data.lcpMs ? round(data.lcpMs) : null, cls: round(data.cls), longTasks: data.longTasks,
        fcpMs: await evaluate('performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? null'),
        longTaskMs: round(data.longTaskMs), networkRequests: localRows.length,
        receivedBytes: localRows.reduce((sum, row) => sum + row.size, 0),
        javascriptBytes: localRows.filter(({ type }) => type === 'Script').reduce((sum, { size }) => sum + size, 0),
        imageBytes: localRows.filter(({ type }) => type === 'Image').reduce((sum, { size }) => sum + size, 0),
        largestImages: largest('Image'),
        largestScripts: largest('Script'),
        ...(startupTrace ? { startupTrace } : {}),
        ...(useFixture ? { firebaseFixture } : {}),
      }
    }

    async function captureImageTrace(runPage) {
      if (!traceImage) return runPage()
      const imageEvents = []
      let done = false
      cdp.on('Tracing.tracingComplete', () => { done = true })
      cdp.on('Tracing.dataCollected', ({ value }) => {
        for (const { name, ph, ts, dur, args } of value) {
          if (!/ImageDecode|Decode Image|PaintImage/.test(name)) continue
          const data = args?.data || args || {}
          const url = data.url ? new URL(data.url, origin) : null
          imageEvents.push({
            name, phase: ph, timestamp: ts, durationMs: round((dur || 0) / 1000),
            path: url?.origin === origin.origin ? url.pathname : null,
            nodeId: data.nodeId ?? null, pixelRefId: data.pixelRefId ?? null,
          })
        }
      })
      await cdp.send('Tracing.start', { categories: 'devtools.timeline,disabled-by-default-devtools.timeline' })
      let result
      try { result = await runPage() } finally { await cdp.send('Tracing.end') }
      await until(async () => done, 'coletar trace de decodificação', 5000)
      result.startupTrace.imageEvents = imageEvents
      return result
    }

    const coldPages = []
    if (authenticatedNavigation) {
      // The navigation fixture has a synthetic order and its timings are a separate experiment.
    } else if (useFixture) {
      for (let i = 0; i < repeats; i++) {
        coldPages.push(
          await captureImageTrace(() => cold('/cliente', '#profissionais-corres')),
          await captureImageTrace(() => cold('/corre', 'button[aria-label="Trocar modo"]')),
        )
      }
    } else {
      coldPages.push(await cold('/'), await cold('/login'))
    }
    let mapSmoke = null
    if (smokeMap) {
      const loadedBefore = await evaluate('Boolean(document.querySelector(".leaflet-container"))')
      await evaluate('document.querySelector(\'button[title="Pedidos no mapa"]\')?.click()')
      mapSmoke = await until(() => evaluate(`(() => {
        const map = document.querySelector('.leaflet-container');
        if (!map) return null;
        const { backgroundColor, fontFamily } = getComputedStyle(map);
        return { loadedBefore: ${loadedBefore}, backgroundColor, fontFamily };
      })()`), 'renderizar mapa sob demanda com usuário sintético', 10_000)
        .catch(() => ({ loadedBefore, failed: true }))
    }
    const authenticatedJourney = authenticatedNavigation
      ? await benchmarkAuthenticatedNavigation({ cdp, evaluate, until, navigate, afterPaint })
      : null
    // Warm stress exercise separates navigation cost from repeated slow-network downloads.
    await cdp.send('Network.emulateNetworkConditions', fast)
    await cdp.send('Network.setCacheDisabled', { cacheDisabled: false })
    network.clear()
    const heapBefore = await mem()
    const navigationMs = []
    const interactionMs = []
    let documentChanges = 0
    const stressStarted = performance.now()

    async function step(pathname, action) {
      const previous = await currentPerf()
      const start = performance.now()
      await action()
      await waitFor(pathname)
      await afterPaint()
      navigationMs.push(performance.now() - start)
      const current = await currentPerf()
      if (previous.documentId !== current.documentId) documentChanges++
      else interactionMs.push(...current.interactions.slice(previous.interactions.length))
    }

    for (let cycle = 0; !useFixture && cycle < cycles; cycle++) {
      if (enduranceMinutes) {
        const offset = (cycle / cycles) * enduranceMinutes * 60_000
        await delay(Math.max(0, stressStarted + offset - performance.now()))
      }
      const destination = cycle % 2 === 0 ? '/termos' : '/privacidade'
      await step(destination, async () => {
        const point = await until(() => evaluate(`(() => {
          const link = document.querySelector('a[href=${JSON.stringify(destination)}]');
          if (!link) return null;
          link.scrollIntoView({ block: 'nearest' });
          const { x, y, width, height } = link.getBoundingClientRect();
          return { x: x + width / 2, y: y + height / 2 };
        })()`), `localizar link ${destination}`)
        for (const [type, buttons] of [['mousePressed', 1], ['mouseReleased', 0]]) {
          await cdp.send('Input.dispatchMouseEvent', { ...point, type, button: 'left', buttons, clickCount: 1 })
        }
      })
      await step('/login', () => evaluate('void history.back()'))
    }

    if (enduranceMinutes) {
      await delay(Math.max(0, stressStarted + enduranceMinutes * 60_000 - performance.now()))
    }
    const stressDuration = round(performance.now() - stressStarted)
    const stressBytes = [...network.values()].reduce((sum, row) => sum + row.size, 0)
    const heapWarm = await mem()
    await cdp.send('Page.setWebLifecycleState', { state: 'frozen' })
    await delay(300)
    await cdp.send('Page.setWebLifecycleState', { state: 'active' })
    await waitFor(useFixture ? '/corre' : '/login')
    await cdp.send('Network.emulateNetworkConditions', { ...fast, offline: true })
    const offlineStatus = await until(() => evaluate('!navigator.onLine'), 'detectar modo offline')
    const offlineDocument = (await currentPerf()).documentId
    await cdp.send('Network.emulateNetworkConditions', fast)
    const onlineStatus = await until(() => evaluate('navigator.onLine'), 'detectar retorno online')
    const sameDocumentAfterReconnect = offlineDocument === (await currentPerf()).documentId
    const serviceWorker = await evaluate(`Boolean(navigator.serviceWorker?.controller)`)
    let offlinePageShown = null
    let onlineNavigationRecovered = null
    if (!useFixture && simulatedLink) {
      simulatedLink.setConnected(false)
      await navigate('/seguranca?corre-perf-offline=1')
      offlinePageShown = await until(() => evaluate('document.querySelector("h1")?.textContent === "Sem conexão"'), 'exibir aviso offline', 5000)
        .catch(() => false)
      simulatedLink.setConnected(true)
      await navigate('/login')
      onlineNavigationRecovered = await waitFor('/login')
    }
    const p = (values, percentile) => round(values.toSorted((a, b) => a - b)[Math.ceil(values.length * percentile) - 1] ?? 0)
    console.log(JSON.stringify({
      build: process.env.CORRE_PERF_BUILD_ID || 'not-specified', chrome: (await browser.send('Browser.getVersion')).product,
      viewport: '390x844', cpuThrottle: 4, coldNetwork: '150 ms RTT, 1.6 Mbps download, 750 kbps upload',
      environment: useFixture ? 'firebase-wire-fixture' : 'public-pages',
      coldPages, ...(mapSmoke ? { mapSmoke } : {}), ...(authenticatedJourney ? { authenticatedJourney } : {}),
      warmNavigation: useFixture ? null : { steps: navigationMs.length, durationMs: stressDuration, enduranceMinutes, receivedBytes: stressBytes,
        documentChanges, p50Ms: p(navigationMs, .5), p95Ms: p(navigationMs, .95),
        sameDocumentInteractionSamples: interactionMs.length, sampleP95Ms: interactionMs.length ? p(interactionMs, .95) : null },
      heapAfterGc: { before: heapBefore, after: heapWarm },
      connectivity: { freezeResume: true, offlineStatus, onlineStatus, sameDocumentAfterReconnect, serviceWorkerControlled: serviceWorker,
        offlinePageShown, onlineNavigationRecovered },
      faults: { ...faults, exceptionTypes: Object.fromEntries(exceptionTypes), failedLocalPaths: Object.fromEntries(failedLocalPaths) },
    }, null, 2))
  } finally {
    simulatedLink?.close()
    cdp?.close()
    if (browser) {
      await browser.send('Browser.close').catch(() => {})
      browser.close()
    }
    if (chrome.pid && chrome.exitCode === null && chrome.signalCode === null) {
      const closed = once(chrome, 'close')
      chrome.kill()
      await Promise.race([closed, delay(2_500)])
    }
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {})
  }
}

await run()
