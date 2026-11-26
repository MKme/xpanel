import { useEffect, useRef, useState } from 'react'
import { configurePanel, confirmPanelDisplay, connectPanels, getPanelsState, refreshPanels, setupPanel, type PanelHostStatus, type PanelProfile } from '../core/panels'

const COLOR_MODES = [
  { label: 'Standard colors', colorOrder: 'bgr', invert: false },
  { label: 'Swap red and blue', colorOrder: 'rgb', invert: false },
  { label: 'Invert light and dark', colorOrder: 'bgr', invert: true },
  { label: 'Apply both corrections', colorOrder: 'rgb', invert: true },
] as const

export function PanelSetup({ status, role, paired, pairingRequired, onNotice }: { status?: PanelHostStatus; role: PanelProfile; paired: boolean; pairingRequired: boolean; onNotice: (message: string, error?: boolean) => void }) {
  const [expanded, setExpanded] = useState(!paired), [busy, setBusy] = useState(false)
  const [port, setPort] = useState(''), [board, setBoard] = useState('auto'), [ssid, setSsid] = useState(''), [password, setPassword] = useState(''), [name, setName] = useState('Desk display')
  const [code, setCode] = useState(''), [existingId, setExistingId] = useState('')
  const submitted = useRef<{ id?: string; panelId?: string; password: string } | null>(null)
  const job = status?.setupJob, jobActive = !!job && ['running', 'pairing', 'activating', 'busy', 'probing', 'flashing', 'display-check'].includes(job.state)
  const ports = status?.usbPorts || [], boards = status?.firmware.boards || [], selectedPort = port || (ports.length === 1 ? ports[0].port : '')
  useEffect(() => {
    const value = submitted.current
    if (value && job && job.id === value.id && job.panelId) value.panelId = job.panelId
    if (value && job?.state === 'complete' && (value.id ? value.id === job.id : value.panelId && value.panelId === job.panelId)) { setPassword(current => current === value.password ? '' : current); submitted.current = null }
    if (jobActive) setExpanded(true)
  }, [job?.id, job?.state, job?.panelId, jobActive])
  useEffect(() => { if (paired && !jobActive) setExpanded(false) }, [paired]) // The operator can reopen setup to add another panel.
  const run = async (action: () => Promise<void>) => { setBusy(true); try { await action() } catch (failure) { onNotice(failure instanceof Error ? failure.message : 'Retry the display setup.', true) } finally { setBusy(false) } }
  return <details className="xp-setup panels-setup" open={expanded} onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary><span><strong>{paired ? 'Add another display' : 'Connect your first display'}</strong><small>USB → Wi-Fi → automatic secure pairing</small></span><span className="xp-muted">{jobActive ? 'Setup in progress' : 'USB SETUP'}</span></summary>
    <div className="xp-setup-body">
      <p className="xp-muted">Connect the CYD by USB, enter its 2.4 GHz Wi-Fi, then set up the display. Keep USB connected until its saved connection is confirmed. Allow the MANET helper for the local network when Windows asks. Follow the calibration targets on first touch when prompted.</p>
      {pairingRequired && <div className="xp-source-editor"><h3>Connect this browser</h3><label className="xp-field">Display code<input value={code} maxLength={12} inputMode="numeric" autoComplete="off" onChange={event => setCode(event.target.value.replace(/\D/g, ''))} /></label><button className="xp-button" disabled={busy || code.length < 4} onClick={() => { void run(async () => { await connectPanels(code); setCode(''); await refreshPanels() }) }}>Connect</button></div>}
      {paired && <p className="xp-muted">To update a paired display, choose its USB connection and Update connected display. Its saved Wi-Fi and pairing are reused automatically.</p>}
      <div className="xp-form-grid">
        <label className="xp-field">USB display<select value={selectedPort} onChange={event => setPort(event.target.value)}><option value="">{ports.length ? 'Choose USB display' : 'Connect a display by USB'}</option>{ports.map(value => <option key={value.port} value={value.port}>{value.description} · {value.port}</option>)}</select></label>
        <label className="xp-field">Board<select value={board} onChange={event => setBoard(event.target.value)}><option value="auto">Auto detect CYD</option>{boards.map(value => <option key={value.id} value={value.id}>{value.label}</option>)}</select></label>
        <label className="xp-field">Display name<input value={name} maxLength={40} onChange={event => setName(event.target.value)} /></label>
        <label className="xp-field">Wi-Fi network<input value={ssid} maxLength={32} autoComplete="off" onChange={event => setSsid(event.target.value)} /></label>
        <label className="xp-field">Wi-Fi password<input type="password" value={password} maxLength={63} autoComplete="new-password" onChange={event => setPassword(event.target.value)} /></label>
      </div>
      <div className="xp-actions"><button className="xp-primary" disabled={busy || jobActive || !status?.firmware.available || !selectedPort || !ssid.trim()} onClick={() => { void run(async () => { const secret = password; await setupPanel({ port: selectedPort, board, ssid: ssid.trim(), password: secret, name: name.trim() || 'Desk display', profile: role }); const current = getPanelsState().status?.setupJob; submitted.current = { id: current?.id, panelId: current?.panelId, password: secret }; if (current?.state === 'complete') { setPassword(value => value === secret ? '' : value); submitted.current = null } onNotice('Installing and confirming the USB-connected display. Your Wi-Fi entry stays in this form until its saved connection is verified.') }) }}>{busy || jobActive ? 'Connecting display…' : 'Set up display'}</button>{paired && <button className="xp-button" disabled={busy || jobActive || !status?.firmware.available || !selectedPort} onClick={() => { void run(async () => { await setupPanel({ port: selectedPort, reuseSettings: true }); onNotice('Checking the USB-connected display and confirming its saved connection. Existing Wi-Fi, pairing and screen settings are retained.') }) }}>Update connected display</button>}<button className="xp-button" onClick={() => { void run(refreshPanels) }}>Find connected displays</button></div>
      {status && !status.firmware.available && <p className="xp-muted">Display firmware needs attention in this installation. Reopen the current complete XTOC package, then retry.</p>}
      {job && job.state !== 'idle' && <div className="xp-job panels-job" role="status"><span>{job.step || job.state}</span><strong>{job.message}</strong>{typeof job.progress === 'number' && <progress max={100} value={job.progress}>{job.progress}%</progress>}</div>}
      {job?.state === 'display-check' && job.displayCheck?.required && <section className="xp-source-editor" aria-labelledby="panel-colors-title">
        <h3 id="panel-colors-title">Check your display's colors</h3>
        <p>{job.displayCheck.calibrated ? 'Compare the color bars on the physical display with these labels. Try a correction until red, green, blue, black, white and teal match, then confirm.' : 'First tap the three calibration targets on the physical display. The color check becomes available when calibration is saved.'}</p>
        <div className="xp-actions" aria-label="Reference display colors">{[['Red', '#ff0000'], ['Green', '#00ff00'], ['Blue', '#0000ff'], ['Black', '#000000'], ['White', '#ffffff'], ['Teal', '#62edd8']].map(([label, color]) => <span key={label}><span aria-hidden="true" style={{ display: 'inline-block', width: 20, height: 20, verticalAlign: 'middle', marginRight: 4, background: color, border: '1px solid #93b8b0' }} />{label}</span>)}</div>
        <div className="xp-actions">{COLOR_MODES.map(mode => <button key={mode.label} className="xp-button" type="button" disabled={busy || !job.displayCheck?.calibrated || job.displayCheck.awaitingProof} aria-pressed={job.displayCheck?.mode.colorOrder === mode.colorOrder && job.displayCheck.mode.invert === mode.invert} onClick={() => { void run(async () => { await confirmPanelDisplay({ jobId: job.id!, panelId: job.panelId!, port: job.port || selectedPort, colorOrder: mode.colorOrder, invert: mode.invert, confirm: false }); onNotice('Compare this color test on the physical display, then confirm the matching colors.') }) }}>{mode.label}</button>)}</div>
        <button className="xp-primary" type="button" disabled={busy || !job.displayCheck.calibrated || job.displayCheck.awaitingProof || !job.id || !job.panelId} onClick={() => { void run(async () => { await confirmPanelDisplay({ jobId: job.id!, panelId: job.panelId!, port: job.port || selectedPort, colorOrder: job.displayCheck!.mode.colorOrder, invert: job.displayCheck!.mode.invert, confirm: true }); onNotice('Saving the verified screen colors and confirming the display over LAN.') }) }}>Colors look correct</button>
      </section>}
      {job?.state === 'pairing' && job.panelId && <details className="xp-secondary panels-confirm"><summary>Pair with a physical code (optional)</summary><p className="xp-muted">USB setup pairs automatically. Use the displayed code when a confirmation is needed.</p><label className="xp-field">Display code<input value={code} inputMode="numeric" autoComplete="off" maxLength={12} onChange={event => setCode(event.target.value.replace(/\D/g, ''))} /></label><button className="xp-button" disabled={busy || code.length < 4} onClick={() => { void run(async () => { await configurePanel({ panelId: job.panelId!, code, profile: role, name: name.trim() || 'Desk display' }); setCode(''); onNotice('Display paired.') }) }}>Pair display</button></details>}
      <details className="xp-secondary"><summary>Pair an already prepared display</summary><div className="xp-form-grid"><label className="xp-field">Display<select value={existingId} onChange={event => setExistingId(event.target.value)}><option value="">Choose display</option>{status?.panels.filter(panel => !panel.paired).map(panel => <option key={panel.id} value={panel.id}>{panel.name || panel.id}</option>)}</select></label><label className="xp-field">Code<input value={code} maxLength={12} inputMode="numeric" autoComplete="off" onChange={event => setCode(event.target.value.replace(/\D/g, ''))} /></label></div><button className="xp-button" disabled={busy || !existingId || code.length < 4} onClick={() => { void run(async () => { await configurePanel({ panelId: existingId, profile: role, name: name.trim() || 'Desk display', code }); setCode(''); setExistingId(''); onNotice('Display paired.') }) }}>Pair display</button></details>
    </div>
  </details>
}
