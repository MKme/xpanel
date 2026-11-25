/** Small LAN touch displays, managed from the ordinary XCOM application. */
class PanelsModule {
  constructor() { this.root = document.getElementById('panels'); this.client = globalThis.xcomPanels; this.render(); this.bind(); this.unsubscribe = this.client.subscribe(state => this.update(state)); void this.refresh() }
  destroy() { this.unsubscribe?.() }
  esc(value) { return String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])) }
  get(id) { return this.root.querySelector('#' + id) }
  notice(text, error = false) { const node = this.get('panelsNotice'); node.textContent = text; node.dataset.tone = error ? 'error' : 'ok' }
  render() {
    this.root.innerHTML = `<div class="xModuleIntro"><div class="xModuleIntroTitle">Your XCOM desk and field panels</div><div class="xModuleIntroText">Put radio traffic, your team and important alerts on a small LAN touchscreen. Pair once, choose its role and XCOM restores the connection automatically. <a href="./guides/xpanel.html" target="_blank" rel="noreferrer">Illustrated panel guide</a></div></div>
      <div class="panelsToolbar"><span id="panelsHostState" role="status"></span><button class="xBtn xBtnSecondary" id="panelsRefresh" type="button">Find panels</button></div>
      <form id="panelsHostPair" class="panelsCard" hidden><h3>Connect this XCOM</h3><p>Enter the physical code shown on the display to authorize this XCOM on its LAN host.</p><label>Display code<input name="code" inputmode="numeric" pattern="[0-9]{6}" minlength="6" maxlength="6" autocomplete="off" required></label><button class="xBtn" type="submit">Connect XCOM</button></form>
      <div id="panelsNotice" class="panelsNotice" role="status" aria-live="polite"></div>
      <div class="panelsColumns"><section class="panelsCard"><h3>Connect a display</h3><p>Connect your Cheap Yellow Display to this computer by USB, choose its board and Wi-Fi, then install. The display remembers the accepted connection.</p>
        <form id="panelsSetup"><label>USB display<select name="port" id="panelsUsb" required><option value="">Finding USB devices…</option></select></label><label>Board<select name="board" id="panelsBoard" required><option value="">Finding bundled board firmware…</option></select></label><label>Wi-Fi network<input name="ssid" maxlength="32" autocomplete="off" required></label><label>Wi-Fi password<input name="password" type="password" maxlength="63" autocomplete="new-password"></label><label>Display name<input name="name" maxlength="60" value="Desk panel" required></label><label>Start with<select name="profile">${this.profileOptions('radio')}</select></label><p class="panelsHint">Install and connect writes the selected panel firmware and saves this Wi-Fi connection on the display.</p><button class="xBtn" id="panelsInstall" type="submit">Install and connect panel</button></form><p id="panelsSetupState" role="status"></p><progress id="panelsSetupProgress" max="100" value="0" hidden></progress>
        <details id="panelsPairFallback" class="panelsPair"><summary>Pair with a physical code (optional)</summary><form id="panelsPair"><h4>Physical code</h4><label>Display<select name="panelId" id="panelsPairDevice" required><option value="">Choose the display</option></select></label><label>Code shown on display<input name="code" inputmode="numeric" pattern="[0-9]{6}" minlength="6" maxlength="6" autocomplete="off" required></label><label>Role<select name="profile">${this.profileOptions('radio')}</select></label><button class="xBtn" type="submit">Pair display</button></form></details>
      </section><section class="panelsCard"><h3>What your panels show</h3><form id="panelsSelection"><label>Person<select name="unitId" id="panelsPerson"></select></label><label>Radio connection<select name="transport" id="panelsTransport"><option value="auto">Use connected radio automatically</option><option value="meshtastic">Meshtastic</option><option value="meshcore">MeshCore</option><option value="halow">MANET</option><option value="reticulum">Reticulum</option></select></label><label>Mesh channel<select name="channel" id="panelsChannel"><option value="">Use the radio's selected channel</option>${Array.from({length:8}, (_,i) => `<option value="${i}">Channel ${i}</option>`).join('')}</select></label><button class="xBtn xBtnSecondary" type="submit">Save panel choices</button></form><p class="panelsHint">Radio buttons use the selected person's normal XCOM message packets. Check in uses the saved My location shown on the panel. Assured Delivery keeps the actual send result.</p><label class="panelsPreviewChoice">Preview role<select id="panelsPreviewProfile">${this.profileOptions('radio')}</select></label><div class="panelsScreen" id="panelsPreview" aria-label="Live panel preview"></div></section></div>
      <section class="panelsCard"><h3>Your displays</h3><div id="panelsDevices"></div></section>`
  }
  profileOptions(profile) { return [['radio','Radio console'],['team','Team status'],['alerts','Alert station']].map(([key,label]) => `<option value="${key}"${profile===key?' selected':''}>${label}</option>`).join('') }
  bind() {
    this.get('panelsRefresh').onclick = () => void this.refresh()
    this.get('panelsPreviewProfile').onchange = () => this.preview(this.client.state)
    this.get('panelsSelection').onsubmit = event => {
      event.preventDefault()
      try { const data = new FormData(event.currentTarget); this.client.setConfig({ unitId: Number(data.get('unitId')), transport: data.get('transport'), channel: data.get('channel') === '' ? null : Number(data.get('channel')) }); this.notice('Panel choices saved. Your displays will refresh automatically.') } catch(error) { this.notice(error.message,true) }
    }
    this.get('panelsHostPair').onsubmit = event => {
      event.preventDefault(); const form = event.currentTarget, code = form.elements.code.value; form.elements.code.value = ''; void this.refresh(code)
    }
    this.get('panelsSetup').onsubmit = event => void this.setup(event)
    this.get('panelsPair').onsubmit = event => void this.pair(event)
    this.get('panelsDevices').onsubmit = event => void this.configure(event)
    this.get('panelsDevices').onclick = event => {
      const button = event.target.closest('[data-unpair]'); if (!button) return
      void this.action(button, () => this.client.manage('remove', { panelId: button.dataset.unpair }), 'Display unpaired. Connect it by USB to pair again.')
    }
  }
  async refresh(code) { try { await this.client.refresh(code); this.notice('Displays and USB connections refreshed.') } catch(error) { this.notice(error.message,true) } }
  async action(button, run, message) {
    button.disabled = true
    try { await run(); this.notice(message) } catch(error) { this.notice(error.message,true) } finally { button.disabled = false; if (button.id === 'panelsInstall') this.update(this.client.state) }
  }
  async setup(event) {
    event.preventDefault(); const form = event.currentTarget, data = new FormData(form), button = this.get('panelsInstall')
    const body = { port: data.get('port'), board: data.get('board'), ssid: data.get('ssid'), password: data.get('password'), name: data.get('name'), profile: data.get('profile') }
    const attempt = { password: body.password, previousJobId: this.client.state.setupJob?.id || '', jobId: '' }
    this.credentialSubmission = attempt
    this.get('panelsPair').elements.profile.value = body.profile
    await this.action(button, async () => {
      const result = await this.client.manage('setup', body, accepted => {
        if (this.credentialSubmission === attempt && accepted.job?.id) attempt.jobId = accepted.job.id
        this.lastSetup = accepted
      })
      this.lastSetup = result; this.update(this.client.state)
    }, 'Panel setup started. Its status below confirms when the saved connection is ready.')
    body.password = ''
  }
  async pair(event) {
    event.preventDefault(); const form = event.currentTarget, data = new FormData(form), button = form.querySelector('button')
    form.elements.code.value = ''
    await this.action(button, () => this.client.manage('pair', { panelId: data.get('panelId'), code: data.get('code'), profile: data.get('profile'), name: this.get('panelsSetup').elements.name.value || 'XCOM panel' }), 'Pairing accepted. Waiting for the display to verify its saved connection.')
  }
  async configure(event) {
    event.preventDefault(); const form = event.target.closest('[data-panel]'); if (!form) return
    const data = new FormData(form)
    await this.action(form.querySelector('[type=submit]'), () => this.client.manage('config', { panelId: form.dataset.panel, name: data.get('name'), profile: data.get('profile'), permissions: { view: true, control: data.get('control') === 'on' } }), 'Display changes saved.')
  }
  options(select, rows, fallback) {
    const old = select.value, signature = JSON.stringify(rows)
    if (select.dataset.rows === signature) return
    select.dataset.rows = signature; select.innerHTML = `<option value="">${this.esc(fallback)}</option>` + rows.map(row => `<option value="${this.esc(row.value)}">${this.esc(row.label)}</option>`).join('')
    if (rows.some(row => String(row.value) === old)) select.value = old
    else if (rows.length === 1) select.value = rows[0].value
  }
  update(state) {
    this.get('panelsHostState').textContent = state.message
    this.get('panelsHostState').dataset.online = String(state.connected)
    this.get('panelsHostPair').hidden = !state.pairingRequired
    this.options(this.get('panelsUsb'), (state.usbPorts || []).map(row => ({ value: row.port, label: (row.description || 'USB display') + ' · ' + row.port })), 'Connect a USB display, then Find panels')
    this.options(this.get('panelsBoard'), (state.firmware?.boards || []).map(row => ({ value: row.id, label: row.label })), 'Choose your display board')
    const job = state.setupJob || this.lastSetup?.job
    const attempt = this.credentialSubmission
    if (attempt?.jobId && job?.id === attempt.jobId && ['complete','ready'].includes(job.state)) {
      const password = this.get('panelsSetup').elements.password
      // The trusted host has verified saved device settings. An operator may
      // already be typing another setup, so clear only this job's original value.
      if (password.value === attempt.password) password.value = ''
      attempt.password = ''; this.credentialSubmission = null
    }
    this.get('panelsSetupState').textContent = state.error || job?.message || (state.firmware?.available ? 'Bundled firmware is ready.' : 'The installed panel firmware is unavailable. Repair or update the installed app, then Find panels.')
    this.get('panelsSetupProgress').hidden = !job || ['idle','complete','failed','pairing'].includes(job.state)
    this.get('panelsSetupProgress').value = Number(job?.progress || 0)
    this.get('panelsInstall').disabled = !state.connected || !state.firmware?.available || !!state.error || !!(job && !['idle','complete','failed'].includes(job.state))
    const panels = Array.isArray(state.panels) ? state.panels : []
    const unpaired = panels.filter(row => !row.paired).map(row => ({ value: row.id, label: row.name || row.id }))
    const panelId = job?.panelId || this.lastSetup?.panelId
    if (panelId && !unpaired.some(row => row.value === panelId) && !panels.some(row => row.id === panelId && row.paired)) unpaired.push({ value: panelId, label: 'New USB panel' })
    this.options(this.get('panelsPairDevice'), unpaired, 'Choose the display')
    const cfg = this.client.getConfig()
    this.options(this.get('panelsPerson'), (globalThis.xcomListRosterMembers?.() || []).map(row => ({ value: String(row.unitId), label: row.label + ' · U' + row.unitId })), 'Choose a roster person')
    if (!this.get('panelsSelection').contains(document.activeElement)) { this.get('panelsPerson').value = String(cfg.unitId || ''); this.get('panelsTransport').value = cfg.transport; this.get('panelsChannel').value = cfg.channel ?? '' }
    const devices = this.get('panelsDevices')
    if (!devices.contains(document.activeElement)) devices.innerHTML = panels.length ? panels.map(row => {
      const own = row.ownerApp === 'xcom' && row.clientId === cfg.clientId
      return `<form class="panelsDevice" data-panel="${this.esc(row.id)}"><div><strong>${this.esc(row.name || row.id)}</strong><span class="panelsPill">${row.online ? 'Online' : 'Reconnecting'}${row.paired ? '' : ' · Awaiting pairing'}</span><small>${row.lastSeen ? 'Last seen ' + this.esc(new Date(row.lastSeen).toLocaleString()) : 'Waiting for first connection'}</small></div>${own && row.paired ? `<label>Name<input name="name" value="${this.esc(row.name)}" maxlength="60" required></label><label>Role<select name="profile">${this.profileOptions(row.profile)}</select></label><label class="panelsCheckbox"><input name="control" type="checkbox"${row.permissions?.control !== false ? ' checked' : ''}>Touch control</label><div><button class="xBtn xBtnSecondary" type="submit">Save display</button><button class="xBtn xBtnSecondary" type="button" data-unpair="${this.esc(row.id)}">Unpair</button></div>` : `<p>${row.paired ? this.esc(row.ownerApp?.toUpperCase() || 'Another app') + ' manages this display.' : 'The app is confirming the USB display. Optional code pairing is available above.'}</p>`}</form>`
    }).join('') : '<p>Connected panels will appear here. Start with the USB setup above.</p>'
    this.preview(state)
  }
  preview(state) {
    const role = this.get('panelsPreviewProfile').value, frame = state.frames?.[role]
    this.get('panelsPreview').innerHTML = frame ? `<strong>${this.esc(frame.title)}</strong>${frame.lines.map(row => `<div class="panelsScreenRow" data-tone="${this.esc(row.tone || '')}"><span>${this.esc(row.label)}</span><b>${this.esc(row.value)}</b></div>`).join('')}<div class="panelsScreenButtons">${frame.buttons.map(button => `<span>${this.esc(button.label)}</span>`).join('')}</div>` : '<strong>Panel preview</strong><p>Connecting to the panel host…</p>'
  }
}
globalThis.PanelsModule = PanelsModule
