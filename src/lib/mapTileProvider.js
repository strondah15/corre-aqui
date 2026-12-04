export const mapTileProvider = Object.freeze({
  url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
  attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  maxZoom: 19,
  detectRetina: false,
  noWrap: true,
  updateWhenIdle: true,
  updateWhenZooming: false,
  keepBuffer: 1,
  referrerPolicy: 'strict-origin-when-cross-origin',
})

export function observeMapTiles(notify = () => {}, slowAfterMs = 6000) {
  let timer
  let failed = 0
  let loaded = 0
  const clearPending = () => clearTimeout(timer)

  return {
    eventHandlers: {
      loading() {
        clearPending()
        failed = 0
        loaded = 0
        notify('loading')
        timer = setTimeout(() => notify('slow'), slowAfterMs)
      },
      tileload() { loaded += 1 },
      tileerror() { failed += 1 },
      load() {
        clearPending()
        notify(failed ? (loaded ? 'partial' : 'unavailable') : 'ready')
      },
    },
    dispose: clearPending,
  }
}
