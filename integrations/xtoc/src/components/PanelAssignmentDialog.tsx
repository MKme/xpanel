import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { configurePanel, getPanelsState, panelClientId, refreshPanels, subscribePanels } from '../core/panels'
import { PANEL_PROFILES, PANEL_ROLE_INFO, PANEL_THEME, type PanelBinding, type PanelProfile } from '../core/panelsModel'
import '../pages/PanelsPage.css'

export function PanelAssignmentDialog() {
  const [request, setRequest] = useState<{ role: PanelProfile; binding: PanelBinding } | null>(null)
  const [state, setState] = useState(getPanelsState), [panelId, setPanelId] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState('')
  useEffect(() => {
    const open = (event: Event) => {
      const value = (event as CustomEvent).detail
      if (!PANEL_PROFILES.includes(value?.role) || typeof value?.binding?.sourceType !== 'string' || typeof value?.binding?.sourceId !== 'string' || value.binding.sourceId.length > 512) return
      setRequest({ role: value.role, binding: { role: value.role, sourceType: value.binding.sourceType, sourceId: value.binding.sourceId, label: String(value.binding.label || 'Selected source').slice(0, 80), ...(Number.isInteger(value.binding.recipientId) && value.binding.recipientId >= 0 && value.binding.recipientId <= 65535 ? { recipientId: value.binding.recipientId } : {}), ...(Number.isSafeInteger(value.binding.quantity) && value.binding.quantity > 0 ? { quantity: value.binding.quantity } : {}) } }); setError('')
      void refreshPanels().catch(failure => setError(failure instanceof Error ? failure.message : 'Reconnect the display host.'))
    }
    const unsubscribe = subscribePanels(() => setState(getPanelsState()))
    window.addEventListener('xsuite:show-on-display', open)
    return () => { unsubscribe(); window.removeEventListener('xsuite:show-on-display', open) }
  }, [])
  if (!request) return null
  const panels = state.status?.panels.filter(panel => panel.paired && panel.ownerApp === 'xtoc' && panel.clientId === panelClientId()) || []
  const selected = panels.find(panel => panel.id === panelId) || panels.find(panel => panel.online) || panels[0]
  return <div className="xp-dialog-backdrop" onKeyDown={event => { if (event.key === 'Escape' && !busy) setRequest(null) }}>
    <section className="xp-dialog panels-page" role="dialog" aria-modal="true" aria-labelledby="xp-assignment-title">
      <div className="xp-section-head"><div><span className="xp-kicker">SEND TO TOUCH DISPLAY</span><h2 id="xp-assignment-title">Show on display</h2></div><button className="xp-icon-button" aria-label="Close display picker" disabled={busy} onClick={() => setRequest(null)}>×</button></div>
      <div className="xp-selected-record"><span>{PANEL_ROLE_INFO[request.role].label}</span><strong>{request.binding.label}</strong></div>
      {panels.length ? <><label className="xp-field">Paired display<select autoFocus value={selected?.id || ''} onChange={event => setPanelId(event.target.value)}>{panels.map(panel => <option key={panel.id} value={panel.id}>{panel.name} · {panel.online ? 'Online' : 'Reconnecting'}</option>)}</select></label><p className="xp-muted">The display keeps this exact source and opens its record when you touch Open on PC.</p><button className="xp-primary" disabled={busy || !selected} onClick={() => {
        setBusy(true); setError('')
        const binding = { ...selected.layout?.bindings?.[request.role], ...request.binding }
        void configurePanel({ panelId: selected.id, name: selected.name, profile: request.role, binding, profileName: selected.profileName || PANEL_ROLE_INFO[request.role].label, theme: selected.theme || PANEL_THEME, layout: { ...selected.layout, bindings: { ...selected.layout?.bindings, [request.role]: binding } }, permissions: { view: true, control: selected.permissions?.control !== false } }).then(() => { window.dispatchEvent(new CustomEvent('xtoc:panel-assigned', { detail: { panelId: selected.id } })); setRequest(null) }).catch(failure => setError(failure instanceof Error ? failure.message : 'The assignment could not be saved.')).finally(() => setBusy(false))
      }}>{busy ? 'Assigning source…' : `Show on ${selected?.name || 'display'}`}</button></> : <p className="xp-muted">Pair a display in <Link to="/panels" onClick={() => setRequest(null)}>Panels</Link>, then choose Show on display again.</p>}
      {error && <p className="xp-error" role="alert">{error}</p>}
    </section>
  </div>
}
