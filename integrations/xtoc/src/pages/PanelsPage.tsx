import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { listMembers } from '../core/db'
import { allowPanelLocation, configurePanel, connectPanels, getPanelSettings, getPanelsState, panelClientId, refreshPanels, removePanel, savePanelSettings, setupPanel, startPanels, subscribePanels } from '../core/panels'
import type { PanelDevice, PanelFrame, PanelProfile, PanelSettings } from '../core/panels'
import type { TeamMember } from '../core/types'
import './PanelsPage.css'

const profiles: { id: PanelProfile; label: string; description: string }[] = [
  { id: 'radio', label: 'Radio desk', description: 'Latest message, connection status, Received reply and a GPS-backed check-in.' },
  { id: 'team', label: 'Team watch', description: 'Roster status and the age of each member’s latest report.' },
  { id: 'alerts', label: 'Alert station', description: 'Team SOS, Rayhunter detections, matched triggers and Intel Hits.' },
]
const errorText = (error: unknown) => error instanceof Error ? error.message : 'Please retry the action.'

function Preview({ frame, label }: { frame?: PanelFrame; label: string }) {
  return <div className="panels-screen" aria-label={`${label} display preview`}>
    <div className="panels-screen-title">{frame?.title || label}<span>LAN</span></div>
    <div className="panels-screen-lines">{frame ? frame.lines.map((line, index) => <div className={`panels-reading panels-tone-${line.tone || 'normal'}`} key={index}>
      <span>{line.label}</span><strong>{line.value}</strong>
    </div>) : <p>Live readings appear when the panel connection is ready.</p>}</div>
    <div className="panels-screen-buttons">{frame?.buttons.map(button => <span key={button.id}>{button.label}</span>)}</div>
  </div>
}

function DeviceCard({ panel, run }: { panel: PanelDevice; run: (action: () => Promise<void>) => Promise<void> }) {
  const [name, setName] = useState(panel.name)
  const [profile, setProfile] = useState(panel.profile)
  const [code, setCode] = useState('')
  const [control, setControl] = useState(panel.permissions?.control !== false)
  const [busy, setBusy] = useState(false)
  const owned = panel.ownerApp === 'xtoc' && panel.clientId === panelClientId()
  const act = async (action: () => Promise<void>) => { setBusy(true); try { await run(action) } finally { setBusy(false) } }
  return <article className="card panels-device">
    <div className="panels-card-heading"><h3>{panel.name || 'Touch display'}</h3><span className={`pill ${panel.online ? 'panels-online' : ''}`}>{panel.online ? 'Online' : 'Reconnecting'}</span></div>
    {owned || !panel.paired ? <>
      <label>Display name<input value={name} maxLength={40} onChange={event => setName(event.target.value)} /></label>
      <label>Display role<select value={profile} onChange={event => setProfile(event.target.value as PanelProfile)}>{profiles.map(item => <option value={item.id} key={item.id}>{item.label}</option>)}</select></label>
      {!panel.paired && <label>Code shown on display<input value={code} inputMode="numeric" autoComplete="off" maxLength={12} onChange={event => setCode(event.target.value.replace(/\D/g, ''))} /></label>}
      <label className="panels-control-permission"><input type="checkbox" checked={control} onChange={event => setControl(event.target.checked)} />Allow touchscreen actions</label>
      <div className="row panels-actions">
        <button className="btn" disabled={busy || (!panel.paired && code.length < 4)} onClick={() => { void act(async () => { await configurePanel({ panelId: panel.id, name: name.trim() || 'Touch display', profile, permissions: { view: true, control }, ...(!panel.paired ? { code } : {}) }); setCode('') }) }}>{panel.paired ? 'Save display' : 'Pair display'}</button>
        {panel.paired && <button className="btn" disabled={busy} onClick={() => { void act(() => removePanel(panel.id)) }}>Unpair</button>}
      </div>
    </> : <p className="muted">Assigned to {panel.ownerApp.toUpperCase()}. Manage this display in its paired application.</p>}
    {panel.frame && <Preview frame={panel.frame} label={panel.name} />}
  </article>
}

