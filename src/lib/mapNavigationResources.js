const ROUTE_LIMIT = 8
const CAMERA_LIMIT = 8
const MAX_CACHED_ROUTE_POINTS = 4_000
const ROUTE_TTL_MS = 5 * 60_000
const ROUTE_TIMEOUT_MS = 8_000
const OSRM = 'https://router.project-osrm.org/route/v1/driving/'

function coordinate(value, max) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return NaN
  const number = Number(value)
  return Math.abs(number) <= max ? number : NaN
}

export function mapPoint(lat, lng) {
  const latitude = coordinate(lat, 90)
  const longitude = coordinate(lng, 180)
  return Number.isFinite(latitude) && Number.isFinite(longitude) ? [latitude, longitude] : null
}

function remember(cache, key, value, limit) {
  cache.delete(key)
  cache.set(key, value)
  if (cache.size > limit) cache.delete(cache.keys().next().value)
}

export function routeCoordinates(start, destination) {
  return start && destination ? `${start[1]},${start[0]};${destination[1]},${destination[0]}` : ''
}

export function createMapNavigationResources({
  now = Date.now,
  request = (...args) => fetch(...args),
  minRequestIntervalMs = 0,
} = {}) {
  const routes = new Map()
  const pending = new Map()
  const cameras = new Map()
  let lastRequestAt = -Infinity

  async function fetchRoute(coords, controller) {
    const timeout = setTimeout(() => controller.abort(), ROUTE_TIMEOUT_MS)
    try {
      const response = await request(OSRM + coords + '?overview=simplified&geometries=geojson&generate_hints=false', {
        signal: controller.signal,
        cache: 'no-store',
      })
      if (!response.ok) throw new Error('map_route_unavailable')
      const data = await response.json()
      if (controller.signal.aborted) throw new Error('map_route_cancelled')
      const route = data.code === 'Ok' ? data.routes?.[0] : null
      const coordinates = route?.geometry?.coordinates
      if (!Array.isArray(coordinates) || coordinates.length < 2) throw new Error('map_route_unavailable')
      const positions = coordinates.map((point) => Array.isArray(point) && mapPoint(point[1], point[0]))
      if (positions.some((point) => !point)) throw new Error('map_route_unavailable')
      return {
        positions,
        distKm: Number.isFinite(route.distance) ? route.distance / 1_000 : null,
        durMin: Number.isFinite(route.duration) ? route.duration / 60 : null,
      }
    } finally {
      clearTimeout(timeout)
    }
  }

  return {
    getCamera(key) {
      const camera = cameras.get(key)
      if (camera) remember(cameras, key, camera, CAMERA_LIMIT)
      return camera
    },
    saveCamera(key, camera) {
      remember(cameras, key, camera, CAMERA_LIMIT)
    },
    acquireRoute(coords) {
      const cached = routes.get(coords)
      if (cached && now() < cached.expiresAt) {
        remember(routes, coords, cached, ROUTE_LIMIT)
        return { promise: Promise.resolve(cached.route), release() {} }
      }
      routes.delete(coords)
      let entry = pending.get(coords)
      if (!entry) {
        const requestedAt = now()
        if (requestedAt - lastRequestAt < minRequestIntervalMs) {
          return { promise: Promise.reject(new Error('map_route_cooldown')), release() {} }
        }
        lastRequestAt = requestedAt
        const controller = new AbortController()
        entry = { controller, consumers: 0 }
        pending.set(coords, entry)
        const active = entry
        entry.promise = fetchRoute(coords, controller).then((route) => {
          if (pending.get(coords) === active && route.positions.length <= MAX_CACHED_ROUTE_POINTS) {
            remember(routes, coords, { route, expiresAt: now() + ROUTE_TTL_MS }, ROUTE_LIMIT)
          }
          return route
        }).finally(() => {
          if (pending.get(coords) === active) pending.delete(coords)
        })
      }
      entry.consumers++
      let released = false
      return {
        promise: entry.promise,
        release() {
          if (released) return
          released = true
          entry.consumers--
          if (!entry.consumers && pending.get(coords) === entry) {
            pending.delete(coords)
            entry.controller.abort()
          }
        },
      }
    },
    clear() {
      for (const entry of pending.values()) entry.controller.abort()
      pending.clear()
      routes.clear()
      cameras.clear()
    },
  }
}

export function createMapNavigationSession(auth, subscribeSessionEnding, resourceOptions) {
  let current
  const signedOutOwners = new WeakSet()

  function drop(session) {
    if (current !== session) return
    current = null
    session.stopAuth()
    session.stopEnding()
    session.resources.clear()
  }

  return {
    forUser(owner) {
      if (owner !== auth.currentUser || !owner || signedOutOwners.has(owner)) return null
      if (current?.owner === owner) return current.resources
      if (current) drop(current)
      const session = { owner, resources: createMapNavigationResources(resourceOptions) }
      current = session
      session.stopAuth = auth.onAuthStateChanged((user) => {
        if (user !== owner) drop(session)
      })
      session.stopEnding = subscribeSessionEnding(owner.uid, () => {
        signedOutOwners.add(owner)
        drop(session)
      })
      return session.resources
    },
  }
}
