export type PanelProfile = 'radio' | 'team' | 'alerts'
export type PanelLine = { label: string; value: string; tone?: 'normal' | 'good' | 'warning' | 'danger' }
export type PanelFrame = { title: string; lines: PanelLine[]; buttons: { id: string; label: string }[]; updatedAt: number }
export type PanelFrames = Record<PanelProfile, PanelFrame>
export type PanelCommand = { id: string; panelId: string; action: string; profile: PanelProfile; createdAt: number; expiresAt: number }
export type PanelAdapter = 'halow' | 'meshtastic' | 'meshcore' | 'reticulum'
export type PanelSettings = { senderUnitId: number | null; teamUnitId: number | null; adapter: PanelAdapter }
export type PanelAttention = { label: string; message: string; severity: string; receivedAt: number; acknowledged: boolean; test: boolean; ackAction?: string; category?: string; openAction?: string; openLabel?: string; statusLabel?: string; timeLabel?: string; priority?: number; needsAttention?: boolean }
export function selectPanelAttention(candidates: PanelAttention[]): PanelAttention | undefined {
  return [...candidates].sort((a, b) => (b.priority || 0) - (a.priority || 0) || b.receivedAt - a.receivedAt)[0]
}
export function teamPanelAttention(members: { unitId: number; label: string; radioAlert?: { state: 'SOS' | 'HELP' | 'MEDICAL' | 'CLEAR'; at: number } }[]): PanelAttention[] {
  return members.filter(member => member.radioAlert && member.radioAlert.state !== 'CLEAR').map(member => ({
    label: member.label || `U${member.unitId}`, message: `${member.radioAlert!.state} · Unit ${member.unitId}`, severity: 'High', receivedAt: member.radioAlert!.at,
    acknowledged: false, test: false, category: 'Team alert', statusLabel: `${member.radioAlert!.state} reported`, timeLabel: 'Reported',
    priority: member.radioAlert!.state === 'SOS' ? 100 : member.radioAlert!.state === 'MEDICAL' ? 95 : 90, needsAttention: true, openAction: 'team:open', openLabel: 'Open team',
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
  const radio: PanelFrame = { title: 'XTOC · Radio', updatedAt: source.now, lines: [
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
  const team: PanelFrame = { title: 'XTOC · Team', updatedAt: source.now, lines: [{ label: 'Roster', value: `${source.members.length} members` }, ...shown.map(member => ({
    label: short(member.label || `U${member.unitId}`, 24), value: short(`${member.status || 'UNKNOWN'} · ${panelAge(member.lastCommsAt || member.lastSeenAt, source.now)}`),
  }))], buttons: [{ id: 'team:open', label: 'Open team' }] }
  const alert = source.alert
  const alerts: PanelFrame = { title: 'XTOC · Alerts', updatedAt: source.now, lines: alert ? [
    { label: alert.test ? 'TEST · Sensor' : alert.category || 'Sensor', value: short(alert.label, 32) },
    { label: 'Alert', value: short(alert.message), tone: alert.acknowledged ? 'normal' : 'danger' },
    { label: alert.timeLabel || 'Received', value: panelAge(alert.receivedAt, source.now) },
    { label: 'Attention', value: alert.statusLabel ? short(`${alert.statusLabel} · ${source.alertCount} items`) : (alert.acknowledged ? 'Acknowledged locally' : `${source.alertCount} need attention`), tone: alert.acknowledged ? 'good' : 'warning' },
  ] : [{ label: 'Alerts', value: 'No received alerts' }], buttons: [{ id: alert?.openAction || 'alerts:open', label: alert?.openLabel || 'Open sensors' }] }
  if (alert?.ackAction && !alert.acknowledged && !alert.test) alerts.buttons.unshift({ id: alert.ackAction, label: 'Acknowledge' })
  return { radio, team, alerts }
}
export function validatePanelCommand(command: PanelCommand, frames: PanelFrames, now = Date.now()): void {
  if (!command || typeof command.id !== 'string' || !/^[\w:.-]{1,128}$/.test(command.id) || typeof command.panelId !== 'string' || !command.panelId || command.panelId.length > 128 || typeof command.action !== 'string' || !/^[\w:.-]{1,160}$/.test(command.action) || !['radio', 'team', 'alerts'].includes(command.profile)) throw new Error('Invalid panel action.')
  if (!Number.isFinite(command.createdAt) || !Number.isFinite(command.expiresAt) || command.createdAt > now + 30_000 || command.expiresAt <= now || command.expiresAt < command.createdAt) throw new Error('Panel action expired. Touch the current screen again.')
  if (!frames[command.profile].buttons.some(button => button.id === command.action)) throw new Error('The displayed action changed. Touch the refreshed screen again.')
}