export function PanelsPage() {
  const [state, setState] = useState(getPanelsState)
  const [settings, setSettings] = useState<PanelSettings>(getPanelSettings)
  const [members, setMembers] = useState<TeamMember[]>([])
  const [profile, setProfile] = useState<PanelProfile>('radio')
  const [port, setPort] = useState(''), [board, setBoard] = useState('')
  const [ssid, setSsid] = useState(''), [password, setPassword] = useState(''), [name, setName] = useState('Desk display')
  const [pairCode, setPairCode] = useState(''), [pairPanelId, setPairPanelId] = useState('')
  const [busy, setBusy] = useState(false), [message, setMessage] = useState(''), [error, setError] = useState('')
  const [connectionError, setConnectionError] = useState('')
  const setupSubmission = useRef<{ id?: string; panelId?: string; password: string } | null>(null)
  const status = state.status, job = status?.setupJob
  const ports = status?.usbPorts || [], boards = status?.firmware.boards || []
  const selectedPort = port || (ports.length === 1 ? ports[0].port : ''), selectedBoard = board || boards[0]?.id || ''
  useEffect(() => {
    const stopPanels = startPanels()
    const unsubscribe = subscribePanels(() => { setState(getPanelsState()); setSettings(getPanelSettings()) })
    let active = true, pending = false
    const refresh = async () => {
      if (pending) return
      pending = true
      try {
        await refreshPanels(); const currentMembers = await listMembers()
        if (active) {
          setMembers(currentMembers); setConnectionError('')
          const currentJob = getPanelsState().status?.setupJob, submitted = setupSubmission.current
          if (submitted && currentJob) {
            if (submitted.id && currentJob.id === submitted.id && currentJob.panelId) submitted.panelId = currentJob.panelId
            if (currentJob.state === 'complete' && ((submitted.id && currentJob.id === submitted.id) || (submitted.panelId && currentJob.panelId === submitted.panelId))) {
              setPassword(current => current === submitted.password ? '' : current); setupSubmission.current = null
            }
          }
        }
      }
      catch (failure) { if (active) setConnectionError(errorText(failure)) }
      finally { pending = false }
    }
    void refresh()
    const timer = setInterval(() => { void refresh() }, 3000)
    return () => { active = false; clearInterval(timer); unsubscribe(); stopPanels() }
  }, [])
  const run = async (action: () => Promise<void>) => {
    setError(''); setMessage('')
    try { await action() } catch (failure) { setError(errorText(failure)) }
  }
  const saveSettings = (next: PanelSettings) => { setSettings(next); savePanelSettings(next) }
  const jobActive = !!job && ['running', 'pairing', 'activating', 'busy'].includes(job.state)
  const waitingPair = job?.state === 'pairing' && job.pairCode && job.panelId
  const noticeError = error || state.projectionError || state.publisherError || connectionError || state.error
  return <div className="page panels-page">
    <div className="panels-heading"><div><div className="panels-eyebrow">CONNECTED DISPLAYS</div><h2 className="pageTitle">Panels</h2><p className="muted">Put a radio desk, team watch or alert station on your ESP32 touchscreen.</p></div><span className="pill">{state.projectionError ? 'Display data needs attention' : state.publisherError ? 'Display connection needs attention' : state.connected ? 'Host connected' : state.error || connectionError ? 'Needs attention' : 'Connecting automatically'}</span></div>
    <div className="card panels-notice" role={noticeError ? 'alert' : 'status'} aria-live="polite"><span>{noticeError || message || 'Display readings update automatically as you use XTOC.'}</span><button className="btn" style={{ visibility: noticeError ? 'visible' : 'hidden' }} disabled={!noticeError} onClick={() => { void run(refreshPanels) }}>Retry connection</button></div>
    {state.pairingRequired && <section className="card panels-connect"><h3>Connect this browser</h3><p>Enter the pairing code shown on your display to connect to its local host.</p><label>Display code<input value={pairCode} inputMode="numeric" autoComplete="off" maxLength={12} onChange={event => setPairCode(event.target.value.replace(/\D/g, ''))} /></label><button className="btn" disabled={pairCode.length < 4} onClick={() => { void run(async () => { await connectPanels(pairCode); setPairCode(''); await refreshPanels() }) }}>Connect</button></section>}
    <section className="panels-workspace">
      <div className="card panels-role-picker"><h3>Choose what to display</h3><div className="panels-profile-list">{profiles.map(item => <button className={`panels-profile ${profile === item.id ? 'is-active' : ''}`} key={item.id} onClick={() => setProfile(item.id)} aria-pressed={profile === item.id}><strong>{item.label}</strong><span>{item.description}</span></button>)}</div>
        <div className="panels-fields"><label>Sending team member<select value={settings.senderUnitId || ''} onChange={event => saveSettings({ ...settings, senderUnitId: Number(event.target.value) || null })}><option value="">Choose identity for touch sends</option>{members.map(member => <option key={member.unitId} value={member.unitId}>{member.label || `U${member.unitId}`} · U{member.unitId}</option>)}</select></label>
          <label>Send through<select value={settings.adapter} onChange={event => saveSettings({ ...settings, adapter: event.target.value as PanelSettings['adapter'] })}><option value="halow">MANET / LAN</option><option value="meshtastic">Meshtastic · saved channel or recipient</option><option value="meshcore">MeshCore · saved channel</option><option value="reticulum">Reticulum · saved destination</option></select></label>
          <label>Team watch<select value={settings.teamUnitId || ''} onChange={event => saveSettings({ ...settings, teamUnitId: Number(event.target.value) || null })}><option value="">Latest team reports</option>{members.map(member => <option key={member.unitId} value={member.unitId}>{member.label || `U${member.unitId}`}</option>)}</select></label>
          <button className="btn" onClick={() => { void run(async () => { await allowPanelLocation(); setMessage('Location is ready for touchscreen check-ins.') }) }}>Allow location for check-ins</button>
        </div><p className="muted panels-small">Touch sends use the selected connection’s saved destination and appear in <Link to="/comms?delivery=1">delivery history</Link>. Received replies address the sender of the displayed message. Check-ins use the computer’s current location.</p>
      </div><div className="panels-preview-wrap"><Preview frame={state.frames?.[profile]} label={profiles.find(item => item.id === profile)!.label} /><p className="muted panels-small">Live preview · buttons on the physical display control XTOC.</p>{state.lastAction && <p role="status" className="panels-last-action">{state.lastAction}</p>}</div>
    </section>
    <section className="card panels-setup"><div className="panels-card-heading"><h3>Add a display</h3><button className="btn" onClick={() => { void run(refreshPanels) }}>Find connected displays</button></div><p>Connect your Cheap Yellow Display by USB. Choose its board, enter the Wi-Fi it will use, and select <strong>Set up display</strong>. Keep USB connected while XTOC confirms the secure connection and saved settings. USB setup pairs automatically. Follow the calibration targets on first touch when prompted.</p>
      <div className="panels-setup-grid"><label>USB display<select value={selectedPort} onChange={event => setPort(event.target.value)}><option value="">{ports.length ? 'Choose USB display' : 'Connect a display by USB'}</option>{ports.map(item => <option key={item.port} value={item.port}>{item.description} · {item.port}</option>)}</select></label>
        <label>Board<select value={selectedBoard} onChange={event => setBoard(event.target.value)}><option value="">Choose board</option>{boards.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
        <label>Display name<input value={name} maxLength={40} onChange={event => setName(event.target.value)} /></label>
        <label>Wi-Fi network<input value={ssid} maxLength={32} autoComplete="off" onChange={event => setSsid(event.target.value)} /></label>
        <label>Wi-Fi password<input type="password" value={password} maxLength={63} autoComplete="new-password" onChange={event => setPassword(event.target.value)} /></label>
      </div><button className="btn panels-primary" disabled={busy || jobActive || !status?.firmware.available || !selectedPort || !selectedBoard || !ssid.trim()} onClick={() => { setBusy(true); const submittedPassword = password; void run(async () => { await setupPanel({ port: selectedPort, board: selectedBoard, ssid: ssid.trim(), password: submittedPassword, name: name.trim() || 'Desk display', profile }); const submittedJob = getPanelsState().status?.setupJob; setupSubmission.current = { id: submittedJob?.id, panelId: submittedJob?.panelId, password: submittedPassword }; setMessage('Display setup started. Follow its progress below.') }).finally(() => setBusy(false)) }}>Set up display</button>
      {status && !status.firmware.available && <p className="muted">Display firmware needs attention in this installation. Reopen the current complete XTOC package, then retry.</p>}
      {job && <div className="panels-job" role="status"><strong>{job.step || job.state}</strong><p>{job.message}</p>{typeof job.progress === 'number' && <progress max={100} value={job.progress}>{job.progress}%</progress>}</div>}
      {waitingPair && <details className="panels-confirm"><summary>Pair with a physical code (optional)</summary><p>USB setup pairs automatically. Use this option when you need to confirm the code shown on the display.</p><label>Display code<input inputMode="numeric" autoComplete="off" value={pairCode} maxLength={12} onChange={event => setPairCode(event.target.value.replace(/\D/g, ''))} /></label><button className="btn" disabled={pairCode.length < 4} onClick={() => { void run(async () => { await configurePanel({ panelId: job!.panelId!, code: pairCode, name: name.trim() || 'Desk display', profile }); setPairCode(''); setMessage('Display paired. Your selected role is live.') }) }}>Pair display</button></details>}
      <details className="panels-existing"><summary>Pair an already prepared display</summary><p>Choose the display found on the LAN and enter the code on its screen.</p><label>Display<select value={pairPanelId} onChange={event => setPairPanelId(event.target.value)}><option value="">Choose display</option>{(status?.panels || []).filter(panel => !panel.paired).map(panel => <option key={panel.id} value={panel.id}>{panel.name || panel.id}</option>)}</select></label><label>Code<input inputMode="numeric" value={pairCode} maxLength={12} autoComplete="off" onChange={event => setPairCode(event.target.value.replace(/\D/g, ''))} /></label><button className="btn" disabled={!pairPanelId || pairCode.length < 4} onClick={() => { void run(async () => { await configurePanel({ panelId: pairPanelId, code: pairCode, profile, name: name.trim() || 'Desk display' }); setPairCode(''); setPairPanelId('') }) }}>Pair display</button></details>
    </section>
    <section><div className="panels-card-heading"><h3>Your displays</h3><span className="muted">{status?.panels.filter(panel => panel.paired).length || 0} paired</span></div><div className="panels-devices">{status?.panels.length ? status.panels.map(panel => <DeviceCard key={panel.id} panel={panel} run={run} />) : <div className="card muted">Your displays appear here after discovery. Choose a role for each one.</div>}</div></section>
    <section className="card panels-help"><strong>Use it each day</strong><p>Power the display and open XTOC on its saved local network. It reconnects and restores its role automatically. Radio, team and alert information keep updating as you use other modules. Each reading shows its age; the display reconnects when the connection returns.</p><a href={`${import.meta.env.BASE_URL}guides/xpanel.html`} target="_blank" rel="noreferrer">Panels guide</a>{' · '}<a href={`${import.meta.env.BASE_URL}guides/xpanel.pdf`} target="_blank" rel="noreferrer">Printable guide</a></section>
  </div>
}
