import { panelPublications } from './panelsPublish'
import { helperBaseUrl } from './helperEndpoint'
import { fetchHelperResponse } from './helperFetch'
import { sha256 } from '@noble/hashes/sha2.js'
import { getTransportProfile } from './settings'
import { buildPanelFrames, selectPanelAttention, teamPanelAttention, validatePanelCommand } from './panelsModel'
import type { PanelAttention, PanelCommand, PanelConfiguration, PanelFrame, PanelFrames, PanelProfile, PanelSettings } from './panelsModel'
import type { PanelData, PanelSourceChoice } from './panelsData'
export type { PanelBinding, PanelButton, PanelCommand, PanelConfiguration, PanelFrame, PanelLayout, PanelProfile, PanelSettings, PanelTheme } from './panelsModel'
export { PANEL_PROFILES, PANEL_THEME } from './panelsModel'

export type PanelPermissions = { view: boolean; control: boolean }
export type PanelDevice = PanelConfiguration & { id: string; name: string; profile: PanelProfile; ownerApp: 'xtoc' | 'xcom'; clientId: string; online: boolean; lastSeen?: number; paired: boolean; frame?: PanelFrame; permissions?: PanelPermissions; detectedController?: string }
export type PanelSetupJob = { id?: string; state: string; step?: string; message: string; progress?: number; panelId?: string; pairCode?: string; port?: string; displayCheck?: { required: boolean; calibrated: boolean; mode: { colorOrder: 'rgb' | 'bgr'; invert: boolean }; awaitingProof: boolean } }
export type PanelHostStatus = { ok: boolean; hostId: string; panels: PanelDevice[]; usbPorts: { port: string; description: string; vid?: number; pid?: number }[]; firmware: { available: boolean; version?: string; boards: { id: string; label: string }[] }; addresses?: string[]; tlsPort?: number; setupJob?: PanelSetupJob; error?: string }
export type PanelsState = { status?: PanelHostStatus; frames?: PanelFrames; panelFrames?: Record<string, PanelFrames>; sources?: PanelSourceChoice[]; error: string; projectionError: string; publisherError: string; pairingRequired: boolean; connected: boolean; lastAction: string }
const PREFIX = 'xtoc.panels.'
const SESSION_KEY = 'xtoc.secret.panels.session'
const listeners = new Set<() => void>()
let state: PanelsState = { error: '', projectionError: '', publisherError: '', pairingRequired: false, connected: false, lastAction: '' }
let starting: Promise<string> | undefined
let references = 0
let generation = 0
let token = ''
let stopCurrentService: (() => void) | undefined
const warnedErrors = new Set<string>()
class PanelRequestError extends Error {
  status: number
  constructor(message: string, status: number) { super(message); this.status = status }
}
let targets = new Map<string, { kind: 'reply' | 'alert'; id: string; destination?: number }>()
let panelData: PanelData | undefined
let sourceFrames: PanelFrames | undefined
const notify = () => { for (const listener of listeners) listener() }
function randomId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 15) | 64; bytes[8] = (bytes[8] & 63) | 128
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}
export const getPanelsState = () => state
export const subscribePanels = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }
export async function previewPanelConfiguration(config: PanelConfiguration): Promise<PanelFrames | undefined> { return panelData && sourceFrames ? (await import('./panelsData')).projectPanelData(sourceFrames, panelData, config) : state.frames }
export function panelClientId(): string {
  let id = localStorage.getItem(`${PREFIX}clientId`)
  if (!id) { id = randomId(); localStorage.setItem(`${PREFIX}clientId`, id) }
  return id
}
export function getPanelSettings(): PanelSettings {
  const preferred = getTransportProfile()
  const defaultAdapter = preferred === 'Meshtastic' ? 'meshtastic' : preferred === 'MeshCore' ? 'meshcore' : preferred === 'Reticulum' ? 'reticulum' : 'halow'
  try {
    const value = JSON.parse(localStorage.getItem(`${PREFIX}settings`) || '{}')
    const unit = (id: unknown) => Number.isInteger(id) && Number(id) > 0 && Number(id) <= 65535 ? Number(id) : null
    return { senderUnitId: unit(value.senderUnitId), teamUnitId: unit(value.teamUnitId), adapter: ['halow', 'meshtastic', 'meshcore', 'reticulum'].includes(value.adapter) ? value.adapter : defaultAdapter }
  } catch { return { senderUnitId: null, teamUnitId: null, adapter: defaultAdapter } }
}
export function savePanelSettings(settings: PanelSettings): void { localStorage.setItem(`${PREFIX}settings`, JSON.stringify(settings)); notify() }
async function request<T>(path: string, body?: unknown, credential = token): Promise<T> {
  const base = helperBaseUrl(8095)
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(new URL(base).hostname)) {
    state = { ...state, pairingRequired: false }; notify()
    throw new PanelRequestError('Open Panels in the installed XTOC or XCOM application on the USB-connected computer.', 403)
  }
  const response = await fetchHelperResponse({ serviceLabel: 'LAN panels', baseUrl: base, requestUrl: `${base}/panels/${path}`, method: body === undefined ? 'GET' : 'POST', retryLoopback: false, timeoutMs: 8000,
    init: { method: body === undefined ? 'GET' : 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json', ...(credential ? { Authorization: `Bearer ${credential}` } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) } })
  const data = await response.json().catch(() => null)
  if (!response.ok || data?.ok !== true) {
    if (data?.code === 'pairing_required') { state = { ...state, pairingRequired: true }; notify() }
    if (data?.code === 'local_host_required') { state = { ...state, pairingRequired: false }; notify() }
    if (response.status === 401) {
      if (token === credential) token = ''
      if (localStorage.getItem(SESSION_KEY) === credential) localStorage.removeItem(SESSION_KEY)
    }
    throw new PanelRequestError(typeof data?.message === 'string' ? data.message : typeof data?.error === 'string' ? data.error : 'Panels is reconnecting. Reopen the installed application if this continues.', response.status)
  }
  return data as T
}
export async function connectPanels(pairCode = ''): Promise<string> {
  if (token) return token
  if (starting) return starting
  starting = (async () => {
    const saved = localStorage.getItem(SESSION_KEY)
    const response = await request<{ ok: true; token: string; hostId: string }>('session', { app: 'xtoc', clientId: panelClientId(), name: 'XTOC', ...(pairCode ? { pairCode } : {}) }, pairCode ? '' : saved || '')
    if (typeof response.token !== 'string' || response.token.length < 32 || typeof response.hostId !== 'string' || !response.hostId) throw new Error('The panel host returned an invalid connection.')
    token = response.token; localStorage.setItem(SESSION_KEY, token)
    state = { ...state, pairingRequired: false }; notify()
    return token
  })().finally(() => { starting = undefined })
  return starting
}
export async function refreshPanels(): Promise<void> {
  await connectPanels()
  const status = await request<PanelHostStatus>('status')
  if (!Array.isArray(status.panels) || !Array.isArray(status.usbPorts) || !status.firmware || !Array.isArray(status.firmware.boards)) throw new Error('The panel host returned an invalid status. Update the application and retry.')
  state = { ...state, status, connected: !status.error, error: status.error || '', pairingRequired: false }; notify()
  if (status.error) throw new Error(status.error)
}
export async function setupPanel(input: { port: string; board: string; ssid: string; password: string; name: string; profile?: PanelProfile; reuseSettings?: false } | { port: string; board?: string; reuseSettings: true; panelId?: string }): Promise<void> {
  await connectPanels()
  const result = await request<{ ok: true; job: PanelSetupJob; panelId?: string; pairCode?: string }>('setup', { ...(input.reuseSettings ? { board: 'auto' } : {}), ...input, app: 'xtoc', clientId: panelClientId() })
  if (state.status) state = { ...state, status: { ...state.status, setupJob: { ...result.job, ...(result.panelId ? { panelId: result.panelId } : {}), ...(result.pairCode ? { pairCode: result.pairCode } : {}) } } }
  notify()
}
export async function configurePanel(panel: PanelConfiguration & { panelId: string; profile: PanelProfile; name: string; code?: string; permissions?: PanelPermissions }): Promise<void> {
  await connectPanels()
  const binding = (value: NonNullable<PanelConfiguration['binding']>) => ({ ...value, ...(value.label ? { label: value.label.slice(0, 80) } : {}) })
  const configured = { ...panel, ...(panel.binding ? { binding: binding(panel.binding) } : {}), ...(panel.layout ? { layout: { ...panel.layout, ...(panel.layout.bindings ? { bindings: Object.fromEntries(Object.entries(panel.layout.bindings).map(([role, value]) => [role, binding(value)])) } : {}) } } : {}) }
  await request(panel.code ? 'pair' : 'config', { ...configured, app: 'xtoc', clientId: panelClientId() })
  await refreshPanels()
}
export async function confirmPanelDisplay(payload: { jobId: string; panelId: string; port: string; colorOrder: 'rgb' | 'bgr'; invert: boolean; confirm: boolean }): Promise<void> { await connectPanels(); await request('display-confirm', payload); await refreshPanels() }
export async function testPanelDisplay(panelId: string): Promise<void> { await connectPanels(); await request('display-test', { panelId }) }
export type PanelPreset = PanelConfiguration & { name: string; profile: PanelProfile }
export function loadPanelPresets(): PanelPreset[] { try { const saved = JSON.parse(localStorage.getItem(`${PREFIX}profiles`) || '[]'); return Array.isArray(saved) ? saved.filter(value => value && typeof value.name === 'string' && ['radio', 'team', 'dispatch', 'alerts', 'power', 'navigation', 'supply'].includes(value.profile)).slice(0, 30) : [] } catch { return [] } }
export function savePanelPreset(preset: PanelPreset): void { const value = { ...preset, name: preset.name.trim().slice(0, 48) }; if (!value.name) throw new Error('Name this saved display profile.'); const presets = loadPanelPresets().filter(item => item.name !== value.name); localStorage.setItem(`${PREFIX}profiles`, JSON.stringify([value, ...presets].slice(0, 30))); notify() }
export function deletePanelPreset(name: string): void { localStorage.setItem(`${PREFIX}profiles`, JSON.stringify(loadPanelPresets().filter(item => item.name !== name))); notify() }
export async function removePanel(panelId: string): Promise<void> { await connectPanels(); await request('remove', { panelId }); await refreshPanels() }
export async function allowPanelLocation(): Promise<void> {
  await (await import('./panelsData')).requestDisplayPosition(true)
}
async function actionKey(prefix: string, id: string): Promise<string> {
  // A fixed-size reference identifies the exact displayed source without sending its metadata.
  const digest = sha256(new TextEncoder().encode(id))
  return `${prefix}:${Array.from(digest.slice(0, 16), byte => byte.toString(16).padStart(2, '0')).join('')}`
}
async function projectFrames(): Promise<PanelFrames> {
  const [{ listMembers, listPacketsByTemplate }, { listRayhunterAlerts }, { getTeamDisplayName }, { xtocHaLow }, { xtocMesh }, { xtocReticulum }, packet] = await Promise.all([
    import('./db'), import('./sensors/rayhunter'), import('./team'), import('./halow/halowTransport'), import('./mesh/meshTransport'), import('./reticulum/reticulumTransport'), import('./packet'),
  ])
  const [members, packets, alerts, events] = await Promise.all([listMembers(), listPacketsByTemplate(13, 40), listRayhunterAlerts(), listPacketsByTemplate(9, 100)])
  let settings = getPanelSettings()
  if (settings.senderUnitId == null && members.length === 1) { settings = { ...settings, senderUnitId: members[0].unitId }; savePanelSettings(settings) }
  const sender = members.find(member => member.unitId === settings.senderUnitId)
  const latest = packets.filter(record => record.templateId === 13 && record.source !== 'comms').sort((a, b) => b.createdAt - a.createdAt)[0]
  const currentTargets = new Map<string, { kind: 'reply' | 'alert'; id: string; destination?: number }>()
  let message: { text: string; receivedAt: number; replyAction?: string } | undefined
  if (latest) {
    message = { text: latest.summary || 'Received message', receivedAt: latest.createdAt }
    const parsed = packet.parsePacket(latest.raw)
    if (parsed?.mode === 'C' && parsed.part === 1 && parsed.total === 1) {
      try {
        const decoded = packet.decodeMessageClear(parsed.payload)
        message.text = [decoded.subject, decoded.text].filter(Boolean).join(' · ')
        if (decoded.src > 0 && decoded.src !== sender?.unitId) {
          message.replyAction = await actionKey('radio:received', latest.key)
          currentTargets.set(message.replyAction, { kind: 'reply', id: latest.key, destination: decoded.src })
        }
      } catch { /* Existing unreadable records remain a labelled received message. */ }
    }
  }
  const attention: PanelAttention[] = teamPanelAttention(members)
  for (const metadata of alerts) {
    const ackAction = await actionKey('alerts:ack', metadata.correlationId)
    attention.push({ label: metadata.label || 'Rayhunter', message: metadata.message, severity: metadata.severity, receivedAt: metadata.receivedAt, acknowledged: !!metadata.localAcknowledgedAt, test: metadata.test, ackAction, record: { kind: 'rayhunter-alert', id: metadata.correlationId, revision: (await import('./mcpRecordRevision')).mcpRecordRevision(metadata) },
      category: 'Rayhunter', needsAttention: !metadata.localAcknowledgedAt && !metadata.test, priority: metadata.test ? 5 : metadata.localAcknowledgedAt ? 10 : metadata.severity === 'High' ? 80 : 70 })
    currentTargets.set(ackAction, { kind: 'alert', id: metadata.correlationId })
  }
  for (const record of events.filter(event => /XINTEL|INTEL HIT/.test(event.summary || '')).slice(0, 20)) {
    let label = 'Intel Hit', text = 'Received Intel Hit · open Intel', at = record.createdAt
    const parsed = packet.parsePacket(record.raw)
    if (parsed?.mode === 'C' && parsed.part === 1 && parsed.total === 1) {
      try {
        const decoded = packet.decodeEventClear(parsed.payload)
        label = decoded.locationLabel || decoded.label || label
        text = (decoded.note || '').split('|').map(part => part.trim()).filter(part => part && part !== 'XINTEL' && !/^(audio|tags|conf)=/i.test(part)).join(' · ') || text
        at = decoded.t || at
      } catch { /* The stored hit remains discoverable through its source module. */ }
    }
    attention.push({ label, message: text, severity: 'Medium', receivedAt: at, acknowledged: false, test: false, category: 'Intel Hit', statusLabel: 'Received Intel Hit', timeLabel: 'Reported', priority: 40, needsAttention: true, openAction: 'intel:open', openLabel: 'Open Intel', record: { kind: 'event', id: record.key, revision: (await import('./mcpRecordRevision')).mcpRecordRevision(record) } })
  }
  const { readTriggerObservations } = await import('./triggerObservation')
  for (const observed of readTriggerObservations().filter(item => item.status === 'matched')) attention.push({ label: observed.name, message: observed.reason, severity: 'Medium', receivedAt: observed.sourceAt || observed.evaluatedAt, acknowledged: false, test: false, category: 'Trigger matched', statusLabel: 'Condition matched', timeLabel: 'Observed', priority: 60, needsAttention: true, openAction: 'triggers:open', openLabel: 'Open Triggers', record: { kind: 'trigger', id: observed.triggerId } })
  const alert = selectPanelAttention(attention)
  const lan = xtocHaLow.getState(), mesh = xtocMesh.getState(), reticulum = xtocReticulum.getState()
  const connected = settings.adapter === 'halow' ? lan.status.connected : settings.adapter === 'reticulum' ? reticulum.status.connected : mesh.status.connected && mesh.status.driver === settings.adapter
  const transportLabel = settings.adapter === 'halow' ? 'MANET' : settings.adapter === 'reticulum' ? 'Reticulum' : `${settings.adapter === 'meshtastic' ? 'Meshtastic' : 'MeshCore'} CH ${mesh.config[settings.adapter].channel ?? 0}`
  const frames = buildPanelFrames({ now: Date.now(), teamName: getTeamDisplayName(), connected, transportLabel, senderLabel: sender?.label || (sender ? `U${sender.unitId}` : undefined), message, members, selectedUnitId: settings.teamUnitId, alert, alertCount: attention.filter(item => item.needsAttention).length })
  if (latest) frames.radio.record = { kind: 'message', id: latest.key, revision: (await import('./mcpRecordRevision')).mcpRecordRevision(latest) }
  const dataModule = await import('./panelsData')
  sourceFrames = frames
  panelData = await dataModule.loadPanelData(getPanelSettings())
  panelData.attention = [...attention, ...dataModule.powerPanelAttention(panelData.power, panelData.now)]
  panelData.choices.push(...panelData.attention.flatMap(item => item.record ? [{ role: 'alerts' as const, sourceType: item.record.kind, sourceId: item.record.id, label: `${item.category || 'Alert'} · ${item.label}` }] : []))
  const panelFrames = Object.fromEntries((state.status?.panels || []).filter(panel => panel.paired && panel.ownerApp === 'xtoc' && panel.clientId === panelClientId()).map(panel => [panel.id, dataModule.projectPanelData(frames, panelData!, panel)]))
  state = { ...state, sources: panelData.choices, panelFrames }; notify()
  targets = currentTargets
  return dataModule.projectPanelData(frames, panelData)
}

type CommandReceipt = { id: string; ok: boolean; message: string; state: 'running' | 'done'; at: number; reportedAt?: number; panelId?: string; profile?: PanelProfile; outboxId?: string; outboxIds?: string[] }
type Lease = { id: string; owner: string; until: number; version?: number }
let journal: Promise<IDBDatabase> | undefined
function database(): Promise<IDBDatabase> {
  return journal ??= new Promise((resolve, reject) => {
    const open = indexedDB.open('xtoc-panels-v1', 1)
    open.onupgradeneeded = () => { open.result.createObjectStore('receipts', { keyPath: 'id' }); open.result.createObjectStore('leases', { keyPath: 'id' }) }
    open.onsuccess = () => resolve(open.result)
    open.onerror = () => { journal = undefined; reject(open.error) }
  })
}
async function claimLease(owner: string, release = false): Promise<boolean> {
  const db = await database()
  return new Promise((resolve, reject) => {
    const tx = db.transaction('leases', 'readwrite'), store = tx.objectStore('leases'), read = store.get('publisher')
    let acquired = false
    read.onsuccess = () => {
      const current = read.result as Lease | undefined
      acquired = (!current || current.owner === owner || current.until < Date.now() || (!release && current.version !== 2))
      if (acquired) store.put({ id: 'publisher', owner, version: 2, until: release ? 0 : Date.now() + 15000 })
    }
    tx.oncomplete = () => resolve(acquired); tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error)
  })
}
async function reserveCommand(command: PanelCommand): Promise<CommandReceipt | null> {
  const db = await database()
  return new Promise((resolve, reject) => {
    const tx = db.transaction('receipts', 'readwrite'), store = tx.objectStore('receipts'), read = store.get(command.id)
    let existing: CommandReceipt | null = null
    read.onsuccess = () => { existing = read.result || null; if (!existing) store.add({ id: command.id, ok: false, message: 'An earlier action was interrupted. Check delivery history before trying again.', state: 'running', at: Date.now() } satisfies CommandReceipt) }
    tx.oncomplete = () => resolve(existing); tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error)
  })
}
async function saveReceipt(receipt: CommandReceipt): Promise<void> {
  const db = await database()
  await new Promise<void>((resolve, reject) => { const tx = db.transaction('receipts', 'readwrite'); tx.objectStore('receipts').put(receipt); tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error) })
}
async function reportReceipt(receipt: CommandReceipt): Promise<void> {
  try { await request('result', { id: receipt.id, clientId: panelClientId(), ok: receipt.ok, message: receipt.message, ...(receipt.outboxId ? { outboxId: receipt.outboxId } : {}) }) }
  catch (error) { if (!(error instanceof PanelRequestError) || error.status !== 404) throw error }
  await saveReceipt({ ...receipt, reportedAt: Date.now() })
}
async function flushPendingResults(): Promise<void> {
  const db = await database()
  const receipts = await new Promise<CommandReceipt[]>((resolve, reject) => {
    const tx = db.transaction('receipts', 'readonly'), read = tx.objectStore('receipts').getAll()
    read.onsuccess = () => resolve(read.result); read.onerror = () => reject(read.error)
  })
  for (const receipt of receipts) if (receipt.state === 'done' && !receipt.reportedAt) await reportReceipt(receipt)
}
async function decoratePanelResults(_overview: PanelFrames, panelFrames: Record<string, PanelFrames>): Promise<void> {
  const db = await database()
  const receipts = await new Promise<CommandReceipt[]>((resolve, reject) => { const tx = db.transaction('receipts', 'readonly'), read = tx.objectStore('receipts').getAll(); read.onsuccess = () => resolve(read.result); read.onerror = () => reject(read.error) })
  const { getDeliveryOrder } = await import('./db')
  for (const [panelId, frames] of Object.entries(panelFrames)) {
    for (const profile of Object.keys(frames) as PanelProfile[]) {
      const receipt = receipts.filter(value => value.panelId === panelId && value.profile === profile && value.state === 'done').sort((a, b) => b.at - a.at)[0]
      if (!receipt) continue
      const milestones: Record<string, number> = { queued: 0, dispatching: 20, transmitted: 50, 'bearer-acknowledged': 75, 'operator-acknowledged': 100 }
      const orders = (await Promise.all((receipt.outboxIds || (receipt.outboxId ? [receipt.outboxId] : [])).map(id => getDeliveryOrder(id)))).filter(value => !!value)
      const order = orders[0], states = orders.flatMap(value => value.recipients.map(recipient => recipient.state)), failure = states.find(value => ['failed', 'expired', 'cancelled'].includes(value))
      const delivery = failure || states.sort((a, b) => (milestones[a] ?? -1) - (milestones[b] ?? -1))[0]
      frames[profile].actionResult = { state: delivery || (receipt.ok ? 'complete' : 'failed'), message: delivery ? `${delivery.replaceAll('-', ' ')} · ${order!.title}${orders.length > 1 ? ` · ${orders.length} parts` : ''}` : receipt.message, at: Math.max(receipt.at, ...orders.map(value => value.updatedAt)), commandId: receipt.id, ...(receipt.outboxId ? { outboxId: receipt.outboxId } : {}) }
      if (delivery && milestones[delivery] !== undefined) frames[profile].progress = { value: milestones[delivery], label: delivery.replaceAll('-', ' ') }
    }
  }
}
async function executeCommand(command: PanelCommand, frames: PanelFrames): Promise<{ message: string; outboxId?: string; outboxIds?: string[] }> {
  validatePanelCommand(command, frames)
  const panel = state.status?.panels.find(value => value.id === command.panelId)
  if (panel && panel.permissions?.control === false) throw new Error('Touchscreen actions are disabled for this display.')
  if (panelData) {
    const effect = await (await import('./panelsData')).executePanelDataAction(command, panelData, getPanelSettings(), panel)
    if (effect) {
      if (effect.binding) {
        if (!panel) throw new Error('Reconnect the paired display before changing its selection.')
        await configurePanel({ panelId: panel.id, name: panel.name, profile: command.profile, binding: effect.binding, layout: { ...panel.layout, bindings: { ...panel.layout?.bindings, [command.profile]: effect.binding } } })
      }
      return effect
    }
  }
  if (command.action.endsWith(':open')) {
    const path = command.action === 'team:open' ? '/team' : command.action === 'intel:open' ? '/intel' : command.action === 'triggers:open' ? '/triggers' : command.profile === 'radio' ? '/comms' : command.profile === 'team' ? '/team' : '/sensors'
    window.dispatchEvent(new CustomEvent('xtoc:panel-open', { detail: { path } }))
    return { message: 'Opened in XTOC.' }
  }
  const target = targets.get(command.action)
  if (target?.kind === 'alert') {
    const { acknowledgeRayhunterLocally } = await import('./sensors/rayhunter')
    await acknowledgeRayhunterLocally(target.id)
    return { message: 'Alert acknowledged locally in XTOC.' }
  }
  const settings = getPanelSettings(), { listMembers } = await import('./db')
  const sender = (await listMembers()).find(member => member.unitId === settings.senderUnitId)
  if (!sender) throw new Error('Choose the sending team member in Panels first.')
  const { composerDeliveryOutbox, composerDeliveryRoute } = await import('./composerDelivery')
  const route = composerDeliveryRoute(settings.adapter)
  const { makeCheckinLocClearPacket, makeMessageClearPacket } = await import('./packet')
  let payload: string
  if (command.action === 'radio:checkin') {
    const location = await (await import('./panelsData')).requestDisplayPosition()
    payload = makeCheckinLocClearPacket({ unitId: sender.unitId, lat: location.lat, lon: location.lon, status: 0, t: location.at })
  } else if (target?.kind === 'reply' && target.destination) {
    payload = makeMessageClearPacket({ src: sender.unitId, dst: target.destination, prec: 'R', msgType: 0, t: Date.now(), subject: 'Received', text: 'Received.' })
  } else throw new Error('This panel action is unavailable. Refresh the display.')
  await composerDeliveryOutbox.enqueue([{ id: `panels-${command.id}`, payload, route, source: { module: 'panels', record: command.id, routeKey: JSON.stringify(route) }, title: command.action === 'radio:checkin' ? `${sender.label} · Check in OK` : `${sender.label} · Received` }])
  return { message: 'Saved to delivery history and queued for the selected connection.', outboxId: `panels-${command.id}` }
}
async function processCommand(command: PanelCommand, frames: PanelFrames): Promise<void> {
  let receipt = await reserveCommand(command)
  if (receipt?.state === 'running') {
    const orders = (await (await import('./db')).listDeliveryOrders(Number.MAX_SAFE_INTEGER)).filter(value => value.id === `panels-${command.id}` || value.id.startsWith(`panels-${command.id}-part`)), order = orders[0]
    const event = order ? undefined : (await (await import('./inventory/store')).inventoryStore().read()).events.find(value => 'note' in value.operation && value.operation.note.includes(`[XPanel:${command.id}]`))
    receipt = { ...receipt, state: 'done', panelId: command.panelId, profile: command.profile, ...(order ? { ok: true, outboxId: order.id, outboxIds: orders.map(value => value.id), message: 'Recovered the saved delivery without sending it again.' } : event ? { ok: true, message: 'Recovered the recorded inventory transaction without applying it again.' } : {}) }; await saveReceipt(receipt)
  }
  if (!receipt) {
    try { receipt = { id: command.id, panelId: command.panelId, profile: command.profile, ok: true, ...await executeCommand(command, frames), state: 'done', at: Date.now() } }
    catch (error) { receipt = { id: command.id, panelId: command.panelId, profile: command.profile, ok: false, message: error instanceof Error ? error.message : 'Panel action could not be completed.', state: 'done', at: Date.now() } }
    await saveReceipt(receipt)
  }
  await reportReceipt(receipt)
  state = { ...state, lastAction: receipt.message }; notify()
}
/** The global owner survives route changes. An IndexedDB transaction elects one publisher across tabs. */
export function startPanels(): () => void {
  references += 1
  if (!stopCurrentService) stopCurrentService = startPanelsService()
  let released = false
  return () => {
    if (released) return
    released = true; references = Math.max(0, references - 1)
    if (!references) { stopCurrentService?.(); stopCurrentService = undefined }
  }
}
function startPanelsService(): () => void {
  const run = ++generation, owner = randomId()
  let lastStatusAt = 0
  let active = true, timer: ReturnType<typeof setTimeout> | undefined, renewing = false
  let stopFeeds = () => {}
  void import('./panelsData').then(module => { if (active) stopFeeds = module.startPanelSourceFeeds() })
  const healthChannel = typeof BroadcastChannel === 'undefined' ? undefined : new BroadcastChannel('xtoc-panels-health')
  if (healthChannel) healthChannel.onmessage = event => {
    const health = event.data
    if (health?.type === 'published' && health.clientId === panelClientId() && Number.isFinite(health.at) && Math.abs(Date.now() - health.at) < 15000) {
      state = { ...state, publisherError: '' }; notify()
    }
  }
  const heartbeat = setInterval(() => { if (active && !renewing) { renewing = true; void claimLease(owner).catch(() => false).finally(() => { renewing = false }) } }, 4000)
  const tick = async () => {
    if (!active || run !== generation) return
    let phase: 'coordination' | 'connection' | 'projection' | 'publishing' | 'actions' = 'coordination'
    try {
      const publisher = await claimLease(owner)
      phase = 'connection'
      await connectPanels()
      if (!active || run !== generation) return
      if (Date.now() - lastStatusAt > 10000) { await refreshPanels(); lastStatusAt = Date.now() }
      phase = 'projection'
      const frames = await projectFrames()
      if (!active || run !== generation) return
      await decoratePanelResults(frames, state.panelFrames || {})
      // Every application tab gets a live preview; only the elected tab publishes and executes.
      state = { ...state, frames, projectionError: '' }; notify()
      if (publisher) {
        phase = 'actions'
        await flushPendingResults()
        phase = 'publishing'
        for (const packet of panelPublications('xtoc', panelClientId(), frames, Object.fromEntries(Object.entries(state.panelFrames || {}).map(([id, value]) => [id, { frames: value }])))) await request('publish', packet)
        state = { ...state, frames, connected: !state.status?.error, error: state.status?.error || '' }; notify()
        phase = 'actions'
        // The authenticated session supplies its client identity; no URL query is needed.
        const data = await request<{ ok: true; commands: PanelCommand[] }>('commands')
        if (!Array.isArray(data.commands)) throw new Error('The panel host returned invalid actions.')
        for (const command of data.commands) { if (!active || run !== generation) break; await processCommand(command, state.panelFrames?.[command.panelId] || frames) }
        state = { ...state, publisherError: '' }; notify()
        healthChannel?.postMessage({ type: 'published', clientId: panelClientId(), at: Date.now() })
      }
    } catch (error) {
      const message = (error instanceof Error ? error.message : 'Panels is reconnecting.').replace(/https?:\/\/\S+/gi, 'the local service').slice(0, 240)
      if (phase === 'projection') state = { ...state, projectionError: `Display data: ${message}` }
      else if (phase === 'connection') state = { ...state, connected: false, error: message }
      else state = { ...state, publisherError: `Display connection: ${message}` }
      const warning = `${phase}: ${message}`
      if (!warnedErrors.has(warning)) { warnedErrors.add(warning); console.warn('Panels publisher:', warning) }
      notify()
    }
    if (active && run === generation) timer = setTimeout(() => { void tick() }, state.connected ? 1500 : 5000)
  }
  void tick()
  return () => {
    active = false; generation += 1; stopFeeds(); clearInterval(heartbeat); healthChannel?.close(); if (timer) clearTimeout(timer)
    void claimLease(owner, true).catch(() => false)
  }
}
if (import.meta.hot) import.meta.hot.dispose(() => { references = 0; stopCurrentService?.(); stopCurrentService = undefined })
