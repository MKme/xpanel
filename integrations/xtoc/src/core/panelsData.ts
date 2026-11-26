import { mapFeatures, operationalMapInput, type PanelMapFeature } from './panelsMap'
import { sha256 } from '@noble/hashes/sha2.js'
import type { TeamMember, Squad, PacketRecord } from './types'
import type { PanelAttention, PanelBinding, PanelCommand, PanelConfiguration, PanelFrame, PanelFrames, PanelProfile, PanelRecord, PanelSettings, PanelSendContext } from './panelsModel'
import { bindingForRole, configurePanelFrame, panelAge } from './panelsModel'
import { mcpRecordRevision, requireMcpRecordRevision } from './mcpRecordRevision'
import type { PowerAsset } from './power/model'
import { reading, summarizePower } from './power/model'
import type { InventoryState } from './inventory/store'
import { available, displayQuantity, project, requestBalance, stockKey, type Projection } from './inventory/model'
import { parsePacket } from './packet'

export type PanelSourceChoice = { role: PanelProfile; sourceType: string; sourceId: string; label: string; detail?: string }
export type DisplayPosition = { lat: number; lon: number; at: number; heading?: number; source: 'browser' | 'external' }
type Task = { rec: PacketRecord; t?: number; src: number; dst: number; note: string; dueAt?: number; lat?: number; lon?: number }
type Message = { rec: PacketRecord; t?: number; src: number; dst: number; text: string }
type Waypoint = { id: string; label: string; lat: number; lon: number; at: number; record: unknown }
export type PanelData = { mapFeatures?: PanelMapFeature[]; now: number; members: TeamMember[]; squads: Squad[]; tasks: Task[]; messages: Message[]; waypoints: Waypoint[]; power: PowerAsset[]; inventory?: InventoryState; projection: Projection; actor: string; choices: PanelSourceChoice[]; position?: DisplayPosition; attention?: PanelAttention[]; sensors: import('./sensors/types').SensorNode[]; sendContext?: PanelSendContext; unread?: number }
let appPosition: DisplayPosition | undefined, browserPosition: DisplayPosition | undefined
let browserPower: PowerAsset[] = []
let powerSnapshot: import('./power/workspace').PowerSnapshot | null = null, powerFetchAt = 0, powerFetching: Promise<void> | undefined
const POWER_ACKS = 'xtoc.panels.operator.v2', POWER_HISTORY = 'xtoc.panels.power-history.v1'
type PowerPoint = { at: number; value: number; metric: 'inputW' | 'outputW' }
function warningAcks(): Record<string, number> { try { return JSON.parse(localStorage.getItem(POWER_ACKS) || '{}').acks || {} } catch { return {} } }
function powerRevision(asset: PowerAsset): string { return mcpRecordRevision({ id: asset.id, readings: asset.readings }) }
function warningFor(asset: PowerAsset, now: number): string {
  const pct = reading(asset, 'batteryPct', now), temperature = reading(asset, 'temperatureC', now)
  return [pct !== null && pct <= 20 ? `Battery ${pct}%` : '', temperature !== null && temperature >= 60 ? `Temperature ${temperature}°C` : ''].filter(Boolean).join(' · ')
}
function powerTrend(asset: PowerAsset, now: number): PanelFrame['trend'] {
  const metric: 'inputW' | 'outputW' = reading(asset, 'outputW', now) !== null ? 'outputW' : 'inputW', value = reading(asset, metric, now), at = asset.readings[metric]?.at
  if (value == null || !at) return undefined
  let histories: Record<string, PowerPoint[]> = {}
  try { histories = JSON.parse(localStorage.getItem(POWER_HISTORY) || '{}') } catch { /* A new real observation starts a fresh series. */ }
  const rows = (histories[asset.id] || []).filter(row => Number.isFinite(row.at) && Number.isFinite(row.value) && row.metric === metric).sort((a, b) => a.at - b.at)
  if (!rows.length || at > rows[rows.length - 1].at) { histories[asset.id] = [...rows, { at, value, metric }].slice(-120); try { localStorage.setItem(POWER_HISTORY, JSON.stringify(histories)) } catch { /* Live readings remain usable with a full history store. */ } }
  const current = histories[asset.id] || rows, tail: PowerPoint[] = []
  for (let index = current.length - 1; index >= 0 && tail.length < 24; index--) { if (tail.length && tail[0].at - current[index].at > 90000) break; tail.unshift(current[index]) }
  return tail.length >= 2 ? { label: metric === 'outputW' ? 'Equipment output' : 'Equipment input', unit: 'W', values: tail.map(row => row.value) } : undefined
}
export function powerPanelAttention(assets: PowerAsset[], now: number): PanelAttention[] {
  const acks = warningAcks()
  return assets.flatMap(asset => { const message = warningFor(asset, now); if (!message) return []; const revision = powerRevision(asset), acknowledged = !!acks[`power:${asset.id}:${revision}`], pct = reading(asset, 'batteryPct', now); return [{ label: asset.label, message, severity: 'High', receivedAt: Math.max(...Object.values(asset.readings).map(value => value?.at || 0)), acknowledged, test: false, category: 'Power warning', statusLabel: acknowledged ? 'Locally acknowledged' : 'Equipment needs attention', priority: acknowledged ? 10 : pct !== null && pct <= 5 ? 92 : 89, needsAttention: !acknowledged, record: { kind: 'power-asset', id: asset.id, revision } }] })
}
const clean = (value: unknown, max = 72) => String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max)
const hash = (value: string) => Array.from(sha256(new TextEncoder().encode(value)).slice(0, 12), byte => byte.toString(16).padStart(2, '0')).join('')
const record = (kind: string, id: string, value?: unknown): PanelRecord => ({ kind, id, ...(value === undefined ? {} : { revision: mcpRecordRevision(value) }) })
const finitePosition = (value: unknown): value is DisplayPosition => {
  const p = value as DisplayPosition
  return !!p && Number.isFinite(p.lat) && Math.abs(p.lat) <= 90 && Number.isFinite(p.lon) && Math.abs(p.lon) <= 180 && Number.isFinite(p.at) && p.at > 0 && p.at <= Date.now() + 5000
}
export function getDisplayPosition(): DisplayPosition | undefined {
  return appPosition && (!browserPosition || appPosition.at >= browserPosition.at) ? appPosition : browserPosition
}
export function startPanelSourceFeeds(): () => void {
  let watch: number | undefined, active = true
  const position = (event: Event) => { const value = (event as CustomEvent).detail; if (finitePosition(value)) appPosition = { lat: value.lat, lon: value.lon, at: value.at, ...(Number.isFinite(value.heading) ? { heading: value.heading } : {}), source: value.source === 'external' ? 'external' : 'browser' } }
  const power = (event: Event) => { const value = (event as CustomEvent).detail; if (Array.isArray(value?.assets)) browserPower = value.assets.filter((asset: PowerAsset) => !asset.example && typeof asset.id === 'string' && asset.readings).slice(0, 100) }
  window.addEventListener('xsuite:display-position', position); window.addEventListener('xsuite:display-power', power)
  void navigator.permissions?.query({ name: 'geolocation' }).then(permission => { if (active && permission.state === 'granted') watch = navigator.geolocation.watchPosition(p => { browserPosition = { lat: p.coords.latitude, lon: p.coords.longitude, at: p.timestamp, ...(p.coords.heading == null ? {} : { heading: p.coords.heading }), source: 'browser' } }, () => {}, { maximumAge: 30000, enableHighAccuracy: true }) }).catch(() => {})
  return () => { active = false; window.removeEventListener('xsuite:display-position', position); window.removeEventListener('xsuite:display-power', power); if (watch !== undefined) navigator.geolocation.clearWatch(watch) }
}
export async function requestDisplayPosition(prompt = false): Promise<DisplayPosition> {
  const saved = getDisplayPosition()
  if (saved && Date.now() - saved.at <= 30000) return saved
  if (!prompt && (await navigator.permissions?.query({ name: 'geolocation' }).catch(() => undefined))?.state !== 'granted') throw new Error('Allow location in Panels or the Tactical Map before sending a position.')
  const p = await new Promise<GeolocationPosition>((resolve, reject) => navigator.geolocation.getCurrentPosition(resolve, reject, { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 }))
  browserPosition = { lat: p.coords.latitude, lon: p.coords.longitude, at: p.timestamp, ...(p.coords.heading == null ? {} : { heading: p.coords.heading }), source: 'browser' }
  return browserPosition
}
export async function decodePanelRecord(rec: PacketRecord, template: number): Promise<unknown> {
  const [{ parsePacket }, { unwrapSecureSessionPacketForDecode }, { decodeTemplatePlainBytes }, { decodeBase64Url }] = await Promise.all([import('./packet'), import('./secureSession'), import('./secureTemplates'), import('./base64url')])
  const outer = parsePacket(rec.raw); if (!outer) throw new Error('The source packet is invalid.')
  const packet = unwrapSecureSessionPacketForDecode(outer).parsed
  if (packet.templateId !== template) throw new Error('The displayed source changed packet type.')
  if (packet.mode === 'C') return decodeTemplatePlainBytes(template, decodeBase64Url(packet.payload))
  if (packet.kid == null) throw new Error('This source has no usable team key ID.')
  const [{ getTeamKey }, { getTeamId }, { makeSecureAad, decodeSecurePayload }] = await Promise.all([import('./db'), import('./team'), import('./securePacket')])
  const key = await getTeamKey(getTeamId(), packet.kid)
  if (!key) throw new Error('Install the source team key in Secure Keys to use this packet.')
  return decodeTemplatePlainBytes(template, decodeSecurePayload(packet.payload, key.keyB64Url, makeSecureAad(packet.version, packet.templateId, packet.mode, packet.id, packet.part, packet.total, packet.kid)))
}
export async function loadPanelData(settings?: PanelSettings): Promise<PanelData> {
  const db = await import('./db')
  const [members, squads, taskPackets, messagePackets, layers, packetPower, inventory, sensors] = await Promise.all([db.listMembers(), db.listSquads(), db.listPacketsByTemplate(3, 200), db.listPacketsByTemplate(13, 100), db.listKmlLayers(), import('./power/packetSources').then(module => module.loadPowerPacketSources()).catch(() => []), import('./inventory/store').then(module => module.inventoryStore().read()).catch(() => undefined), (async () => { const [{ listSensorProfiles, listSensorReviews }, { loadSensorObservations }, { projectSensorNodes }] = await Promise.all([import('./sensors/store'), import('./sensors/integration'), import('./sensors/projection')]); const [profiles, observations, reviews] = await Promise.all([listSensorProfiles(), loadSensorObservations(), listSensorReviews()]); return projectSensorNodes(profiles, observations, reviews) })()])
  const workspace = await import('./power/workspace'), auto = await import('./power/autoSetup')
  if (!powerFetching && Date.now() - powerFetchAt > 5000) {
    powerFetchAt = Date.now()
    powerFetching = workspace.helperRequest(workspace.loadWorkspace().helperUrl, '/api/power').then(value => { powerSnapshot = workspace.validateSnapshot(value) }).catch(() => {}).finally(() => { powerFetching = undefined })
  }
  const combined = (await import('./power/packetSources')).mergePowerSources(powerSnapshot, packetPower)
  const configs = workspace.loadWorkspace().assets
  const automatic = combined.sources.flatMap(source => auto.automaticPowerAssets(source)).filter(asset => !configs.some(saved => saved.id === asset.id || saved.sourceId === asset.sourceId && saved.bindings.some(binding => asset.bindings.some(row => row.entity === binding.entity))))
  const power = [...workspace.projectAssets([...configs, ...automatic], combined), ...browserPower].filter((asset, index, all) => !asset.example && all.findIndex(value => value.id === asset.id) === index)
  const tasks = (await Promise.all(taskPackets.map(async (rec): Promise<Task | undefined> => { try { const task = await decodePanelRecord(rec, 3) as import('./packet').TaskRequest; return { rec, t: sourceTime(task.t), src: task.src, dst: task.dst, note: task.note || rec.summary || 'Task', ...(sourceTime(task.t) > 0 && task.dueMins > 0 ? { dueAt: task.t + task.dueMins * 60000 } : {}), ...(task.lat === undefined || task.lon === undefined ? {} : { lat: task.lat, lon: task.lon }) } } catch { return undefined } }))).filter((value): value is Task => !!value)
  const messages = (await Promise.all(messagePackets.filter(rec => rec.source !== 'comms').map(async (rec): Promise<Message | undefined> => { try { const message = await decodePanelRecord(rec, 13) as import('./packet').MessageReport; return { rec, t: sourceTime(message.t), src: message.src, dst: message.dst, text: [message.subject, message.text].filter(Boolean).join(' · ') } } catch { return undefined } }))).filter((value): value is Message => !!value)
  const waypoints: Waypoint[] = layers.flatMap(layer => layer.features.filter(feature => feature.geometry.type === 'Point').map(feature => { const coordinates = feature.geometry.coordinates as [number, number]; return { id: JSON.stringify([layer.id, feature.id]), label: feature.name || layer.name, lon: coordinates[0], lat: coordinates[1], at: layer.updatedAt, record: feature } }))
  const plans = await db.listSarPlans().catch(() => [])
  const contextGeometry = [
    ...layers.flatMap(layer => layer.features.flatMap(feature => mapFeatures({ id: layer.id + ':' + feature.id, label: feature.name || layer.name, geometry: feature.geometry }))),
    ...plans.flatMap(plan => [
      ...mapFeatures({ id: 'sar:' + plan.id, label: plan.name, geometry: { type: 'LineString', coordinates: plan.plannedPath.map(point => [point.lon, point.lat]) } }, 'route'),
      ...plan.tracks.flatMap(track => mapFeatures({ id: 'track:' + track.id, label: plan.name + ' track', geometry: { type: 'LineString', coordinates: track.points.map(point => [point.lon, point.lat]) } }, 'track')),
    ]),
  ]
  const projection = project(inventory?.events || [])
  const actor = inventory?.events.length ? (await (await import('./inventory/store')).inventoryStore().identity()).actor : ''
  const choices: PanelSourceChoice[] = [
    ...members.flatMap(member => (['team', 'radio'] as const).map(role => ({ role, sourceType: 'member', sourceId: String(member.unitId), label: member.label || `U${member.unitId}` }))),
    ...squads.map(squad => ({ role: 'team' as const, sourceType: 'squad', sourceId: squad.id, label: squad.name })),
    ...tasks.map(task => ({ role: 'dispatch' as const, sourceType: 'task', sourceId: task.rec.key, label: clean(task.note, 60), detail: `U${task.src} → U${task.dst}` })),
    ...power.map(asset => ({ role: 'power' as const, sourceType: 'power-asset', sourceId: asset.id, label: asset.label, detail: asset.role })),
    ...waypoints.map(point => ({ role: 'navigation' as const, sourceType: 'waypoint', sourceId: point.id, label: point.label })),
    ...sensors.map(node => ({ role: 'alerts' as const, sourceType: 'sensor', sourceId: node.nodeId, label: node.label, detail: node.family })),
    ...Object.values(projection.stock).map(stock => ({ role: 'supply' as const, sourceType: 'stock', sourceId: stockKey(stock.site, stock.bin, stock.item), label: `${projection.items[stock.item]?.name || stock.item} · ${projection.sites[stock.site]?.name || stock.site} / ${stock.bin}` })),
    ...Object.values(projection.requests).filter(request => !request.cancelled).map(request => ({ role: 'supply' as const, sourceType: 'supply-request', sourceId: request.id, label: `Request · ${projection.items[request.item]?.name || request.item}` })),
    ...Object.values(projection.transfers).filter(transfer => !transfer.closed && !transfer.cancelled).map(transfer => ({ role: 'supply' as const, sourceType: 'supply-transfer', sourceId: transfer.id, label: `Transfer · ${projection.items[projection.requests[transfer.request]?.item]?.name || transfer.id}` })),
  ]
  let sendContext: PanelSendContext | undefined
  if (settings?.senderUnitId) {
    const [{ composerDeliveryRoute }, { getTeamId }, { getActiveKid }] = await Promise.all([import('./composerDelivery'), import('./team'), import('./settings')])
    const teamId = getTeamId(), kid = getActiveKid(), key = await db.getTeamKey(teamId, kid)
    try { sendContext = { senderUnitId: settings.senderUnitId, adapter: settings.adapter, teamId, route: composerDeliveryRoute(settings.adapter), mode: key ? 'S' : 'C', ...(key ? { kid } : {}), replies: {} } } catch { /* The normal radio module supplies inline destination recovery. */ }
  }
  const readAt = Number(localStorage.getItem('xtoc.packets.unread.v1.readAt.messages'))
  return { mapFeatures: contextGeometry, now: Date.now(), members, squads, tasks, messages, waypoints, power, inventory, projection, actor, choices, position: getDisplayPosition(), sensors, sendContext, unread: readAt > 0 ? messages.filter(message => message.rec.createdAt > readAt).length : 0 }
}

