/** Paired X Suite LAN panels. The installed MANET helper owns device connections. */
(() => {
  if (globalThis.xcomPanels) return
  const CONFIG = 'xcom.panels.config.v1', CREDENTIAL = 'xcom.panels.credential.v1', LEASE = 'xcom.panels.leader.v1'
  const id = () => {
    if (globalThis.crypto.randomUUID) return globalThis.crypto.randomUUID()
    const bytes = new Uint8Array(16)
    globalThis.crypto.getRandomValues(bytes)
    return Array.from(bytes, n => n.toString(16).padStart(2, '0')).join('')
  }
  const read = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key) || 'null') || fallback } catch (_) { return fallback } }
  const write = (key, value) => localStorage.setItem(key, JSON.stringify(value))
  const hash = text => { let n = 2166136261; for (const c of String(text)) n = Math.imul(n ^ c.charCodeAt(0), 16777619); return (n >>> 0).toString(16) }
  const short = (text, max = 72) => String(text ?? '').replace(/[\r\n\t]+/g, ' ').slice(0, max)
  const members = () => globalThis.xcomListRosterMembers?.() || []
  const frame = (title, lines, buttons = []) => ({ title, lines: lines.slice(0, 4).map(row => ({ ...row, label: short(row.label, 24), value: short(row.value) })), buttons: buttons.slice(0, 4), updatedAt: Date.now() })

  function config() {
    const saved = read(CONFIG, {}), list = members()
    const next = { clientId: saved.clientId || id(), unitId: Number(saved.unitId) || (list.length === 1 ? list[0].unitId : 0), transport: saved.transport || 'auto', channel: Number.isInteger(saved.channel) ? saved.channel : null, securityMode: ['auto','C','S'].includes(saved.securityMode) ? saved.securityMode : 'auto',replies:{'radio.received':saved.replies?.['radio.received']||'Received','radio.checkpoint':saved.replies?.['radio.checkpoint']||'At checkpoint','radio.supplies':saved.replies?.['radio.supplies']||'Need supplies'} }
    if (!saved.clientId) write(CONFIG, next)
    return next
  }
  function routeFor(cfg) {
    const mesh = globalThis.xcomMesh?.getState?.(), manet = globalThis.xcomHaLow?.getState?.(), reticulum = globalThis.xcomReticulum?.getState?.(), available = []
    if (mesh?.status?.connected) {
      const adapter = mesh.status.driver || mesh.config?.driver || 'meshtastic'
      const bearer = mesh.status.connection === 'ble' ? 'bluetooth' : mesh.status.connection === 'serial' ? 'serial-tnc' : 'tcp-ip'
      const channel = cfg.channel ?? Number(mesh.config?.meshtastic?.channel || 0)
      const destination = mesh.config?.meshtastic?.destination === 'direct' ? String(mesh.config.meshtastic.toNodeId || '') : ''
      available.push({ id: 'panel-' + adapter, tier: 'P', bearer, adapter, label: adapter === 'meshcore' ? 'MeshCore' : 'Meshtastic', enabled: true, ...(adapter === 'meshtastic' ? { channel, ...(destination ? { destination } : {}) } : {}) })
    }
    if (manet?.status?.connected) available.push({ id: 'panel-manet', tier: 'P', bearer: 'tcp-ip', adapter: 'halow', label: 'MANET', enabled: true })
    if (reticulum?.status?.connected) available.push({ id: 'panel-reticulum', tier: 'P', bearer: 'mesh', adapter: 'reticulum', label: 'Reticulum', enabled: true, ...(reticulum.config?.send?.destination === 'direct' && reticulum.config.send.toHash ? { destination: reticulum.config.send.toHash } : {}) })
    return available.find(row => cfg.transport === 'auto' || row.adapter === cfg.transport) || null
  }
  function teamId() {
    if (typeof globalThis.getActiveTeamId === 'function') return String(globalThis.getActiveTeamId() || '')
    try { return String(localStorage.getItem('xcom.xtoc.activeTeamId') || '') } catch (_) { return '' }
  }
  const receivedDisplay=new WeakMap(),receivedObservation=new WeakMap()
  const canonical = value => JSON.stringify(value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key=>[key,JSON.parse(canonical(value[key])||'null')])) : value)
  function keyFor(meta) {
    const active=globalThis.getCommsActiveKey?.(),stored=globalThis.getTeamKey?.(meta.teamId,meta.kid)
    if(meta.teamId&&typeof globalThis.getTeamKey==='function')return stored||null
    if(stored?.keyB64Url)return stored
    return active&&Number(active.kid)===Number(meta.kid)&&String(active.teamId||'')===String(meta.teamId||'')?active:null
  }
  async function keyRevision(key) {
    if(!key?.keyB64Url)throw new Error('Load the selected team key in Comms before sending from a display.')
    const bytes=globalThis.decodeBase64Url?.(key.keyB64Url)
    if(!(bytes instanceof Uint8Array)||bytes.length!==32)throw new Error('The selected team key is invalid. Import the correct key in Comms.')
    if(!globalThis.crypto?.subtle)throw new Error('Open the installed secure XCOM application to use encrypted reports.')
    return [...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(value=>value.toString(16).padStart(2,'0')).join('')
  }
  async function frameSecurity(ctx,role,source,traffic) {
    const active=globalThis.getCommsActiveKey?.(),session=globalThis.xcomSecureSession?.getStatus?.(),cfg=ctx.cfg||config()
    let received=null
    const candidates=[source?.data?.payload,source?.data?.raw,source?.data?.packet,source?.data?.wrapper]
    if(source?.data?.orderKey){const order=(await globalThis.xcomDelivery?.listOrders?.()||[]).find(row=>row.key===source.data.orderKey);candidates.unshift(order?.payload,order?.raw)}
    if(role==='radio'){const last=(traffic||[]).filter(row=>row.dir==='in').at(-1);candidates.unshift(last?.raw,last?.text,last?.payload)}
    for(const candidate of candidates){try{const parsed=typeof candidate==='string'?globalThis.parsePacket?.(candidate):candidate;if(parsed&&['C','S'].includes(parsed.mode)){received=parsed;break}}catch{}}
    const signed=received&&globalThis.xcomSecureSession?.unwrapSecureSessionPacketForDecode?.(received)?.meta
    const mode=received?.mode==='S'?'S':cfg.securityMode==='C'?'C':cfg.securityMode==='S'||active?'S':'C'
    const selectedKid=Number(received?.mode==='S'?received.kid:active?.kid),keyTeam=received?.mode==='S'&&globalThis.getTeamKey?.(ctx.team,selectedKid)?ctx.team:active?active.teamId||'':ctx.team
    const metadata={...(ctx.person?{senderUnitId:ctx.person.unitId}:{}),...(ctx.route?{adapter:ctx.route.adapter,route:structuredClone(ctx.route)}:{}),teamId:String(keyTeam||''),mode,
      ...(mode==='S'&&Number.isInteger(selectedKid)&&selectedKid>=1&&selectedKid<=65535?{kid:selectedKid}:{}),
      signing:session?.status==='linked'||!!signed||(!globalThis.xcomSecureSession?.getStatus&&!!read('xcom.secureSession.active.v1',null)),...(session?.status==='linked'?{sessionId:session.sessionIdHex,opId:session.opId}:{}),replies:{...cfg.replies}}
    let sourceBytes
    if(mode==='S'){try{const key=keyFor(metadata),revision=await keyRevision(key)
      if(received?.mode==='S'){const wrapper=globalThis.xcomSecureSession?.unwrapSecureSessionPacketForDecode?.(received)?.wrapper||received;if(!globalThis.decodeSecurePayload)throw new Error('Secure decoder unavailable');sourceBytes=globalThis.decodeSecurePayload(wrapper.payload,key.keyB64Url,globalThis.makeSecureAad('X1',wrapper.templateId,'S',wrapper.id,wrapper.part,wrapper.total,wrapper.kid))}
      metadata.keyRevision=revision
    }catch{}}
    if(received&&['radio','dispatch'].includes(role)){
      metadata.sourcePacketId=received.id
      try{const wrapper=globalThis.xcomSecureSession?.unwrapSecureSessionPacketForDecode?.(received)?.wrapper||received;if(wrapper.mode==='C')sourceBytes=globalThis.decodeBase64Url(wrapper.payload)
        const payload=sourceBytes&&globalThis.encodeBase64Url(sourceBytes),decoded=payload&&(wrapper.templateId===13?globalThis.decodeMessageClear(payload):wrapper.templateId===3?globalThis.decodeTaskClear(payload):null)
        if(Number.isInteger(decoded?.src)&&decoded.src>0&&decoded.src<=65535)metadata.recipientId=String(decoded.src)
        if(typeof decoded?.text==='string')receivedDisplay.set(metadata,short([decoded.subject,decoded.text].filter(Boolean).join(' · '),100))
        if(Number.isFinite(decoded?.t)&&decoded.t>0&&decoded.t<=Date.now()+5000)receivedObservation.set(metadata,decoded.t)
      }catch{}
    }
    return metadata
  }
  async function validateReceiptContext(command,ctx) {
    if(!Number.isFinite(command?.createdAt)||!Number.isFinite(command?.expiresAt)||command.expiresAt<=Date.now()||command.createdAt>command.expiresAt)throw new Error('This display action expired. Tap the refreshed display again.')
    const meta=command.context
    if(!meta||!['C','S'].includes(meta.mode)||!ctx.person||meta.senderUnitId!==ctx.person.unitId||meta.adapter!==ctx.route?.adapter||canonical(meta.route)!==canonical(ctx.route))throw new Error('The sending settings changed. Tap the refreshed display again.')
    if(meta.mode==='S'){
      if(!Number.isInteger(meta.kid)||meta.kid<1||meta.kid>65535||!meta.keyRevision)throw new Error('Load the correct secure team key in Comms, then refresh the display.')
      if(await keyRevision(keyFor(meta))!==meta.keyRevision)throw new Error('The team key changed. Review Comms keys and tap the refreshed display.')
    }
    const status=globalThis.xcomSecureSession?.getStatus?.()
    if(meta.signing){if(status?.status!=='linked'||status.sessionIdHex!==meta.sessionId||status.opId!==meta.opId)throw new Error('Relink the selected Secure Session in Comms before sending this report.')}
    else if(status?.status==='linked')throw new Error('Secure Session changed. Tap the refreshed display again.')
    return true
  }
  async function validateNativeReceipt(command,ctx,line) {
    await validateReceiptContext(command,ctx)
    if(!globalThis.xsuiteAssuredDelivery?.decodeDeliveryReceiptLine?.(line))throw new Error('The normal delivery receipt is unavailable. Open Assured Delivery and retry.')
    const max=ctx.route.adapter==='meshcore'?160:ctx.route.adapter==='meshtastic'?180:800
    if(typeof line!=='string'||line.length>max)throw new Error('This native acknowledgement needs a compatible link. Select MANET or open Assured Delivery on the main app.')
    return true
  }
  async function protectPacket(command,ctx,clearPacket) {
    await validateReceiptContext(command,ctx)
    const meta=command.context
    let packet=globalThis.parsePacket?.(clearPacket)
    if(!packet||packet.mode!=='C')throw new Error('The report could not be composed by the normal packet codec.')
    let payload=clearPacket
    if(meta.mode==='S'){
      if(!Number.isInteger(meta.kid)||meta.kid<1||meta.kid>65535||!meta.keyRevision)throw new Error('Load the correct secure team key in Comms, then refresh the display.')
      const key=keyFor(meta)
      if(await keyRevision(key)!==meta.keyRevision)throw new Error('The team key changed. Review Comms keys and tap the refreshed display.')
      if(!globalThis.encodeSecurePayloadV2Compact||!globalThis.makeSecureAad||!globalThis.wrapSecure)throw new Error('Secure packet support is still loading. Reopen Comms and retry.')
      const bytes=globalThis.decodeBase64Url(packet.payload),aad=globalThis.makeSecureAad('X1',packet.templateId,'S',packet.id,1,1,meta.kid)
      payload=globalThis.wrapSecure(packet.templateId,packet.id,1,1,meta.kid,globalThis.encodeSecurePayloadV2Compact(bytes,key.keyB64Url,aad))
    }
    const ss=globalThis.xcomSecureSession,status=ss?.getStatus?.()
    if(meta.signing){
      if(status?.status!=='linked'||status.sessionIdHex!==meta.sessionId||status.opId!==meta.opId||!ss.maybeSignPacketText||!ss.unwrapSecureSessionPacketForDecode)throw new Error('Relink the selected Secure Session in Comms before sending this report.')
      payload=await ss.maybeSignPacketText(payload)
      const signed=ss.unwrapSecureSessionPacketForDecode(globalThis.parsePacket(payload))?.meta
      if(!signed||signed.sessionIdHex!==meta.sessionId||signed.opId!==meta.opId)throw new Error('Secure Session signing failed. The report was not queued.')
    }else if(status?.status==='linked')throw new Error('Secure Session changed. Tap the refreshed display again.')
    packet=globalThis.parsePacket(payload)
    const max=ctx.route.adapter==='meshcore'?160:ctx.route.adapter==='meshtastic'?180:800
    const parts=globalThis.chunkPacketByMaxChars?globalThis.chunkPacketByMaxChars(packet,max):[payload]
    if(!Array.isArray(parts)||!parts.length||parts.some(part=>typeof part!=='string'||part.length>max))throw new Error('The composed report cannot fit the selected radio. Review Comms and retry.')
    return parts
  }
  function publicationBatches(app,clientId,frames,panelFrames,limit=60*1024){
    if(Object.keys(panelFrames).length>32)throw new Error('A panel host supports up to 32 displays.')
    const bytes=value=>new TextEncoder().encode(JSON.stringify(value)).length,empty=()=>({app,clientId,merge:true}),packets=[]
    let packet=empty(),count=0
    const add=(role,frame,panelId)=>{const put=value=>{if(panelId===undefined)(value.frames||={})[role]=frame;else ((value.panelFrames||={})[panelId]||={frames:{}}).frames[role]=frame};const next=JSON.parse(JSON.stringify(packet));put(next)
      if(bytes(next)>limit){if(count)packets.push(packet);packet=empty();put(packet);count=1;if(bytes(packet)>limit)throw new Error('The '+role+' page'+(panelId?' on '+panelId:'')+' exceeds the panel host limit. Shorten its custom text or context.')}else{packet=next;count++}}
    for(const [role,frame]of Object.entries(frames))add(role,frame)
    for(const [id,value]of Object.entries(panelFrames))for(const [role,frame]of Object.entries(value.frames))add(role,frame,id)
    if(count)packets.push(packet);return packets
  }
  function context() {
    const cfg = config(), route = routeFor(cfg), person = members().find(row => row.unitId === cfg.unitId), team = teamId()
    return { cfg, route, person, team, key: hash(JSON.stringify({ route, unitId: person?.unitId, team })) }
  }
  async function currentAlert() {
    const ray = globalThis.xcomRayhunterAlerts?.getActive?.()
    if (ray) return { key: 'ray:' + ray.correlationId, title: ray.test ? 'Rayhunter test' : 'Security alert', label: ray.severity, message: ray.message || ray.heuristic, at: ray.occurredAt, acknowledge: () => globalThis.xcomRayhunterAlerts.acknowledge() }
    const sos = members().find(row => row.radioSosActive)
    if (sos) return { key: 'sos:' + sos.unitId + ':' + sos.radioSosAt, title: 'Team SOS', label: sos.label, message: sos.radioSosSummary || 'SOS active', at: sos.radioSosAt }
    const orders = await globalThis.xcomDelivery?.listOrders?.() || []
    const pending = orders.find(row => !['operator-acknowledged', 'operator-rejected', 'expired', 'failed'].includes(row.state))
    if (pending) return { key: 'order:' + pending.key, title: 'Delivery inbox', label: pending.orderNumber, message: pending.title, at: pending.receivedAt }
    return null
  }
  async function buildFrames(panel) {
    if(globalThis.xcomPanelSources) return await globalThis.xcomPanelSources.build(context(),panel)
    const ctx = context(), { route, person } = ctx
    const traffic = route?.adapter === 'halow' ? globalThis.xcomHaLow?.getTrafficLog?.() : route?.adapter === 'reticulum' ? globalThis.xcomReticulum?.getTrafficLog?.() : globalThis.xcomMesh?.getTrafficLog?.()
    const last = (traffic || []).filter(row => row.dir === 'in').at(-1)
    let lastText = last?.text || 'Waiting for traffic'
    try { const packet = globalThis.parsePacket?.(lastText); if (packet?.templateId === 13 && packet.mode === 'C') lastText = globalThis.decodeMessageClear(packet.payload).text || lastText } catch (_) { /* Keep the received text if decoding is unavailable. */ }
    const sendContext=await frameSecurity(ctx,'radio',null,traffic);if(receivedDisplay.has(sendContext))lastText=receivedDisplay.get(sendContext);else if(sendContext.sourcePacketId&&sendContext.mode==='S'&&!sendContext.keyRevision)lastText='Secure message · load key in Comms';ctx.key=hash(canonical([ctx.key,sendContext]))
    const radioButtons = route && person ? [{ id: 'radio:received:' + ctx.key, label: 'RECEIVED' }, { id: 'radio:enroute:' + ctx.key, label: 'EN ROUTE' }] : []
    const roster = members(), alert = await currentAlert(), location = globalThis.getDefaultUserLocation?.()
    const hasLocation = location && Number.isFinite(Number(location.lat)) && Number.isFinite(Number(location.lon))
    const buttons = route && person && hasLocation ? [{ id: 'team:checkin:' + ctx.key, label: 'CHECK IN' }] : []
    return {
      radio: { ...frame('XCOM RADIO', [{ label: 'Connection', value: route ? route.label + (route.channel != null ? ' CH ' + route.channel : '') : 'Connect a radio or MANET in XCOM', tone: route ? 'ok' : 'warning' }, { label: 'Team / person', value: [ctx.team, person?.label].filter(Boolean).join(' / ') || 'Choose person in Panels' }, { label: 'Last received', value: lastText }, { label: 'Destination', value: route?.destination || 'Selected channel / group' }], radioButtons),context:sendContext },
      team: { ...frame('XCOM TEAM', [{ label: 'Roster', value: roster.length + ' people' }, { label: 'Selected', value: person?.label || 'Choose person in Panels' }, { label: 'Recent reports', value: roster.filter(row => Date.now() - Number(row.lastSeenAt || row.radioLastReportAt || 0) < 15 * 60000).length + ' within 15 min' }, { label: 'Check-in location', value: hasLocation ? Number(location.lat).toFixed(4) + ', ' + Number(location.lon).toFixed(4) + ' (XCOM saved)' : 'Set My location in XCOM' }], buttons),context:sendContext },
      alerts: frame(alert?.title || 'XCOM ALERTS', alert ? [{ label: alert.label, value: alert.message, tone: 'warning' }, { label: 'Received', value: alert.at ? new Date(alert.at).toLocaleTimeString() : 'Time unavailable' }] : [{ label: 'Status', value: 'No active alerts', tone: 'ok' }], alert?.acknowledge ? [{ id: 'alerts:ack:' + hash(alert.key), label: 'ACKNOWLEDGE' }] : []),
    }
  }
  let dbPromise
  function commandDb() {
    if (!dbPromise) dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open('xcom.panels.commands.v1', 1)
      request.onupgradeneeded = () => request.result.createObjectStore('commands', { keyPath: 'id' })
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => { dbPromise = null; reject(request.error) }
    })
    return dbPromise
  }
  async function claimCommand(command) {
    const db = await commandDb()
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('commands', 'readwrite'), store = tx.objectStore('commands')
      let claimed = true
      const request = store.add({ id: command.id, at: Date.now(), action: command.action })
      request.onerror = event => { if (request.error?.name !== 'ConstraintError') return; event.preventDefault(); event.stopPropagation(); claimed = false }
      tx.oncomplete = () => resolve(claimed)
      tx.onabort = () => reject(tx.error || new Error('Command history could not be saved.'))
    })
  }
  async function perform(command) {
    if(globalThis.xcomPanelSources) return await globalThis.xcomPanelSources.perform(command,context(),globalThis.xcomPanels.state.panels.find(p=>p.id===command.panelId),claimCommand)
    const now = Date.now()
    if (!command?.id || !Number.isFinite(command.expiresAt) || !Number.isFinite(command.createdAt) || command.createdAt > command.expiresAt || command.expiresAt <= now || command.createdAt > now + 5000) throw new Error('This panel action expired. Tap the current button again.')
    const frames = await buildFrames()
    if (!frames[command.profile]?.buttons.some(button => button.id === command.action)) throw new Error('The displayed action changed. Wait for the panel to refresh.')
    if (!await claimCommand(command)) return { ok: false, message: 'This action was already handled; check its original result.' }
    if (command.action.startsWith('alerts:ack:')) {
      const alert = await currentAlert()
      if (!alert?.acknowledge || command.action !== 'alerts:ack:' + hash(alert.key)) throw new Error('That alert is no longer active.')
      alert.acknowledge(); return { ok: true, message: 'Alert acknowledged in XCOM.' }
    }
    const ctx = context()
    if (!ctx.route || !ctx.person) throw new Error('The selected connection or person changed.')
    let payload, title
    if (command.action.startsWith('team:checkin:')) {
      const location = globalThis.getDefaultUserLocation?.()
      if (!location || !Number.isFinite(Number(location.lat)) || !Number.isFinite(Number(location.lon))) throw new Error('Set My location in XCOM before checking in.')
      payload = globalThis.makeCheckinLocClearPacket({ unitId: ctx.person.unitId, lat: Number(location.lat), lon: Number(location.lon), t: now, status: 0 }); title = ctx.person.label + ' check-in'
    } else {
      const text = command.action.startsWith('radio:received:') ? command.context?.replies?.['radio.received']||'Received' : 'En route'
      payload = globalThis.makeMessageClearPacket({ src: ctx.person.unitId, dst: Number(command.context?.recipientId)||0, prec: 'R', msgType: 0, text, t: now }); title = ctx.person.label + ': ' + text
    }
    const parts=await protectPacket(command,ctx,payload),outbox=globalThis.xcomDelivery?.outbox?.(),engine=globalThis.xsuiteAssuredDelivery
    if(!outbox||!engine?.nativeDeliveryOrder)throw new Error('Assured Delivery is still starting. Retry after XCOM reconnects.')
    const rows=[]
    for(let index=0;index<parts.length;index++)rows.push({...engine.nativeDeliveryOrder(parts[index],{...ctx.route},await outbox.storage.number(),now),id:'panel:'+command.id+(parts.length>1?':'+(index+1):''),title,source:{module:'panels',routeKey:ctx.key,record:command.id},expiresAt:command.expiresAt})
    await outbox.storage.add(rows);await outbox.tick()
    return { ok: true, message: 'Saved in Assured Delivery; check the radio send status in XCOM.' }
  }
  class PanelsClient {
    constructor() { this.tabId = id(); this.state = { connected: false, message: 'Finding panel host…', panels: [], usbPorts: [], pairingRequired: false }; this.listeners = new Set(); this.running = false; this.timer = null; this.token = ''; this.hostId = ''; this.busy = false }
    baseUrl() { const raw = globalThis.xcomHelperBaseUrl?.(8095) || 'http://127.0.0.1:8095'; return String(raw).replace(/\/$/, '') }
    getConfig() { return config() }
    setConfig(partial) {
      const old = config(), next = { ...old, ...partial, clientId: old.clientId }
      if(!next.replies||Object.values(next.replies).some(text=>typeof text!=='string'||!text.trim()||text.length>240))throw new Error('Enter each quick reply using 1 to 240 characters.')
      if(!['auto','C','S'].includes(next.securityMode))throw new Error('Choose Automatic, Clear or Secure for display reports.')
      if (!['auto', 'meshtastic', 'meshcore', 'halow', 'reticulum'].includes(next.transport)) throw new Error('Choose a supported connection.')
      if (!Number.isInteger(Number(next.unitId)) || Number(next.unitId) < 0 || Number(next.unitId) > 65535) throw new Error('Choose a roster person.')
      if (next.channel != null && (!Number.isInteger(Number(next.channel)) || Number(next.channel) < 0 || Number(next.channel) > 7)) throw new Error('Choose a mesh channel from 0 to 7.')
      next.unitId = Number(next.unitId); next.channel = next.channel == null ? null : Number(next.channel)
      write(CONFIG, next); this.notify(); return next
    }
    subscribe(listener) { this.listeners.add(listener); listener(this.state); return () => this.listeners.delete(listener) }
    notify() { for (const listener of this.listeners) { try { listener({ ...this.state }) } catch (_) {} } }
    async request(path, body, session = false) {
      const controller = new AbortController(), timer = setTimeout(() => controller.abort(), path === '/panels/setup' ? 15000 : 6000)
      try {
        const url = this.baseUrl() + path
        const endpoint = new URL(url)
        if (endpoint.protocol === 'http:' && !['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname)) {
          throw new Error('Open Panels in the installed XTOC or XCOM application on the USB-connected computer.')
        }
        const init = { method: body === undefined ? 'GET' : 'POST', cache: 'no-store', headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(!session && this.token ? { Authorization: 'Bearer ' + this.token } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: controller.signal }
        const response = globalThis.xcomFetchHelperResponse ? await globalThis.xcomFetchHelperResponse({ serviceLabel: 'LAN panels', baseUrl: this.baseUrl(), requestUrl: url, init }) : await fetch(url, init)
        let data
        try { data = await response.json() } catch (_) { throw new Error('The installed panel host returned an unreadable response. Repair or update the installed app.') }
        if (!response.ok || data.ok !== true) {
          if (data.code === 'pairing_required') this.state.pairingRequired = true
          if (response.status === 401) { this.token = ''; localStorage.removeItem(CREDENTIAL) }
          throw new Error(data.error || data.message || (data.code === 'pairing_required' ? 'Enter the code shown on the display to connect this XCOM.' : 'Panel host request failed (' + response.status + ').'))
        }
        return data
      } finally { clearTimeout(timer) }
    }
    async session(pairCode) {
      if (this.sessionPromise) return await this.sessionPromise
      this.sessionPromise = this.openSession(pairCode)
      try { return await this.sessionPromise } finally { this.sessionPromise = null }
    }
    async openSession(pairCode) {
      const cfg = config(), baseUrl = this.baseUrl(), saved = read(CREDENTIAL, {})
      if (!pairCode && saved.baseUrl === baseUrl && saved.token && saved.clientId === cfg.clientId) {
        this.token = saved.token
        try { const status = await this.request('/panels/status'); if (status.hostId !== saved.hostId) throw new Error('Panel host identity changed.'); this.hostId = saved.hostId; this.state.pairingRequired = false; return }
        catch (_) { this.token = ''; localStorage.removeItem(CREDENTIAL) }
      }
      const result = await this.request('/panels/session', { app: 'xcom', clientId: cfg.clientId, name: 'XCOM', ...(pairCode ? { pairCode } : {}) }, true)
      if (typeof result.token !== 'string' || result.token.length < 16 || !result.hostId) throw new Error('The panel host did not return valid pairing credentials.')
      this.token = result.token
      const status = await this.request('/panels/status')
      if (status.hostId !== result.hostId) { this.token = ''; throw new Error('Panel host identity could not be verified.') }
      this.hostId = result.hostId; write(CREDENTIAL, { baseUrl, token: this.token, hostId: this.hostId, clientId: cfg.clientId }); this.state.pairingRequired = false
    }
    async refresh(pairCode) {
      try {
        if (!this.token || pairCode) await this.session(pairCode)
        const status = await this.request('/panels/status')
        if (status.hostId !== this.hostId) { this.token = ''; localStorage.removeItem(CREDENTIAL); throw new Error('The panel host changed. Reconnect this XCOM.') }
        this.state = { ...this.state, ...status, connected: true, pairingRequired: false, message: 'Panel host connected.' }; this.notify(); return this.state
      } catch (error) { this.state.connected = false; this.state.message = error.name === 'AbortError' ? 'Panel host is starting. Retry in a moment.' : error.message; this.notify(); throw error }
    }
    async setup(options, accepted) {
      // Updating an owned USB display reuses its verified device settings.
      // Keep new-device Wi-Fi drafts out of the update request entirely.
      const body = options?.reuseSettings === true ? { port: options.port, board: options.board || 'auto', reuseSettings: true } : options
      return await this.manage('setup', body, accepted)
    }
    async confirmDisplay(payload) { const result=await this.request('/panels/display-confirm',payload);await this.refresh();return result }
    async manage(path, body, accepted) { if (!this.token) await this.session(); const result = await this.request('/panels/' + path, { ...body, app: 'xcom', clientId: config().clientId }); accepted?.(result); await this.refresh(); return result }
    leader() {
      const now = Date.now(), lease = read(LEASE, {}), priority = context().route ? 1 : 0
      if (lease.id && lease.id !== this.tabId && lease.until > now && (lease.priority || 0) >= priority) return false
      write(LEASE, { id: this.tabId, until: now + 12000, priority }); return read(LEASE, {}).id === this.tabId
    }
    async cycle() {
      if (this.busy || !this.running) return
      this.busy = true
      try {
        if (!this.leader()) return
        await this.refresh()
        const sources = globalThis.xcomPanelSources
        if(sources) { void sources.refreshPower(); await sources.updateResults(); this.state.catalog = await sources.catalog(context()) }
        const frames = sources ? await sources.build(context(),null,this.state.catalog) : await buildFrames(); this.state.frames = frames
        const panelFrames = {}
        for(const panel of this.state.panels.filter(p=>p.ownerApp==='xcom'&&p.clientId===config().clientId&&p.paired)) panelFrames[panel.id]={frames:sources?await sources.build(context(),panel,this.state.catalog):frames}
        this.state.panelFrames=panelFrames; this.notify()
        for(const packet of publicationBatches('xcom',config().clientId,frames,panelFrames))await this.request('/panels/publish',packet)
        const response = await this.request('/panels/commands?clientId=' + encodeURIComponent(config().clientId))
        for (const command of response.commands || []) {
          let result
          try { result = await perform(command) } catch (error) { result = { ok: false, message: error.message }; globalThis.xcomPanelSources?.recordFailure(command,error.message) }
          await this.request('/panels/result', { id: command.id, clientId: config().clientId, ...result })
        }
      } catch (error) { this.state.connected = false; this.state.message = error.name === 'AbortError' ? 'Panel host is starting. Retrying automatically…' : error.message; this.notify() }
      finally { this.busy = false; if (this.running) this.timer = setTimeout(() => void this.cycle(), this.state.connected ? 1800 : 10000) }
    }
    start() { if (this.running) return; this.running = true; if(globalThis.xcomPanelSources?.readSettings().gpsEnabled)globalThis.xcomPanelSources.gps(true); globalThis.addEventListener?.('pagehide', () => this.stop(), { once: true }); void this.cycle() }
    stop() { this.running = false; clearTimeout(this.timer); if (read(LEASE, {}).id === this.tabId) localStorage.removeItem(LEASE) }
  }
  globalThis.xcomPanels = new PanelsClient()
  globalThis.addEventListener?.('pageshow', event => { if (event.persisted) globalThis.xcomPanels.start() })
  globalThis.xcomPanelsContract = { buildFrames, perform, context, routeFor, claimCommand, frameSecurity, receivedDisplayText:context=>receivedDisplay.get(context), receivedObservationTime:context=>receivedObservation.get(context)||0, protectPacket, validateReceiptContext, validateNativeReceipt, publicationBatches }
})()
