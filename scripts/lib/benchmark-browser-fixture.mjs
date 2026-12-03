// Local-only wire fixtures for the built-in benchmark. Nothing is sent to Firebase.
const providerId = 'google.com'
const uid = 'performance-fixture'
const email = 'performance-fixture@example.invalid'
const displayName = 'Conta de Homologação Sintética'

const account = {
  localId: uid, email, displayName, emailVerified: true,
  providerUserInfo: [{ providerId, rawId: uid, email, displayName }],
}

function install(origin, authKey, user, uid, trace) {
  if (location.origin !== origin || window.top !== window) return
  const profile = { uid, nome: user.displayName, cadastroCompleto: true, cidade: 'Nova Iguaçu', estado: 'RJ' }
  const counters = { reads: 0, listens: 0, unlistens: 0, localWrites: 0, active: 0, peak: 0, bytes: 0, writeGroups: {} }
  globalThis.__correFixture = counters
  if (trace) counters.timeline = []
  const record = (event, reference = '') => {
    if (!trace || counters.timeline.length >= 60) return
    counters.timeline.push({ event, reference: String(reference).replaceAll(uid, '{fixture}'), ms: performance.now() })
  }
  localStorage.setItem(authKey, JSON.stringify(user))
  localStorage.setItem('firebase:previous_websocket_failure', 'false')
  localStorage.setItem('meuId', uid)
  localStorage.setItem(`cadastroCompleto:${uid}`, 'true')
  localStorage.setItem('viuBoasVindas', 'true')

  const points = {
    users: { [uid]: { ...profile, profile, settings: { work: { acceptNewServices: true } } } },
    publicProfiles: { [uid]: { ...profile, isProfissional: true, profCategorias: ['reparos'], profTitulo: 'Manutenção técnica' } },
  }
  const read = (path) => String(path || '').split('/').filter(Boolean).reduce((value, key) => value?.[key], points) ?? null
  const write = (path, value) => {
    const parts = String(path || '').split('/').filter(Boolean)
    const key = parts.pop()
    if (!key) return
    const parent = parts.reduce((data, part) => {
      if (!data[part] || typeof data[part] !== 'object') data[part] = {}
      return data[part]
    }, points)
    if (value === null) delete parent[key]
    else parent[key] = value
  }
  const resolveTimestamps = (value) => {
    if (!value || typeof value !== 'object') return value
    if (value['.sv'] === 'timestamp') return Date.now()
    if (Array.isArray(value)) return value.map(resolveTimestamps)
    return Object.fromEntries(Object.entries(value).map(([key, row]) => [key, resolveTimestamps(row)]))
  }

  globalThis.WebSocket = class FixtureSocket {
    subscriptions = new Set()
    closed = false

    constructor(url) {
      const domain = new URL(url).hostname
      if (domain !== 'corre-aqui-staging-default-rtdb.firebaseio.com') throw new Error('Fixture fora do host esperado')
      record('rtdb:socket_requested')
      setTimeout(() => {
        if (this.closed) return
        this.onopen?.()
        record('rtdb:connected')
        this.receive({ t: 'c', d: { t: 'h', d: { ts: Date.now(), v: '5', h: domain, s: 'fixture-session' } } })
      }, 5)
    }

    receive(message) {
      if (this.closed) return
      const data = JSON.stringify(message)
      counters.bytes += new TextEncoder().encode(data).length
      this.onmessage?.({ data })
    }

    send(message) {
      if (message === '0') return
      const { t, d } = JSON.parse(message)
      if (t === 'c' && d.t === 'p') {
        this.receive({ t: 'c', d: { t: 'o', d: {} } })
        return
      }
      if (t !== 'd') return
      const { r, a, b } = d
      const scope = `${b.p ?? ''}/${b.t ?? ''}`
      setTimeout(() => {
        if (this.closed) return
        let result = null
        if (a === 'g') { counters.reads++; result = read(b.p); record('rtdb:get_response', b.p) }
        if (a === 'q') {
          counters.listens++
          record('rtdb:listen_snapshot', b.p)
          if (!this.subscriptions.has(scope)) {
            this.subscriptions.add(scope)
            counters.active++
            counters.peak = Math.max(counters.active, counters.peak)
          }
          this.receive({ t: 'd', d: { a: 'd', b: { p: b.p, d: read(b.p), ...(typeof b.t === 'number' ? { t: b.t } : {}) } } })
        }
        if (a === 'n') {
          counters.unlistens++
          if (this.subscriptions.delete(scope)) counters.active--
        }
        if (['p', 'm', 'o', 'om', 'oc'].includes(a)) {
          counters.localWrites++
          const path = String(b.p ?? '/').replaceAll(uid, '{fixture}')
          const fields = Object.keys(b.d || {}).sort().slice(0, 8).map((field) => field.replaceAll(uid, '{fixture}')).join(',')
          const group = `${a} ${path}${fields ? ` (${fields})` : ''}`
          counters.writeGroups[group] = (counters.writeGroups[group] ?? 0) + 1
          if (a === 'p' || a === 'm') record('rtdb:write_ack', b.p)
        }
        if (a === 'p' || a === 'm') {
          const applied = resolveTimestamps(b.d)
          if (a === 'p') write(b.p, applied)
          else for (const [path, value] of Object.entries(applied ?? {})) write(`${b.p}/${path}`, value)
          this.receive({ t: 'd', d: { a: a === 'p' ? 'd' : 'm', b: { p: b.p, d: applied } } })
        }
        if (typeof r === 'number') this.receive({ t: 'd', d: { r, b: { s: 'ok', d: result } } })
      }, 5)
    }

    close() {
      if (this.closed) return
      this.closed = true
      counters.active -= this.subscriptions.size
      this.subscriptions.clear()
      this.onclose?.()
    }
  }
}

export function browserFixtureSource(origin, { trace = false } = {}) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url')
  const apiKey = 'offline-build-only'
  const seconds = Math.floor(Date.now() / 1_000)
  const accessToken = `${encode({ alg: 'none' })}.${encode({ sub: uid, user_id: uid, iat: seconds, exp: seconds + 3600, auth_time: seconds, firebase: { sign_in_provider: providerId } })}.local-fixture`
  const user = {
    uid, email, displayName, emailVerified: true, isAnonymous: false,
    providerData: [{ providerId, uid, email, displayName }],
    stsTokenManager: { refreshToken: 'not-a-real-token', accessToken, expirationTime: (seconds + 3600) * 1000 },
  }
  return `(${install.toString()})(${JSON.stringify(origin)}, ${JSON.stringify(`firebase:authUser:${apiKey}:[DEFAULT]`)}, ${JSON.stringify(user)}, ${JSON.stringify(uid)}, ${trace === true});`
}

export function browserFixtureResponse(request, origin) {
  const url = new URL(request.url)
  if (url.origin === 'https://identitytoolkit.googleapis.com' && url.pathname === '/v1/accounts:lookup') return { users: [account] }
  if (url.origin === origin && url.pathname === '/api/professional-search') return { data: { results: [], cursor: null } }
  return null
}
