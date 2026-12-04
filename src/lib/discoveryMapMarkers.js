import { mapPoint } from './mapNavigationResources.js'

const MARKER_CELL_SIZE = 64

export function groupDiscoveryMarkers(markers, project) {
  const groups = new Map()
  for (const marker of markers) {
    const point = mapPoint(marker.lat, marker.lng)
    if (!point || (point[0] === 0 && point[1] === 0)) continue
    const pixel = project(point)
    const key = Math.floor(pixel.x / MARKER_CELL_SIZE) + ':' + Math.floor(pixel.y / MARKER_CELL_SIZE)
    if (!groups.has(key)) groups.set(key, { key, point, items: [] })
    groups.get(key).items.push(marker)
  }
  return [...groups.values()]
}