export function navigationVector(from: Pick<DisplayPosition, 'lat' | 'lon' | 'heading'>, to: { lat: number; lon: number }) {
  const rad = Math.PI / 180, p1 = from.lat * rad, p2 = to.lat * rad, delta = (to.lon - from.lon) * rad
  const a = Math.sin((p2 - p1) / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(delta / 2) ** 2
  const distanceM = 6371000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)))
  const bearing = (Math.atan2(Math.sin(delta) * Math.cos(p2), Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(delta)) / rad + 360) % 360
  return { distanceM, bearing, arrow: (bearing - (from.heading || 0) + 360) % 360 }
}
const sourceTime = (value: number | undefined, now = Date.now()): number => typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= now ? value : 0
const frame = (title: string, updatedAt: number, lines: PanelFrame['lines'], buttons: PanelFrame['buttons'], source?: PanelRecord): PanelFrame => ({ title, updatedAt, lines: lines.slice(0, 4), buttons, ...(source ? { record: source } : {}) })
const open = { id: 'panel.open', label: 'Open on PC' }
const button = (id: string, label: string, confirm = false) => ({ id, label, ...(confirm ? { confirm } : {}) })
export function projectPanelData(base: PanelFrames, data: PanelData, config?: PanelConfiguration): PanelFrames {
  const result = structuredClone(base), now = data.now
  result.radio.title = `${clean(base.radio.lines[0]?.value || 'XTOC', 28)} · RADIO`
  const teamBinding = bindingForRole(config, 'team'), radioBinding = bindingForRole(config, 'radio')
  const member = data.members.find(value => String(value.unitId) === teamBinding?.sourceId)
  if (member) result.team = frame(`TEAM · ${clean(member.label, 25)}`, member.lastCommsAt || member.lastSeenAt || 0, [
    { label: 'Status', value: clean(member.status || 'UNKNOWN') }, { label: 'Last check-in', value: panelAge(member.lastCommsAt || member.lastSeenAt, now) },
    { label: 'Position', value: member.lastLat === undefined || member.lastLon === undefined ? 'No reported position' : `${member.lastLat.toFixed(5)}, ${member.lastLon.toFixed(5)}` },
    { label: 'Position age', value: panelAge(member.lastSeenAt, now) },
  ], [button('team.request', 'Request check-in', true), button('team.next', 'Next person'), button('team.map', 'Open map'), open], record('member', String(member.unitId), member))
  else if (teamBinding?.sourceType === 'squad') {
    const squad = data.squads.find(value => value.id === teamBinding.sourceId), members = squad ? data.members.filter(value => value.squadId === squad.id) : []
    result.team = frame(`SQUAD · ${clean(squad?.name || 'Team', 24)}`, Math.max(0, ...members.map(value => value.lastCommsAt || value.lastSeenAt || 0)), members.slice(0, 4).map(value => ({ label: value.label, value: `${value.status || 'UNKNOWN'} · ${panelAge(value.lastCommsAt || value.lastSeenAt, now)}` })), [button('team.next', 'Next person'), open], record('squad', teamBinding.sourceId))
  }
  if (teamBinding && !member && (teamBinding.sourceType !== 'squad' || !data.squads.some(value => value.id === teamBinding.sourceId))) result.team = frame('TEAM · BOUND SOURCE', 0, [{ label: 'Source', value: teamBinding.label || teamBinding.sourceId }, { label: 'Status', value: 'Source is no longer in the current roster' }], [open], record(teamBinding.sourceType, teamBinding.sourceId))
  if (radioBinding?.sourceType === 'member') { const recipient = data.members.find(value => String(value.unitId) === radioBinding.sourceId); if (recipient) result.radio.lines[0] = { label: 'Recipient', value: `${clean(recipient.label, 28)} · U${recipient.unitId}` } }
  const explicitRecipient = config?.layout?.bindings?.radio?.recipientId
  if (explicitRecipient !== undefined) result.radio.lines[0] = { label: 'Reply recipient', value: explicitRecipient === 0 ? 'Team broadcast' : `${data.members.find(value => value.unitId === explicitRecipient)?.label || 'Unit'} · U${explicitRecipient}` }
  const latest = data.messages.find(message => !radioBinding || radioBinding.sourceType === 'message' && message.rec.key === radioBinding.sourceId || radioBinding.sourceType === 'member' && (String(message.src) === radioBinding.sourceId || String(message.dst) === radioBinding.sourceId))
  if (latest) { result.radio.lines[2] = { label: `Latest · ${data.unread || 0} unread`, value: clean(latest.text) }; result.radio.updatedAt = sourceTime(latest.t, now); result.radio.record = record('message', latest.rec.key, latest.rec) }
  else { delete result.radio.record; result.radio.lines[2] = { label: 'Latest', value: 'Waiting for a message from this source' }; result.radio.updatedAt = 0 }
  if (latest) result.radio.buttons = [button('radio.received', 'Received'), button('radio.checkpoint', 'At checkpoint'), button('radio.supplies', 'Need supplies', true), open, button('radio.recipient', 'Next recipient'), button('radio:checkin', 'Check in OK')]
  else result.radio.buttons = [button('radio.checkpoint', 'At checkpoint'), button('radio.supplies', 'Need supplies', true), button('radio.recipient', 'Next recipient'), open]
  if (!result.radio.record) result.radio.record = record('radio-overview', 'overview')
  if (!teamBinding) { result.team.record = record('team-overview', 'overview'); result.team.buttons = [...(data.members.length ? [button('team.next', 'Select person')] : []), open] }
  const taskBinding = bindingForRole(config, 'dispatch'), task = data.tasks.find(value => value.rec.key === taskBinding?.sourceId) || (!taskBinding ? data.tasks[0] : undefined)
  if (task) result.dispatch = frame('DISPATCH · TASK', sourceTime(task.t, now), [
    { label: 'Task', value: clean(task.note) }, { label: 'Destination', value: task.lat === undefined || task.lon === undefined ? `Unit ${task.dst}` : `U${task.dst} · ${task.lat.toFixed(4)}, ${task.lon.toFixed(4)}` },
    { label: 'Deadline', value: task.dueAt ? `${new Date(task.dueAt).toLocaleTimeString()} · ${task.dueAt < now ? 'Overdue' : `${Math.ceil((task.dueAt - now) / 60000)}m`}` : 'Not specified', tone: task.dueAt && task.dueAt < now ? 'warning' : 'normal' },
    { label: 'Reports', value: 'Touch to report your task status' },
  ], [button('dispatch.received', 'Report received', true), button('dispatch.progress', 'Report progress', true), button('dispatch.complete', 'Report complete', true), open, button('dispatch.next', 'Next task')], record('task', task.rec.key, task.rec))
  const alertBinding = bindingForRole(config, 'alerts'), selectedAttention = alertBinding ? data.attention?.find(value => value.record?.kind === alertBinding.sourceType && value.record.id === alertBinding.sourceId) : data.attention?.slice().sort((a, b) => (b.priority || 0) - (a.priority || 0) || b.receivedAt - a.receivedAt)[0]
  const sensor = alertBinding?.sourceType === 'sensor' ? data.sensors.find(value => value.nodeId === alertBinding.sourceId) : undefined
  if (sensor) result.alerts = frame(`SENSOR · ${clean(sensor.label, 25)}`, sensor.latest?.observedAt || sensor.latestReceiptAt || 0, [{ label: 'State / source', value: `${sensor.health} · ${sensor.family}`, tone: sensor.unreviewedAlarms ? 'warning' : 'normal' }, ...sensor.measurements.slice(0, 2).map(value => ({ label: clean(value.label, 22), value: `${typeof value.value === 'number' ? Number(value.value.toFixed(2)) : clean(value.value, 32)}${value.unit ? ` ${value.unit}` : ''}` })), { label: 'Age', value: panelAge(sensor.latest?.observedAt || sensor.latestReceiptAt, now) }], [button('alerts.next', 'Next event'), open], record('sensor', sensor.nodeId))
  else if (selectedAttention) result.alerts = { ...frame(`ALERT · ${clean(selectedAttention.category || 'Attention', 24)}`, selectedAttention.receivedAt, [{ label: 'Source', value: clean(selectedAttention.label, 40) }, { label: 'Event', value: clean(selectedAttention.message), tone: selectedAttention.acknowledged ? 'normal' : 'danger' }, { label: 'Age', value: panelAge(selectedAttention.receivedAt, now) }, { label: 'Status', value: selectedAttention.statusLabel || (selectedAttention.acknowledged ? 'Acknowledged locally' : `${data.attention?.filter(value => value.needsAttention).length || 0} need attention`) }], [...(selectedAttention.record?.kind === 'rayhunter-alert' && !selectedAttention.acknowledged && !selectedAttention.test ? [button('alerts.ack', 'Acknowledge')] : selectedAttention.record?.kind === 'power-asset' && !selectedAttention.acknowledged ? [button('power.ack', 'Acknowledge warning')] : []), button('alerts.next', 'Next event'), open], selectedAttention.record), priority: (selectedAttention.priority || 0) >= 90 ? 'critical' : selectedAttention.needsAttention ? 'warning' : 'normal' }
  else if (alertBinding) result.alerts = frame('ALERT · BOUND SOURCE', 0, [{ label: 'Source', value: alertBinding.label || alertBinding.sourceId }, { label: 'Status', value: 'No current observation for this source' }], [open], record(alertBinding.sourceType, alertBinding.sourceId))
  const powerBinding = bindingForRole(config, 'power'), asset = data.power.find(value => value.id === powerBinding?.sourceId) || (!powerBinding ? data.power.find(value => value.role === 'storage') || data.power[0] : undefined)
  if (asset) {
    const pct = reading(asset, 'batteryPct', now), input = reading(asset, 'inputW', now), output = reading(asset, 'outputW', now), watts = output ?? input
    const updatedAt = Math.max(0, ...Object.values(asset.readings).map(value => value?.at || 0)), minimum = Number(config?.layout?.labels?.['power.lowBattery'] ?? 20)
    const warning = warningFor(asset, now), revision = powerRevision(asset), acknowledged = !!warningAcks()[`power:${asset.id}:${revision}`]
    result.power = { ...frame(`POWER · ${clean(asset.label, 25)}`, updatedAt, [
      { label: 'Input / output', value: `${input == null ? '—' : Math.round(input)} / ${output == null ? '—' : Math.round(output)} W` },
      { label: warning ? 'Warning' : 'Voltage / current', value: warning ? `${acknowledged ? 'Locally acknowledged · ' : ''}${warning}` : `${reading(asset, 'voltageV', now) ?? '—'} V · ${reading(asset, 'currentA', now) ?? '—'} A`, tone: warning ? 'warning' : 'normal' },
      { label: 'Battery / remaining', value: `${pct ?? '—'}% · ${reading(asset, 'energyWh', now) ?? '—'} Wh${summarizePower([asset], now).runtimeHours == null ? '' : ` · ${summarizePower([asset], now).runtimeHours!.toFixed(1)}h`}`, tone: pct != null && pct <= minimum ? 'warning' : 'normal' },
      { label: 'Source age', value: panelAge(updatedAt, now) },
    ], [button('power.next', 'Switch equipment'), button('power.trend', 'Trend / readings'), ...(warning && !acknowledged ? [button('power.ack', 'Acknowledge warning')] : []), open], { kind: 'power-asset', id: asset.id, revision }), layout: 'metric', metric: { label: pct != null ? 'BATTERY' : 'POWER', value: pct != null ? `${Math.round(pct)}` : watts == null ? '—' : `${Math.round(watts)}`, unit: pct != null ? '%' : 'W' }, ...(powerTrend(asset, now) ? { trend: powerTrend(asset, now) } : {}), priority: pct != null && pct <= 5 ? 'critical' : pct != null && pct <= minimum ? 'warning' : 'normal' }
  }
  const navBinding = bindingForRole(config, 'navigation'), waypoint = data.waypoints.find(value => value.id === navBinding?.sourceId) || (!navBinding ? data.waypoints[0] : undefined)
  if (waypoint) {
    const position = data.position, valid = position && now >= position.at && now - position.at <= 60000, vector = valid ? navigationVector(position, waypoint) : undefined
    const elapsedKey = `xtoc.panels.navigation.started.${hash(waypoint.id)}`; let started = Number(localStorage.getItem(elapsedKey)); if (!started || started > now) { started = now; localStorage.setItem(elapsedKey, String(started)) }
    result.navigation = { ...frame(`NAV · ${clean(waypoint.label, 28)}`, position?.at || 0, [
      { label: 'Checkpoint / elapsed', value: `${clean(waypoint.label, 40)} · ${Math.floor((now - started) / 60000)}m` }, { label: 'Distance / bearing', value: vector ? `${vector.distanceM >= 1000 ? `${(vector.distanceM / 1000).toFixed(2)} km` : `${Math.round(vector.distanceM)} m`} · ${Math.round(vector.bearing)}°` : 'Waiting for current app GPS' },
      { label: 'GPS / elapsed', value: `${panelAge(position?.at, now)} · ${Math.floor((now - started) / 60000)}m on checkpoint` }, { label: 'Position source', value: position ? `${position.source} GPS` : 'Allow location in Panels or Map' },
    ], [button('navigation.next', 'Next waypoint'), button('navigation.arrived', 'Report arrival', true), open], record('waypoint', waypoint.id, waypoint.record)), mapInput: operationalMapInput(record('waypoint', waypoint.id, waypoint.record), waypoint, position, data.mapFeatures || [], now), layout: 'navigation', ...(vector ? { bearing: { degrees: vector.bearing, distance: vector.distanceM >= 1000 ? `${(vector.distanceM / 1000).toFixed(2)} km` : `${Math.round(vector.distanceM)} m`, label: waypoint.label } } : {}) }
  }
  if (result.navigation.mapInput) result.navigation.mapInput.elapsedSeconds = Math.max(0, Math.floor((now - Number(localStorage.getItem('xtoc.panels.navigation.started.' + hash(result.navigation.mapInput.record.id)))) / 1000))
  const supplyBinding = bindingForRole(config, 'supply'), p = data.projection, touchQty = config?.layout?.bindings?.supply?.quantity ?? 1000
  if (supplyBinding?.sourceType === 'supply-request') {
    const request = p.requests[supplyBinding.sourceId]
    if (request) { const balance = requestBalance(p, request.id); result.supply = frame('SUPPLY · REQUEST', request.createdAt, [{ label: 'Item', value: clean(p.items[request.item]?.name) }, { label: 'Needed / received', value: `${displayQuantity(request.qty)} / ${displayQuantity(balance.received)} ${p.items[request.item]?.unit || ''}` }, { label: 'Priority', value: request.priority }, { label: 'Site', value: clean(p.sites[request.site]?.name) }], [button('supply.next', 'Next item'), open], record('supply-request', request.id, { version: data.inventory?.version, request })) }
  } else if (supplyBinding?.sourceType === 'supply-transfer') {
    const transfer = p.transfers[supplyBinding.sourceId], request = transfer && p.requests[transfer.request]
    if (transfer && request) result.supply = frame('SUPPLY · TRANSFER', transfer.updatedAt, [{ label: 'Item', value: clean(p.items[request.item]?.name) }, { label: 'Sent / received', value: `${displayQuantity(transfer.dispatched)} / ${displayQuantity(transfer.received)}` }, { label: 'From', value: clean(p.sites[transfer.from]?.name) }, { label: 'Destination', value: clean(p.sites[request.site]?.name) }], [...(p.sites[request.site]?.owner === data.actor && transfer.dispatched > transfer.received ? [button('supply.receive', 'Receive incoming', true), button('supply.receive-transfer', 'Receive incoming', true)] : []), ...(p.sites[transfer.from]?.owner === data.actor && transfer.qty > transfer.dispatched ? [button('supply.issue', 'Issue transfer', true), button('supply.dispatch', 'Issue transfer', true)] : []), button('supply.next', 'Next item'), open], record('supply-transfer', transfer.id, { version: data.inventory?.version, transfer }))
  } else {
    const stock = Object.values(p.stock).find(value => stockKey(value.site, value.bin, value.item) === supplyBinding?.sourceId) || (!supplyBinding ? Object.values(p.stock).find(value => available(value) < value.minimum) || Object.values(p.stock)[0] : undefined)
    if (stock) result.supply = frame('SUPPLY · STOCK', stock.updatedAt, [{ label: 'Item', value: clean(p.items[stock.item]?.name) }, { label: 'Available / minimum', value: `${displayQuantity(available(stock))} / ${displayQuantity(stock.minimum)} ${p.items[stock.item]?.unit || ''}`, tone: available(stock) < stock.minimum ? 'warning' : 'normal' }, { label: 'Location', value: clean(`${p.sites[stock.site]?.name} / ${stock.bin}`) }, { label: 'Per confirmed touch', value: `${displayQuantity(touchQty)} ${p.items[stock.item]?.unit || ''} · count ${panelAge(stock.countedAt, now)}` }], [...(p.sites[stock.site]?.owner === data.actor ? [button('supply.issue', 'Issue', true), button('supply.receive', 'Receive', true), button('supply.request', 'Request', true)] : []), open], record('stock', stockKey(stock.site, stock.bin, stock.item), { version: data.inventory?.version, stock }))
  }
  for (const role of ['radio', 'team', 'dispatch', 'navigation'] as const) {
    if (!data.sendContext) { result[role].buttons = result[role].buttons.filter(value => ['panel.open', 'team.next', 'team.map', 'radio.recipient', 'dispatch.next', 'navigation.next'].includes(value.id)); continue }
    const sourcePacket = role === 'radio' ? latest?.rec : role === 'dispatch' ? task?.rec : undefined, parsed = sourcePacket && parsePacket(sourcePacket.raw)
    const context = { ...data.sendContext, replies: { 'radio.received': config?.layout?.labels?.['radio.reply.received'] || 'Received.', 'radio.checkpoint': config?.layout?.labels?.['radio.reply.checkpoint'] || 'At checkpoint.', 'radio.supplies': config?.layout?.labels?.['radio.reply.supplies'] || 'Need supplies.' }, recipientId: config?.layout?.bindings?.[role]?.recipientId ?? (role === 'radio' && radioBinding?.sourceType === 'member' ? radioBinding.sourceId : undefined) }
    if (parsed?.mode === 'S') { context.mode = 'S'; context.kid = parsed.kid }
    else if (config?.layout?.labels?.['radio.security'] === 'secure') { context.mode = 'S' }
    else if (config?.layout?.labels?.['radio.security'] === 'clear') { context.mode = 'C'; delete context.kid }
    result[role].context = context
    if ((role === 'radio' || role === 'team') && !result[role].buttons.some(value => value.id === 'radio:checkin')) result[role].buttons.push(button('radio:checkin', 'Check in OK'))
  }
  return Object.fromEntries(Object.entries(result).map(([role, value]) => [role, configurePanelFrame(value, role as PanelProfile, config)])) as PanelFrames
}

