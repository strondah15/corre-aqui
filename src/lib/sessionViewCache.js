// Keep navigation state in memory for the lifetime of the signed-in view.
export function createSessionViewCache(now = Date.now) {
  const entries = new Map()

  return {
    get(key) {
      const entry = entries.get(key)
      return entry && entry.until > now() ? entry.value : null
    },
    set(key, value, ttl) {
      entries.delete(key)
      entries.set(key, { value, until: now() + ttl })
      while (entries.size > 10) entries.delete(entries.keys().next().value)
    },
    delete(key) {
      entries.delete(key)
    },
    clear() {
      entries.clear()
    },
  }
}
