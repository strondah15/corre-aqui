export const AUTH_STARTUP_TIMEOUT_MS = 12000

export function shouldFinishAuthStartup({
  authResolved = false,
  redirectResolved = false,
  timedOut = false,
} = {}) {
  return Boolean(timedOut || (authResolved && redirectResolved))
}

export function usesAppLoginGate(pathname) {
  const path = String(pathname || '').replace(/\/+$/, '') || '/'
  return ['/', '/cliente', '/corre', '/corre/agenda', '/corre/inbox', '/corre/seguranca', '/criar-pedido', '/mapa'].includes(path)
    || /^\/(?:chat|pedido)\/[^/]+$/.test(path)
}

export function skipsStartupSplash(pathname) {
  const path = String(pathname || '').replace(/\/+$/, '')
  return path === '/cliente' || path === '/corre' || path.startsWith('/chat/')
}
