import type { PanelMapInput, PanelMapSnippet } from './panelsMap'
export const PANEL_PROFILES = ['radio', 'team', 'dispatch', 'alerts', 'power', 'navigation', 'supply'] as const
export type PanelProfile = typeof PANEL_PROFILES[number]
export const PANEL_ROLE_INFO: Record<PanelProfile, { label: string; description: string }> = {
  radio: { label: 'Radio console', description: 'Messages, recipients and quick replies' }, team: { label: 'Team status', description: 'People, squads and check-ins' }, dispatch: { label: 'Dispatch', description: 'Tasks, deadlines and status reports' }, alerts: { label: 'Alert station', description: 'Events, sensors and priority attention' }, power: { label: 'Power monitor', description: 'Equipment readings, trends and warnings' }, navigation: { label: 'Navigation', description: 'Waypoint direction, distance and arrival' }, supply: { label: 'Supply desk', description: 'Stock, requests and signed transactions' },
}
export const PANEL_THEME = { accent: '#62edd8', text: '#dff6f0', background: '#08100f', panel: '#101a19' }
export type PanelBinding = { role?: PanelProfile; sourceType: string; sourceId: string; label?: string; recipientId?: number; quantity?: number }
export type PanelRecord = { kind: string; id: string; revision?: string }
export type PanelButton = { id: string; label: string; color?: string; confirm?: boolean }
export const PANEL_ACTIONS: Record<PanelProfile, PanelButton[]> = {
  radio: [{ id: 'radio.received', label: 'Received' }, { id: 'radio.checkpoint', label: 'At checkpoint' }, { id: 'radio.supplies', label: 'Need supplies', confirm: true }, { id: 'radio.recipient', label: 'Next recipient' }, { id: 'radio:checkin', label: 'Check in OK' }, { id: 'panel.open', label: 'Open messages' }],
  team: [{ id: 'team.request', label: 'Request check-in', confirm: true }, { id: 'team.next', label: 'Next person' }, { id: 'team.map', label: 'Open map' }, { id: 'radio:checkin', label: 'Check in OK' }, { id: 'panel.open', label: 'Open person' }],
  dispatch: [{ id: 'dispatch.received', label: 'Report received', confirm: true }, { id: 'dispatch.progress', label: 'Report progress', confirm: true }, { id: 'dispatch.complete', label: 'Report complete', confirm: true }, { id: 'dispatch.next', label: 'Next task' }, { id: 'panel.open', label: 'Open task' }],
  alerts: [{ id: 'alerts.ack', label: 'Acknowledge' }, { id: 'power.ack', label: 'Acknowledge warning' }, { id: 'alerts.next', label: 'Next alert' }, { id: 'panel.open', label: 'Open event' }],
  power: [{ id: 'power.next', label: 'Switch equipment' }, { id: 'power.trend', label: 'Trend / readings' }, { id: 'power.ack', label: 'Acknowledge warning' }, { id: 'panel.open', label: 'Open equipment' }],
  navigation: [{ id: 'navigation.next', label: 'Next waypoint' }, { id: 'navigation.arrived', label: 'Report arrival', confirm: true }, { id: 'panel.open', label: 'Open map' }],
  supply: [{ id: 'supply.issue', label: 'Issue', confirm: true }, { id: 'supply.receive', label: 'Receive', confirm: true }, { id: 'supply.request', label: 'Request', confirm: true }, { id: 'supply.receive-transfer', label: 'Receive incoming', confirm: true }, { id: 'supply.dispatch', label: 'Issue transfer', confirm: true }, { id: 'supply.next', label: 'Next item' }, { id: 'panel.open', label: 'Open stock' }],
}
export const PANEL_DEFAULT_BUTTONS: Record<PanelProfile, string[]> = { radio: ['radio.received', 'radio.checkpoint', 'radio.supplies', 'panel.open'], team: ['team.request', 'team.next', 'team.map', 'panel.open'], dispatch: ['dispatch.received', 'dispatch.progress', 'dispatch.complete', 'panel.open'], alerts: ['alerts.ack', 'power.ack', 'alerts.next', 'panel.open'], power: ['power.next', 'power.trend', 'power.ack', 'panel.open'], navigation: ['navigation.next', 'navigation.arrived', 'panel.open'], supply: ['supply.issue', 'supply.receive', 'supply.request', 'panel.open'] }
export type PanelTheme = typeof PANEL_THEME
export type PanelSendContext = { senderUnitId: number; adapter: PanelAdapter; teamId: string; route: import('./delivery').DeliveryRoute; mode: 'C' | 'S'; kid?: number; recipientId?: string | number; replies: Record<string, string> }
export type PanelLayout = { labels?: Record<string, string>; colors?: Record<string, string>; buttons?: Partial<Record<PanelProfile, PanelButton[]>>; pages?: PanelProfile[]; bindings?: Partial<Record<PanelProfile, PanelBinding>> }
export type PanelConfiguration = { permissions?: { view?: boolean; control?: boolean }; binding?: PanelBinding; profileName?: string; theme?: PanelTheme; buttons?: PanelButton[]; layout?: PanelLayout; alertTakeover?: { enabled: boolean; minPriority: 'warning' | 'critical'; holdSeconds: number }; display?: { colorOrder: 'auto' | 'rgb' | 'bgr'; invert: 'auto' | boolean } }
export type PanelLine = { label: string; value: string; tone?: 'normal' | 'good' | 'warning' | 'danger' }
export type PanelFrame = { mapInput?: PanelMapInput; mapSnippet?: PanelMapSnippet; title: string; lines: PanelLine[]; buttons: PanelButton[]; updatedAt: number; context?: PanelSendContext; layout?: 'standard' | 'metric' | 'navigation'; metric?: { label: string; value: string; unit?: string }; bearing?: { degrees: number; distance: string; label?: string }; trend?: { label: string; unit?: string; values: number[] }; record?: PanelRecord; priority?: 'normal' | 'warning' | 'critical'; actionResult?: { state: string; message: string; at: number; commandId?: string; outboxId?: string }; progress?: { value: number; label?: string } }
export type PanelFrames = Record<PanelProfile, PanelFrame>
export type PanelCommand = { id: string; panelId: string; action: string; profile: PanelProfile; createdAt: number; expiresAt: number; binding?: PanelBinding; record?: PanelRecord; context?: PanelSendContext; frameId?: string; profileName?: string }
export type PanelAdapter = 'halow' | 'meshtastic' | 'meshcore' | 'reticulum'
export type PanelSettings = { senderUnitId: number | null; teamUnitId: number | null; adapter: PanelAdapter }
export type PanelAttention = { label: string; message: string; severity: string; receivedAt: number; acknowledged: boolean; test: boolean; ackAction?: string; category?: string; openAction?: string; openLabel?: string; statusLabel?: string; timeLabel?: string; priority?: number; needsAttention?: boolean; record?: PanelRecord }
export function selectPanelAttention(candidates: PanelAttention[]): PanelAttention | undefined {
  return [...candidates].sort((a, b) => (b.priority || 0) - (a.priority || 0) || b.receivedAt - a.receivedAt)[0]
}
export function teamPanelAttention(members: { unitId: number; label: string; radioAlert?: { state: 'SOS' | 'HELP' | 'MEDICAL' | 'CLEAR'; at: number } }[]): PanelAttention[] {
  return members.filter(member => member.radioAlert && member.radioAlert.state !== 'CLEAR').map(member => ({
    label: member.label || `U${member.unitId}`, message: `${member.radioAlert!.state} · Unit ${member.unitId}`, severity: 'High', receivedAt: member.radioAlert!.at,
    acknowledged: false, test: false, category: 'Team alert', statusLabel: `${member.radioAlert!.state} reported`, timeLabel: 'Reported',
    priority: member.radioAlert!.state === 'SOS' ? 100 : member.radioAlert!.state === 'MEDICAL' ? 95 : 90, needsAttention: true, openAction: 'team:open', openLabel: 'Open team', record: { kind: 'member', id: String(member.unitId) },
  }))
}
export type PanelSource = {
  now: number; teamName: string; connected: boolean; senderLabel?: string; transportLabel?: string
  message?: { text: string; receivedAt: number; replyAction?: string }
  members: { unitId: number; label: string; status?: string; lastSeenAt?: number; lastCommsAt?: number }[]
  selectedUnitId?: number | null
  alert?: PanelAttention
  alertCount: number
}
const short = (value: string, max = 72) => value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max)
export function panelAge(at: number | undefined, now: number): string {
  if (!at || !Number.isFinite(at) || at > now + 60_000) return 'Time unknown'
  const seconds = Math.max(0, Math.floor((now - at) / 1000))
  return seconds < 60 ? `${seconds}s ago` : seconds < 3600 ? `${Math.floor(seconds / 60)}m ago` : `${Math.floor(seconds / 3600)}h ago`
}
export function buildPanelFrames(source: PanelSource): PanelFrames {
  const radio: PanelFrame = { title: 'XTOC · Radio', updatedAt: source.message?.receivedAt || 0, lines: [
    { label: 'Team', value: short(source.teamName || 'XTOC', 40) },
    { label: short(source.transportLabel || 'LAN', 18), value: source.connected ? 'Connected' : 'Reconnecting', tone: source.connected ? 'good' : 'warning' },
    { label: source.message ? `Latest · ${panelAge(source.message.receivedAt, source.now)}` : 'Latest', value: short(source.message?.text || 'Waiting for a message') },
    { label: 'Send as', value: short(source.senderLabel || 'Choose identity in Panels', 40) },
  ], buttons: [{ id: 'radio:open', label: 'Open comms' }] }
  if (source.connected && source.senderLabel) {
    if (source.message?.replyAction) radio.buttons.unshift({ id: source.message.replyAction, label: 'Received' })
    radio.buttons.unshift({ id: 'radio:checkin', label: 'Check in OK' })
  }
  const sorted = [...source.members].sort((a, b) => (b.lastCommsAt || b.lastSeenAt || 0) - (a.lastCommsAt || a.lastSeenAt || 0))
  const selected = sorted.find(member => member.unitId === source.selectedUnitId)
  const shown = selected ? [selected] : sorted.slice(0, 3)
  const team: PanelFrame = { title: 'XTOC · Team', updatedAt: Math.max(0, ...shown.map(member => member.lastCommsAt || member.lastSeenAt || 0)), lines: [{ label: 'Roster', value: `${source.members.length} members` }, ...shown.map(member => ({
    label: short(member.label || `U${member.unitId}`, 24), value: short(`${member.status || 'UNKNOWN'} · ${panelAge(member.lastCommsAt || member.lastSeenAt, source.now)}`),
  }))], buttons: [{ id: 'team:open', label: 'Open team' }] }
  const alert = source.alert
  const alerts: PanelFrame = { title: 'XTOC · Alerts', updatedAt: alert?.receivedAt || 0, lines: alert ? [
    { label: alert.test ? 'TEST · Sensor' : alert.category || 'Sensor', value: short(alert.label, 32) },
    { label: 'Alert', value: short(alert.message), tone: alert.acknowledged ? 'normal' : 'danger' },
    { label: alert.timeLabel || 'Received', value: panelAge(alert.receivedAt, source.now) },
    { label: 'Attention', value: alert.statusLabel ? short(`${alert.statusLabel} · ${source.alertCount} items`) : (alert.acknowledged ? 'Acknowledged locally' : `${source.alertCount} need attention`), tone: alert.acknowledged ? 'good' : 'warning' },
  ] : [{ label: 'Alerts', value: 'No received alerts' }], buttons: [{ id: alert?.openAction || 'alerts:open', label: alert?.openLabel || 'Open sensors' }] }
  if (alert?.ackAction && !alert.acknowledged && !alert.test) alerts.buttons.unshift({ id: alert.ackAction, label: 'Acknowledge' })
  const waiting = (title: string, text: string): PanelFrame => ({ title, updatedAt: 0, lines: [{ label: 'Source', value: text }], buttons: [] })
  return { radio, team, alerts, dispatch: waiting('XTOC · Dispatch', 'Choose a task'), power: waiting('XTOC · Power', 'Choose connected equipment'), navigation: waiting('XTOC · Navigation', 'Choose a waypoint'), supply: waiting('XTOC · Supply', 'Choose a stock record') }
}
export function validatePanelCommand(command: PanelCommand, frames: PanelFrames, now = Date.now()): void {
  if (!command || typeof command.id !== 'string' || !/^[\w:.-]{1,128}$/.test(command.id) || typeof command.panelId !== 'string' || !command.panelId || command.panelId.length > 128 || typeof command.action !== 'string' || !/^[\w:.-]{1,160}$/.test(command.action) || !PANEL_PROFILES.includes(command.profile)) throw new Error('Invalid panel action.')
  if (!Number.isFinite(command.createdAt) || !Number.isFinite(command.expiresAt) || command.createdAt > now + 30_000 || command.expiresAt <= now || command.expiresAt < command.createdAt) throw new Error('Panel action expired. Touch the current screen again.')
  if (!frames[command.profile].buttons.some(button => button.id === command.action)) throw new Error('The displayed action changed. Touch the refreshed screen again.')
}