export function panelRecordPath(value: PanelRecord): string {
  if (value.kind === 'team-overview' || value.kind === 'radio-overview') {
    if (value.id !== 'overview') throw new Error('The displayed view is unavailable.')
    return value.kind === 'team-overview' ? '/team' : '/comms'
  }
  const routes: Record<string, string> = { member: '/team', squad: '/team', message: '/messages', task: '/tasks', event: '/intel', sensor: '/sensors', 'rayhunter-alert': '/sensors', trigger: '/triggers', 'power-asset': '/power', waypoint: '/map', stock: '/inventory', 'supply-request': '/inventory', 'supply-transfer': '/inventory', 'sar-assignment': '/sar' }
  const route = routes[value.kind]
  if (!route || !value.id || value.id.length > 512) throw new Error('The displayed source is unavailable.')
  return `${route}?${new URLSearchParams({ panelSource: value.kind, open: value.id })}`
}

export async function executePanelDataAction(command: PanelCommand, data: PanelData, _settings: PanelSettings, configuration?: PanelConfiguration): Promise<{ message: string; outboxId?: string; outboxIds?: string[]; binding?: PanelBinding } | undefined> {
  const source = command.record
  if (command.action === 'panel.open') {
    if (!source) throw new Error('Choose a source before opening its record.')
    window.dispatchEvent(new CustomEvent('xtoc:panel-open', { detail: { path: panelRecordPath(source) } }))
    return { message: 'Opened the displayed source in XTOC.' }
  }
  const cycleRole: Partial<Record<string, PanelProfile>> = { 'team.next': 'team', 'radio.recipient': 'radio', 'dispatch.next': 'dispatch', 'alerts.next': 'alerts', 'power.next': 'power', 'navigation.next': 'navigation', 'supply.next': 'supply' }
  const role = cycleRole[command.action]
  if (role) {
    const options = data.choices.filter(choice => choice.role === role && (!['team', 'radio'].includes(role) || choice.sourceType === 'member')), current = command.binding || bindingForRole(configuration, role)
    if (!options.length) throw new Error('Add a real source in its XTOC module first.')
    const recipient = role === 'radio' ? current?.recipientId ?? (current?.sourceType === 'member' ? Number(current.sourceId) : undefined) : undefined
    const index = role === 'radio' ? options.findIndex(choice => Number(choice.sourceId) === recipient) : options.findIndex(choice => choice.sourceType === current?.sourceType && choice.sourceId === current.sourceId)
    const next = options[(index + 1) % options.length]
    return { message: `Displaying ${next.label}.`, binding: { ...current, role, sourceType: next.sourceType, sourceId: next.sourceId, label: next.label, ...(role === 'radio' ? { recipientId: Number(next.sourceId) } : {}) } }
  }
  if (command.action === 'team.map') {
    const member = data.members.find(value => String(value.unitId) === source?.id)
    if (member?.lastLat === undefined || member.lastLon === undefined) throw new Error('This person has no reported position.')
    window.dispatchEvent(new CustomEvent('xtoc:panel-open', { detail: { path: `/map?${new URLSearchParams({ panelSource: 'member', open: String(member.unitId), focus: `${member.lastLat},${member.lastLon}` })}` } }))
    return { message: 'Opened the displayed person on the Tactical Map.' }
  }
  if (command.action === 'power.trend') {
    if (!source) throw new Error('Choose equipment first.')
    window.dispatchEvent(new CustomEvent('xtoc:panel-open', { detail: { path: `${panelRecordPath(source)}&view=trend` } }))
    return { message: 'Opened the equipment readings and recorded trend.' }
  }
  if (command.action === 'power.ack') {
    const asset = data.power.find(value => value.id === source?.id)
    if (!asset || !warningFor(asset, Date.now())) throw new Error('The displayed equipment has no current warning.')
    requireMcpRecordRevision({ id: asset.id, readings: asset.readings }, source?.revision)
    const acks = warningAcks(); acks[`power:${asset.id}:${powerRevision(asset)}`] = Date.now()
    const limited = Object.fromEntries(Object.entries(acks).sort((a, b) => b[1] - a[1]).slice(0, 500))
    localStorage.setItem(POWER_ACKS, JSON.stringify({ acks: limited }))
    return { message: 'Current equipment warning acknowledged locally. The source measurement is unchanged.' }
  }
  if (command.action === 'alerts.ack') {
    if (source?.kind !== 'rayhunter-alert') throw new Error('Open this source to review its native acknowledgement controls.')
    const { listRayhunterAlerts, acknowledgeRayhunterLocally } = await import('./sensors/rayhunter'), alert = (await listRayhunterAlerts()).find(value => value.correlationId === source.id)
    if (!alert || alert.test) throw new Error('This alert is unavailable for a local acknowledgement.')
    if (!alert.localAcknowledgedAt) { requireMcpRecordRevision(alert, source.revision); await acknowledgeRayhunterLocally(alert.correlationId) }
    return { message: 'The displayed Rayhunter event is acknowledged locally in XTOC.' }
  }
  if (command.action.startsWith('supply.') && command.action !== 'supply.next') {
    if (!source || !data.inventory) throw new Error('Choose a live supply record first.')
    const store = (await import('./inventory/store')).inventoryStore(), saved = await store.read(), p = project(saved.events), actor = (await store.identity()).actor
    const marker = `[XPanel:${command.id}]`
    if (saved.events.some(event => 'note' in event.operation && event.operation.note.includes(marker))) return { message: 'This supply transaction is already recorded in the signed ledger.' }
    const qty = command.binding?.quantity ?? 1000, note = `${marker} Touchscreen ${command.action}`
    if (!Number.isSafeInteger(qty) || qty <= 0) throw new Error('Choose a positive transaction quantity in Panels first.')
    let operation: import('./inventory/model').Operation
    if (source.kind === 'stock') {
      const stock = p.stock[source.id]; if (!stock) throw new Error('The displayed stock record was removed.')
      requireMcpRecordRevision({ version: saved.version, stock }, source.revision)
      if (command.action === 'supply.request') { const site = p.sites[stock.site]; if (!site || site.owner !== actor) throw new Error('Choose the receiving stock at an owned site in Panels or Inventory before requesting supplies.'); operation = { kind: 'request', request: { id: `${actor}:panel-${hash(command.id)}`, site: site.id, bin: stock.bin, item: stock.item, qty, priority: 'routine', neededBy: 0, note, substitutes: '', createdAt: Date.now(), cancelled: false } } }
      else if (command.action === 'supply.issue' || command.action === 'supply.receive') operation = { kind: 'stock', site: stock.site, bin: stock.bin, item: stock.item, action: command.action === 'supply.issue' ? 'use' : 'receive', qty, note }
      else throw new Error('Choose an action supported by this stock record.')
    } else if (source.kind === 'supply-transfer') {
      const transfer = p.transfers[source.id]; if (!transfer) throw new Error('The transfer was removed.')
      requireMcpRecordRevision({ version: saved.version, transfer }, source.revision)
      const incoming = command.action === 'supply.receive-transfer' || command.action === 'supply.receive'
      if (!incoming && command.action !== 'supply.issue' && command.action !== 'supply.dispatch') throw new Error('Choose an action supported by this transfer.')
      const remaining = incoming ? transfer.dispatched - transfer.received : transfer.qty - transfer.dispatched
      if (qty > remaining) throw new Error(`Only ${displayQuantity(remaining)} remains on this transfer. Choose that quantity or less.`)
      operation = { kind: incoming ? 'receive-transfer' : 'dispatch', transfer: transfer.id, qty, note }
    } else throw new Error('Open this supply request to choose its fulfillment site and quantity.')
    const event = await store.commit(operation, saved.version, saved.events.map(value => value.id).join('|'))
    return { message: `Recorded ${displayQuantity(qty)} in the signed inventory ledger · ${event.id.slice(0, 12)}.` }
  }
  const reports: Record<string, [string, string]> = { 'radio:checkin': ['CHECK IN OK', ''], 'radio.received': ['RECEIVED', 'Received.'], 'radio.checkpoint': ['AT CHECKPOINT', 'At checkpoint.'], 'radio.supplies': ['NEED SUPPLIES', 'Need supplies.'], 'team.request': ['CHECK IN REQUEST', 'Please send a check-in.'], 'dispatch.received': ['TASK RECEIVED', 'Received'], 'dispatch.progress': ['TASK IN PROGRESS', 'In progress'], 'dispatch.complete': ['TASK COMPLETE', 'Complete'], 'navigation.arrived': ['ARRIVAL REPORT', 'Reported arrival'] }
  const report = reports[command.action]
  if (!report) return undefined
  const context = command.context
  if (!context || !context.senderUnitId || !context.route || context.route.adapter !== context.adapter || !['halow', 'meshtastic', 'meshcore', 'reticulum'].includes(context.adapter)) throw new Error('The send settings changed. Touch the refreshed display again.')
  const sender = data.members.find(member => member.unitId === context.senderUnitId)
  if (!sender) throw new Error('Choose your sending identity in Panels first.')
  const selectedRecipient = context.recipientId ?? command.binding?.recipientId
  let destination = selectedRecipient === undefined ? command.binding?.sourceType === 'member' ? Number(command.binding.sourceId) : 0 : Number(selectedRecipient), text = context.replies?.[command.action] || report[1]
  let sourcePacket: PacketRecord | undefined
  if (command.profile === 'dispatch') {
    sourcePacket = source?.id ? await (await import('./db')).getPacket(source.id) ?? undefined : undefined
    if (!sourcePacket) throw new Error('The displayed task is unavailable.')
    requireMcpRecordRevision(sourcePacket, source?.revision)
    const task = await decodePanelRecord(sourcePacket, 3) as import('./packet').TaskRequest
    destination = task.src; text = `${report[1]} · TASK ${hash(sourcePacket.key)}`
  } else if (command.action === 'radio.received' || command.profile === 'radio' && source?.kind === 'message') {
    sourcePacket = source?.id ? await (await import('./db')).getPacket(source.id) ?? undefined : undefined
    if (!sourcePacket) throw new Error('The displayed message is unavailable.')
    requireMcpRecordRevision(sourcePacket, source?.revision)
    const message = await decodePanelRecord(sourcePacket, 13) as import('./packet').MessageReport
    if (selectedRecipient === undefined) destination = message.src
  } else if (command.action === 'team.request') {
    const member = (await (await import('./db')).listMembers()).find(value => String(value.unitId) === source?.id)
    if (!member) throw new Error('The displayed person is unavailable.')
    requireMcpRecordRevision(member, source?.revision); destination = member.unitId
  } else if (command.action === 'navigation.arrived') {
    const [layerId, featureId] = JSON.parse(source?.id || '[]') as string[]
    const layer = (await (await import('./db')).listKmlLayers()).find(value => value.id === layerId), feature = layer?.features.find(value => value.id === featureId)
    if (!feature || feature.geometry.type !== 'Point') throw new Error('The waypoint is unavailable.')
    requireMcpRecordRevision(feature, source?.revision)
    const [lon, lat] = feature.geometry.coordinates as [number, number]
    text = `Reported arrival at ${clean(feature.name || layer!.name, 100)} · target ${lat.toFixed(5)}, ${lon.toFixed(5)}`
  }
  const [{ getTemplatePlainBytes }, { generatePacketId, wrapSecure }, { encodeBase64Url }, { getTeamKey }, { makeSecureAad, encodeSecurePayloadV2Compact }, { chunkPacketByMaxChars, getTransportMaxPacketChars }, { composerDeliveryOutbox }] = await Promise.all([import('./secureTemplates'), import('./packet'), import('./base64url'), import('./db'), import('./securePacket'), import('./chunking'), import('./composerDelivery')])
  const templateId = command.action === 'radio:checkin' ? 4 : 13
  const location = templateId === 4 ? await requestDisplayPosition() : undefined
  const bytes = getTemplatePlainBytes(templateId, location ? { unitId: sender.unitId, lat: location.lat, lon: location.lon, status: 0, t: location.at } : { src: sender.unitId, dst: destination, prec: 'R', msgType: 0, t: Date.now(), subject: report[0], text: clean(text, 240) }), packetId = generatePacketId(8)
  let payload = `X1.${templateId}.C.${packetId}.1/1.${encodeBase64Url(bytes)}`
  const sourceSecure = sourcePacket && parsePacket(sourcePacket.raw)?.mode === 'S'
  if (context.mode === 'S' || sourceSecure) {
    const kid = sourceSecure ? parsePacket(sourcePacket!.raw)?.kid : context.kid
    if (!Number.isInteger(kid)) throw new Error('Choose an installed secure team key before sending this reply.')
    const key = await getTeamKey(context.teamId, kid!)
    if (!key) throw new Error('The captured team key is unavailable. Open Secure Keys before sending this reply.')
    payload = wrapSecure(templateId, packetId, 1, 1, kid!, encodeSecurePayloadV2Compact(bytes, key.keyB64Url, makeSecureAad('X1', templateId, 'S', packetId, 1, 1, kid!)))
  }
  const profile = { halow: 'HaLow', meshtastic: 'Meshtastic', meshcore: 'MeshCore', reticulum: 'Reticulum' } as const
  const parts = chunkPacketByMaxChars(parsePacket(payload)!, getTransportMaxPacketChars(profile[context.adapter]))
  if (parts.length > 32) throw new Error('Shorten the configured reply before sending it on this radio.')
  const outboxIds = parts.map((_, index) => `panels-${command.id}${index ? `-part${index + 1}` : ''}`), route = context.route
  await composerDeliveryOutbox.enqueue(parts.map((part, index) => ({ id: outboxIds[index], payload: part, route, source: { module: 'panels', record: source?.id || command.id, routeKey: JSON.stringify(route) }, title: `${sender.label} · ${report[0]}${parts.length > 1 ? ` · ${index + 1}/${parts.length}` : ''}` })))
  return { message: 'Saved in Assured Delivery. The display follows its actual delivery state.', outboxId: outboxIds[0], outboxIds }
}
