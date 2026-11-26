/** Each role is atomic; all bytes, including Unicode and envelope, count toward the host limit. */
export const PANEL_PUBLISH_BYTES = 60 * 1024
export type PanelPublication = { app: string; clientId: string; merge: true; frames?: Record<string, unknown>; panelFrames?: Record<string, { frames: Record<string, unknown> }> }
export function panelPublications(app: string, clientId: string, frames: Record<string, unknown>, panels: Record<string, { frames: Record<string, unknown> }>, limit = PANEL_PUBLISH_BYTES): PanelPublication[] {
  if (Object.keys(panels).length > 32) throw new Error('A panel host supports up to 32 displays.')
  const size = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length
  const empty = (): PanelPublication => ({ app, clientId, merge: true })
  const packets: PanelPublication[] = []; let packet = empty(), count = 0
  const add = (role: string, frame: unknown, panelId?: string) => {
    const put = (value: PanelPublication) => { if (panelId === undefined) (value.frames ||= {})[role] = frame; else ((value.panelFrames ||= {})[panelId] ||= { frames: {} }).frames[role] = frame }
    const next = JSON.parse(JSON.stringify(packet)) as PanelPublication; put(next)
    if (size(next) > limit) {
      if (count) packets.push(packet)
      packet = empty(); put(packet); count = 1
      if (size(packet) > limit) throw new Error(`The ${role} page${panelId ? ' on ' + panelId : ''} exceeds the panel host limit. Shorten its custom text or context.`)
    } else { packet = next; count++ }
  }
  for (const [role, frame] of Object.entries(frames)) add(role, frame)
  for (const [panelId, value] of Object.entries(panels)) for (const [role, frame] of Object.entries(value.frames)) add(role, frame, panelId)
  if (count) packets.push(packet)
  return packets
}