export function bindingForRole(config: PanelConfiguration | undefined, role: PanelProfile): PanelBinding | undefined {
  const binding = config?.layout?.bindings?.[role] || (config?.binding && (!config.binding.role || config.binding.role === role) ? config.binding : undefined)
  return binding?.sourceType === 'overview' || !binding?.sourceId ? undefined : binding
}
export function configurePanelFrame(frame: PanelFrame, role: PanelProfile, config?: PanelConfiguration): PanelFrame {
  if (config?.permissions?.view === false) return { title: 'Display paused', lines: [{ label: 'Viewing', value: 'Disabled in the application' }], buttons: [], updatedAt: 0 }
  const labels = config?.layout?.labels || {}, configured = config?.layout?.buttons?.[role] || (config?.binding?.role === role ? config.buttons : undefined)
  const desired: PanelButton[] = configured || PANEL_DEFAULT_BUTTONS[role].map(id => ({ id, label: '' }))
  const buttons = desired.flatMap(button => { const action = frame.buttons.find(value => value.id === button.id); return action ? [{ ...action, label: short(button.label || action.label, 24), ...(button.color ? { color: button.color } : {}), confirm: action.confirm || button.confirm }] : [] }).slice(0, 4)
  return { ...frame, title: short(labels[`${role}.title`] || frame.title, 40), lines: frame.lines.slice(0, 4).map((line, index) => ({ ...line, label: short(labels[`${role}.line${index}`] || line.label, 24) })), buttons }
}
