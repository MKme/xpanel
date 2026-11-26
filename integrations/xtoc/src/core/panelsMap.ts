/** Offline operational map model. Geometry comes only from genuine saved app records. */
export type MapCoordinate = [number, number] // longitude, latitude
export type PanelMapRecord = { kind: string; id: string; revision?: string }
export type PanelMapFeature = { id: string; label?: string; kind: 'point' | 'route' | 'track' | 'area'; points: MapCoordinate[] }
export type PanelMapInput = { source: 'operational-vectors'; record: PanelMapRecord; target: { lat: number; lon: number; label: string }; position: { lat: number; lon: number; at: number } | null; features: PanelMapFeature[]; elapsedSeconds?: number }
export type PanelMapSnippet = { version: 1; source: 'operational-vectors'; label: string; width: 304; height: 80; northUp: true; status: 'current' | 'stale' | 'waiting'; gpsAt: number; record: PanelMapRecord; target: [number, number]; position?: [number, number]; scale: { pixels: number; label: string }; segments: { kind: string; points: [number, number, number, number] }[]; markers: { x: number; y: number; label: string }[]; visualRevision: string }
const valid = (p: unknown): p is MapCoordinate => Array.isArray(p) && p.length >= 2 && typeof p[0] === 'number' && Number.isFinite(p[0]) && Math.abs(p[0]) <= 180 && typeof p[1] === 'number' && Number.isFinite(p[1]) && Math.abs(p[1]) <= 90
const delta = (lon: number, origin: number) => ((lon - origin + 540) % 360) - 180
const metres = (p: MapCoordinate, origin: MapCoordinate): [number, number] => [delta(p[0], origin[0]) * 111195 * Math.max(.01, Math.cos(origin[1] * Math.PI / 180)), (p[1] - origin[1]) * 111195]
const sample = (points: MapCoordinate[], count: number): MapCoordinate[] => points.length <= count ? points.map(p => [p[0], p[1]]) : Array.from({ length: count }, (_, i) => points[Math.floor(i * (points.length - 1) / (count - 1))]).map(p => [p[0], p[1]])
export function mapFeatures(value: { id: string; label?: string; geometry?: { type: string; coordinates: unknown } }, kind?: PanelMapFeature['kind']): PanelMapFeature[] {
  const geometry = value.geometry
  if (!geometry) return []
  const make = (points: unknown, suffix = '', type = kind): PanelMapFeature[] => {
    if (!Array.isArray(points) || !points.every(valid) || points.length < (type === 'point' ? 1 : 2)) return []
    return [{ id: (value.id + suffix).slice(0, 512), label: String(value.label || '').slice(0, 32), kind: type || 'route', points: sample(points as MapCoordinate[], 32) }]
  }
  if (geometry.type === 'Point' && valid(geometry.coordinates)) return make([geometry.coordinates], '', kind || 'point')
  if (geometry.type === 'LineString') return make(geometry.coordinates)
  if (geometry.type === 'Polygon' && Array.isArray(geometry.coordinates)) return make(geometry.coordinates[0], '', 'area')
  if (geometry.type === 'MultiLineString' && Array.isArray(geometry.coordinates)) return geometry.coordinates.slice(0, 3).flatMap((points, i) => make(points, ':' + i))
  if (geometry.type === 'MultiPolygon' && Array.isArray(geometry.coordinates)) return geometry.coordinates.slice(0, 2).flatMap((polygon, i) => Array.isArray(polygon) ? make(polygon[0], ':' + i, 'area') : [])
  return []
}
export function operationalMapInput(record: PanelMapRecord, target: PanelMapInput['target'], position: PanelMapInput['position'] | undefined, features: PanelMapFeature[], now = Date.now()): PanelMapInput | undefined {
  if (!record.revision || !valid([target.lon, target.lat])) return undefined
  const origin: MapCoordinate = [target.lon, target.lat]
  const fix = position && valid([position.lon, position.lat]) && Number.isFinite(position.at) && position.at > 0 && position.at <= now + 5000 ? { lat: position.lat, lon: position.lon, at: position.at } : null
  const endpoint = fix ? metres([fix.lon, fix.lat], origin) : [0, 0]
  const radius = Math.max(1000, Math.hypot(...endpoint) * 2)
  const candidates = features.filter(f => {
    if (!f.points.length || !f.points.every(valid)) return false
    const points = f.points.map(p => metres(p, origin)), xs = points.map(p => p[0]), ys = points.map(p => p[1])
    return Math.min(...xs) <= radius && Math.max(...xs) >= -radius && Math.min(...ys) <= radius && Math.max(...ys) >= -radius
  })
  const nearby: PanelMapFeature[] = []
  // Retain available kinds before dense layer collections can consume the bounded canvas.
  for (const kind of ['route', 'area', 'track', 'point']) { const first = candidates.find(feature => feature.kind === kind); if (first) nearby.push(first) }
  for (const feature of candidates) if (!nearby.includes(feature) && nearby.length < 8) nearby.push(feature)
  let budget = 96
  const bounded: PanelMapFeature[] = []
  for (const [index, feature] of nearby.entries()) {
    const allowance = Math.floor(budget / (nearby.length - index))
    const points = sample(feature.points, Math.min(feature.kind === 'point' ? 1 : 32, allowance))
    if (!points.length) continue
    budget -= points.length
    bounded.push({ id: String(feature.id).slice(0, 512), label: String(feature.label || '').slice(0, 32), kind: feature.kind, points })
  }
  return { source: 'operational-vectors', record: { ...record }, target: { lat: target.lat, lon: target.lon, label: target.label.slice(0, 32) }, position: fix, features: bounded }
}
function clipped(a: [number, number], b: [number, number]): [number, number, number, number] | undefined {
  let x0 = a[0], y0 = a[1], x1 = b[0], y1 = b[1]
  const code = (x: number, y: number) => (x < 3 ? 1 : x > 300 ? 2 : 0) | (y < 12 ? 4 : y > 67 ? 8 : 0)
  for (let i = 0; i < 10; i++) {
    const c0 = code(x0, y0), c1 = code(x1, y1)
    if (!(c0 | c1)) return [x0, y0, x1, y1].map(Math.round) as [number, number, number, number]
    if (c0 & c1) return undefined
    const c = c0 || c1
    let x: number, y: number
    if (c & 8) { y = 67; x = x0 + (x1 - x0) * (67 - y0) / (y1 - y0) }
    else if (c & 4) { y = 12; x = x0 + (x1 - x0) * (12 - y0) / (y1 - y0) }
    else if (c & 2) { x = 300; y = y0 + (y1 - y0) * (300 - x0) / (x1 - x0) }
    else { x = 3; y = y0 + (y1 - y0) * (3 - x0) / (x1 - x0) }
    if (c === c0) { x0 = x; y0 = y } else { x1 = x; y1 = y }
  }
}
export function projectOperationalMap(input: PanelMapInput, now = Date.now(), sourceOnline = true): PanelMapSnippet {
  const origin: MapCoordinate = [input.target.lon, input.target.lat], endpoint = input.position ? metres([input.position.lon, input.position.lat], origin) : null
  const radius = Math.max(1000, endpoint ? Math.hypot(...endpoint) * 2 : 1000)
  const fit = [[0, 0], ...(endpoint ? [endpoint] : []), ...input.features.flatMap(f => f.points.map(p => metres(p, origin)).filter(p => Math.hypot(...p) <= radius))]
  const xs = fit.map(p => p[0]), ys = fit.map(p => p[1]), xmin = Math.min(...xs), xmax = Math.max(...xs), ymin = Math.min(...ys), ymax = Math.max(...ys)
  const scale = Math.max((xmax - xmin) / 280, (ymax - ymin) / 50, 1)
  const pixel = (p: MapCoordinate): [number, number] => { const m = metres(p, origin); return [152 + (m[0] - (xmin + xmax) / 2) / scale, 40 - (m[1] - (ymin + ymax) / 2) / scale] }
  const round = (p: [number, number]): [number, number] => [Math.round(p[0]), Math.round(p[1])]
  const segments: PanelMapSnippet['segments'] = [], markers: PanelMapSnippet['markers'] = []
  for (const feature of input.features) {
    const points = feature.points.map(pixel)
    if (feature.kind === 'point') { const p = points[0]; if (p && p[0] >= 3 && p[0] <= 300 && p[1] >= 12 && p[1] <= 67) markers.push({ x: Math.round(p[0]), y: Math.round(p[1]), label: feature.label || '' }) }
    else for (let i = 1; i < points.length; i++) { const segment = clipped(points[i - 1], points[i]); if (segment) segments.push({ kind: feature.kind, points: segment }) }
  }
  const amount = scale * 48, magnitude = 10 ** Math.floor(Math.log10(amount)), unit = amount / magnitude, metresBar = (unit >= 5 ? 5 : unit >= 2 ? 2 : 1) * magnitude
  const gpsAt = input.position?.at || 0, status = !gpsAt ? 'waiting' : sourceOnline && now >= gpsAt && now - gpsAt <= 60000 ? 'current' : 'stale'
  const result: PanelMapSnippet = { version: 1, source: input.source, label: 'OFFLINE OPERATIONAL VECTORS', width: 304, height: 80, northUp: true, status, gpsAt, record: { ...input.record }, target: round(pixel(origin)), ...(input.position ? { position: round(pixel([input.position.lon, input.position.lat])) } : {}), scale: { pixels: Math.round(metresBar / scale), label: metresBar >= 1000 ? (metresBar / 1000) + ' km' : metresBar + ' m' }, segments: segments.slice(0, 88), markers: markers.slice(0, 8), visualRevision: '' }
  result.visualRevision = JSON.stringify([result.target, result.position, result.status, result.scale, result.segments, result.markers])
  return result
}

