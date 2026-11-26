/** Operational XPanel sources. All mutations go through XCOM's existing stores/outbox. */
(() => {
  if (globalThis.xcomPanelSources) return
  const roles = ['radio','team','dispatch','alerts','power','navigation','supply']
  const titles = {radio:'Radio console',team:'Team status',dispatch:'Dispatch',alerts:'Alert station',power:'Power desk',navigation:'Navigation',supply:'Supply point'}
  // Permission choices are stable across the source's lifecycle. Availability
  // still comes exclusively from build() for the current native record state.
  const roleActions={
    radio:[['radio.received','RECEIVED'],['radio.checkpoint','AT CHECKPOINT'],['radio.supplies','NEED SUPPLIES'],['panel.open','OPEN MESSAGES']],
    team:[['team.next','NEXT PERSON'],['team.request','REQUEST CHECK-IN'],['team.checkin','CHECK IN'],['panel.open','OPEN MAP']],
    dispatch:[['dispatch.ack','ACK TASK'],['dispatch.progress','IN PROGRESS'],['dispatch.complete','COMPLETE',true],['panel.open','OPEN ON MAIN']],
    alerts:[['alerts.ack','ACKNOWLEDGE'],['alerts.localAck','ACK LOCALLY'],['panel.open','OPEN ON MAIN']],
    power:[['power.next','SWITCH EQUIPMENT'],['power.ack','ACK LOCALLY'],['panel.open','VIEW TRENDS']],
    navigation:[['navigation.start','START'],['navigation.arrive','ARRIVED',true],['navigation.next','NEXT CHECKPOINT'],['panel.open','OPEN MAP']],
    supply:[['supply.issue','ISSUE',true],['supply.receive','RECEIVE',true],['supply.request','REQUEST',true],['panel.open','OPEN ON MAIN']]
  }
  const actionChoices=role=>(roleActions[role]||[]).map(([baseId,label,confirm])=>({id:baseId,baseId,label,...(confirm?{confirm:true}:{})}))
  const key = 'xcom.panels.operator.v2'
  const read = () => { try { return JSON.parse(localStorage.getItem(key) || '{}') } catch { return {} } }
  const save = value => localStorage.setItem(key, JSON.stringify(value))
  const stable = v => Array.isArray(v)?v.map(stable):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,stable(v[k])])):v;const hash = value => { let n=2166136261;for(const c of JSON.stringify(stable(value))) n=Math.imul(n^c.charCodeAt(0),16777619);return (n>>>0).toString(16) }
  const short = value => String(value ?? '').replace(/[\r\n\t]+/g,' ').slice(0,72)
  const age = at => !at ? 'time unknown' : Math.max(0,Math.floor((Date.now()-at)/60000))+'m ago'
  const qty = value => (Number(value)/1000).toLocaleString(undefined,{maximumFractionDigits:3})
  const list = value => Array.isArray(value) ? value : []
  const row = (label,value,tone) => ({label:short(label),value:short(value),...(tone?{tone}:{})})
  const metricLabels={batteryPct:'Battery charge',inputW:'Solar / input',outputW:'Load / output',activeW:'Active power',voltageV:'Voltage',currentA:'Current',energyWh:'Remaining energy',temperatureC:'Battery temperature',apparentVA:'Apparent power',powerFactor:'Power factor'};const metricUnits = {batteryPct:'%',inputW:'W',outputW:'W',activeW:'W',voltageV:'V',currentA:'A',energyWh:'Wh',temperatureC:'°C',apparentVA:'VA',powerFactor:''}
  let gpsWatch = null, gpsFix = null, gpsMessage = 'Enable GPS for navigation', helper = null, helperAt = 0, helperPromise = null
  const histories = new Map(), results = new Map(Object.entries(read().results||{}))
  function gps(enabled) {
    const state=read();state.gpsEnabled=!!enabled;save(state)
    if(!enabled){if(gpsWatch!==null)navigator.geolocation?.clearWatch(gpsWatch);gpsWatch=null;gpsFix=null;gpsMessage='Enable GPS for navigation';return}
    if(gpsWatch!==null)return
    if(!globalThis.navigator?.geolocation){gpsMessage='GPS is unavailable on this device';return}
    gpsMessage='Waiting for a GPS fix'
    gpsWatch=navigator.geolocation.watchPosition(position=>{gpsFix={lat:position.coords.latitude,lon:position.coords.longitude,accuracy:position.coords.accuracy,at:position.timestamp};gpsMessage='GPS active'},error=>{gpsMessage=error.message||'Allow location access, then retry GPS';gpsWatch=null},{enableHighAccuracy:true,maximumAge:5000,timeout:20000})
  }
  function fix() {const position=lastFix();return position&&Date.now()>=position.at&&Date.now()-position.at<=60000?position:null}
  function lastFix() {
    const current=globalThis.mapModule?._gpsFix
    const mapFix=current?{lat:current.lat,lon:current.lon,at:Number(current.ts),accuracy:current.accuracyM}:null
    return [mapFix,gpsFix].filter(p=>p&&Number.isFinite(p.lat)&&Math.abs(p.lat)<=90&&Number.isFinite(p.lon)&&Math.abs(p.lon)<=180&&Number.isFinite(p.at)&&p.at>0&&p.at<=Date.now()+5000).sort((a,b)=>b.at-a.at)[0]||null
  }
  function navigation(from,to) {
    const rad=n=>n*Math.PI/180, dlat=rad(to.lat-from.lat),dlon=rad(to.lon-from.lon),a=Math.sin(dlat/2)**2+Math.cos(rad(from.lat))*Math.cos(rad(to.lat))*Math.sin(dlon/2)**2
    return {distance:6371000*2*Math.atan2(Math.sqrt(a),Math.sqrt(1-a)),degrees:(Math.atan2(Math.sin(dlon)*Math.cos(rad(to.lat)),Math.cos(rad(from.lat))*Math.sin(rad(to.lat))-Math.sin(rad(from.lat))*Math.cos(rad(to.lat))*Math.cos(dlon))*180/Math.PI+360)%360}
  }
  async function powerRequest(path,body) {
    const base=globalThis.xcomHelperBaseUrl?.(8113)||'http://127.0.0.1:8113'
    const init={method:body===undefined?'GET':'POST',headers:{'X-XTOC-Power':'1',...(body===undefined?{}:{'Content-Type':'application/json'})},cache:'no-store',credentials:'omit',redirect:'error',signal:AbortSignal.timeout(path==='/api/connect'?50000:path==='/api/discover'?20000:8000),...(body===undefined?{}:{body:JSON.stringify(body)})}
    const response=globalThis.xcomFetchHelperResponse?await xcomFetchHelperResponse({serviceLabel:'Power',baseUrl:base,requestUrl:base+path,timeoutMs:path==='/api/connect'?50000:path==='/api/discover'?20000:8000,init}):await fetch(base+path,init)
    const data=await response.json();if(!response.ok)throw new Error(data.message||data.error||'Power connection needs attention');return data
  }
  let powerStarted=false
  async function startPowerProvider() {
    if(powerStarted)return
    powerStarted=true
    const base=globalThis.xcomHelperBaseUrl?.(8113)||'http://127.0.0.1:8113'
    if(!['127.0.0.1','localhost','[::1]'].includes(new URL(base).hostname))return
    try {
      const response=await fetch('http://127.0.0.1:18786/session',{cache:'no-store',credentials:'omit',redirect:'error',signal:AbortSignal.timeout(1500)})
      const session=await response.json()
      if(!response.ok||session.ports?.['8113']!=='power'||typeof session.token!=='string'||session.token.length<32)return
      await fetch('http://127.0.0.1:18786/start/power',{method:'POST',headers:{'X-XTOC-Session':session.token},cache:'no-store',credentials:'omit',redirect:'error',signal:AbortSignal.timeout(30000)})
    }catch{}
  }
  async function refreshPower(force=false) {
    if(helperPromise)return helperPromise
    if(!force&&Date.now()-helperAt<15000)return helper
    helperAt=Date.now()
    helperPromise=powerRequest('/api/power').catch(async()=>{await startPowerProvider();return await powerRequest('/api/power')}).then(data=>{helper=data;return data}).catch(error=>{helper={sources:[],message:error.message};return helper}).finally(()=>{helperPromise=null})
    return helperPromise
  }
  function sample(id,metric,value,at) {
    if(!Number.isFinite(value)||!at)return
    const k=id+':'+metric, values=histories.get(k)||[]
    if(!values.some(v=>v.at===at)){values.push({value,at});values.sort((a,b)=>a.at-b.at);histories.set(k,values.slice(-24))}
  }
  function source(kind,id,label,role,data,at,revision) { return {kind,id:String(id),label:short(label),role,data,at:Number(at)||0,revision:revision||hash(data)} }
  async function catalog(ctx) {
    const people=list(globalThis.xcomListRosterMembers?.()), squads=list(globalThis.xcomListSquads?.()), all=[]
    all.push(source('radio',ctx.team||'active','Active radio / '+(ctx.team||'team'),'radio',{},0,hash({route:ctx.route,person:ctx.person?.unitId,team:ctx.team})))
    for(const person of people)all.push(source('person',person.unitId,person.label||'U'+person.unitId,'team',person,person.reportedSeenAt||person.lastSeenAt||person.lastCommsAt,hash([person.unitId,person.squadId,person.status,person.reportedSeenAt,person.lastSeenAt,person.radioSosAt])))
    all.push(source('squad','all','Whole team','team',people,Math.max(0,...people.map(p=>Number(p.lastSeenAt)||0)),hash(people.map(p=>[p.unitId,p.lastSeenAt,p.status]))))
    for(const squad of squads) {
      const id=String(squad.id??squad.squadId),rows=people.filter(p=>String(p.squadId)===id)
      all.push(source('squad',id,squad.label||squad.name||id,'team',rows,Math.max(0,...rows.map(p=>Number(p.lastSeenAt)||0)),hash(rows.map(p=>[p.unitId,p.lastSeenAt,p.status]))))
    }
    const [orders,assignments,packetsResult]=await Promise.all([globalThis.xcomDelivery?.listOrders?.()||[],globalThis.xcomSar?.listAssignments?.()||[],globalThis.xcomListXtocPackets?.({limit:1000})||[]])
    for(const order of list(orders))all.push(source('delivery',order.key,order.title||order.orderNumber,'dispatch',order,order.receivedAt||order.createdAt,hash([order.key,order.state,order.expiresAt,order.latestOperatorReceiptId])))
    for(const task of list(assignments))all.push(source('sar',task.key,task.plan?.name||task.key,'dispatch',task,task.updatedAt||task.receivedAt,hash([task.key,task.status,task.updatedAt,task.plan?.revision])))
    const ray=globalThis.xcomRayhunterAlerts?.getActive?.()
    if(ray)all.push(source('rayhunter',ray.correlationId,ray.test?'Rayhunter test':ray.message||ray.heuristic,'alerts',ray,ray.occurredAt,hash(ray)))
    for(const person of people.filter(p=>p.radioSosActive))all.push(source('sos',person.unitId,'SOS · '+person.label,'alerts',person,person.radioSosAt,hash([person.unitId,person.radioSosAt,person.radioSosSummary])))
    const packets=list(packetsResult?.packets||packetsResult)
    const power=new Map()
    for(const packet of packets) {
      let decoded=packet.decoded
      if(!decoded&&Number(packet.templateId)===11)try{const parsed=globalThis.parsePacket?.(packet.raw);if(parsed?.mode==='C')decoded=globalThis.decodeSentinelClear?.(parsed.payload)}catch{}
      if(decoded?.sensors) {
        const reading=globalThis.XtocPowerProtocol?.decodePowerPacket?.(decoded)
        if(reading) {
          const id=String(reading.nodeId)+':'+reading.channel, old=power.get(id)
          const values=Object.fromEntries(Object.keys(metricUnits).filter(k=>Number.isFinite(reading[k])).map(k=>[k,{value:reading[k],at:reading.at}]))
          if(!old||Number(reading.at)>old.at)power.set(id,source('power',id,reading.label+' · CH'+reading.channel,'power',{values,packetKey:packet.key},reading.at,hash([id,reading.at,values])))
          for(const [m,v] of Object.entries(values))sample(id,m,v.value,v.at)
        } else all.push(source('sensor',packet.key,decoded.label||packet.summary||'Sensor report','alerts',{...decoded,packetKey:packet.key},decoded.timeUnknown?0:decoded.t,hash([packet.key,decoded])))
      }
    }
    all.push(...power.values())
    const imported=list(globalThis.getImportedPackets?.()),mapGeometry=[]
    if(globalThis.XcomPanelMap){
      for(const entry of imported)for(const [index,feature]of list(entry.features).entries())mapGeometry.push(...XcomPanelMap.mapFeatures({id:entry.key+':'+index,label:feature.properties?.label||feature.properties?.name||entry.summary,geometry:feature.geometry}))
      for(const assignment of list(assignments))mapGeometry.push(...XcomPanelMap.mapFeatures({id:'sar:'+assignment.key,label:assignment.plan?.name,geometry:{type:'LineString',coordinates:list(assignment.assignment?.plannedPath||assignment.plan?.plannedPath).map(p=>[p.lon,p.lat])}},'route'))
      for(const track of await globalThis.xcomSar?.listTracks?.()||[])mapGeometry.push(...XcomPanelMap.mapFeatures({id:'track:'+track.id,label:track.name||'Recorded SAR track',geometry:{type:'LineString',coordinates:list(track.points).map(p=>[p.lon,p.lat])}},'track'))
    }
    for(const entry of imported)for(const [index,feature] of list(entry.features).entries()) {
      if(feature.geometry?.type!=='Point')continue
      const [lon,lat]=feature.geometry.coordinates||[]
      if(!Number.isFinite(lat)||!Number.isFinite(lon))continue
      all.push(source('waypoint',entry.key+':'+index,feature.properties?.label||feature.properties?.name||entry.summary||'Saved destination','navigation',{lat,lon,packetKey:entry.key,feature,index,mapGeometry},feature.properties?.packetAt||entry.importedAt,hash([entry.key,index,lat,lon])))
    }
    const snapshot=helper
    for(const connection of list(snapshot?.sources))for(const asset of globalThis.XcomPanelPower?.automaticPowerAssets?.(connection)||[]) {
      const values={}
      for(const binding of asset.bindings) {
        const sensor=list(connection.sensors).find(s=>s.entity===binding.entity)
        if(sensor?.value!==null&&Number.isFinite(sensor?.value)) {
          const value=sensor.value*(binding.scale??1),at=Number(sensor.at)||0
          if(binding.metric==='batteryPct'&&(value<0||value>100))continue
          values[binding.metric]={value,at};sample(asset.id,binding.metric,value,at)
        }
      }
      all.push(source('equipment',asset.id,asset.label,'power',{values,connectionId:connection.id},Math.max(0,...Object.values(values).map(v=>v.at)),hash(values)))
    }
    const inventory=globalThis.xcomInventory
    if(inventory?.evidence) {
      const state=await inventory.read(), evidence=await inventory.evidence(), version=hash([state.version,state.events?.map(e=>e.id)])
      for(const stock of list(evidence.stock))all.push(source('stock',JSON.stringify([stock.site,stock.bin,stock.item]),stock.itemName+' · '+(list(evidence.sites).find(s=>s.id===stock.site)?.name||stock.bin),'supply',{stock,evidence,version},stock.updatedAt,hash([version,stock])))
      for(const request of list(evidence.requests).filter(r=>!r.cancelled))all.push(source('supply-request',request.id,'Request · '+(list(evidence.items).find(i=>i.id===request.item)?.name||request.item),'supply',{request,evidence,version},request.createdAt,hash([version,request])))
      for(const transfer of list(evidence.transfers).filter(t=>!t.cancelled&&!t.closed))all.push(source('supply-transfer',transfer.id,'Incoming · '+transfer.id,'supply',{transfer,evidence,version},transfer.updatedAt,hash([version,transfer])))
    }
    return all
  }
  function bindingFor(panel,role) { return panel?.layout?.bindings?.[role] || (panel?.binding?.role===role||panel?.profile===role?panel.binding:null) || null }
  function selected(all,role,binding,ctx) {
    const kind=binding?.sourceType||binding?.kind,id=String(binding?.sourceId??binding?.id??'')
    if(kind&&id)return all.find(s=>s.role===role&&s.kind===kind&&s.id===id)||null
    if(role==='team')return all.find(s=>s.kind==='person'&&s.id===String(ctx.person?.unitId))||all.find(s=>s.kind==='squad')
    return all.find(s=>s.role===role)||null
  }
  function button(baseId,label,record,binding,ctx,extra={}) { return {id:baseId+':'+hash([record,binding,ctx.key,ctx.sendContext]),baseId,label,...extra} }
  function makeFrame(role,selected,lines,buttons=[],extras={}) {
    return {title:titles[role].toUpperCase(),lines:lines.slice(0,4),buttons:buttons.slice(0,4),updatedAt:selected?.at||0,...(selected?{record:{kind:selected.kind,id:selected.id,revision:selected.revision}}:{}),...extras}
  }
  function filteredButtons(frame,panel,role) {
    const configured=panel?.layout?.buttons?.[role]||panel?.buttons||(Array.isArray(panel?.layout?.buttons)?panel.layout.buttons:undefined)
    if(!Array.isArray(configured))return frame.buttons
    return frame.buttons.filter(b=>configured.some(c=>c.id===b.id||c.id===b.baseId)).map(b=>{const custom=configured.find(c=>c.id===b.id||c.id===b.baseId),defaultLabel=actionChoices(role).find(c=>c.baseId===b.baseId)?.label;return{...b,...custom,...(custom.label===defaultLabel?{label:b.label}:{}),id:b.id,baseId:b.baseId}})
  }
  async function build(ctx,panel,all) {
    all ||= await catalog(ctx)
    const frames={}
    for(const role of roles) {
      if(panel?.permissions?.view===false){frames[role]={title:'DISPLAY PAUSED',lines:[row('Viewing','Disabled in the application')],buttons:[],updatedAt:0};continue}
      const binding=bindingFor(panel,role)||{}, s=selected(all,role,binding,ctx), data=s?.data, record=s?{kind:s.kind,id:s.id,revision:s.revision}:null
      const transportForRole=ctx.route?.adapter==='halow'?globalThis.xcomHaLow:ctx.route?.adapter==='reticulum'?globalThis.xcomReticulum:globalThis.xcomMesh
      let sendContext
      if(['radio','team','dispatch','navigation'].includes(role)&&globalThis.xcomPanelsContract?.frameSecurity) {
        sendContext=await xcomPanelsContract.frameSecurity(ctx,role,s,list(transportForRole?.getTrafficLog?.()))
        if(binding.recipientId!==undefined)sendContext.recipientId=binding.recipientId
        sendContext.replies={...sendContext.replies,'radio.received':panel?.layout?.labels?.['radio.reply.received']||sendContext.replies?.['radio.received']||'Received','radio.checkpoint':panel?.layout?.labels?.['radio.reply.checkpoint']||sendContext.replies?.['radio.checkpoint']||'At checkpoint','radio.supplies':panel?.layout?.labels?.['radio.reply.supplies']||sendContext.replies?.['radio.supplies']||'Need supplies'}
      }
      const roleContext={...ctx,sendContext}
      const action=(id,label,extra)=>button(id,label,record,binding,roleContext,extra)
      const open=s?action('panel.open','OPEN ON MAIN') : null
      let lines=[], buttons=[],extra={}
      if(role==='radio') {
        const transport=ctx.route?.adapter==='halow'?globalThis.xcomHaLow:ctx.route?.adapter==='reticulum'?globalThis.xcomReticulum:globalThis.xcomMesh
        const traffic=list(transport?.getTrafficLog?.()),last=traffic.filter(r=>r.dir==='in').at(-1),unread=list(all).filter(s=>s.kind==='delivery'&&!['operator-acknowledged','operator-rejected','expired','failed'].includes(s.data.state)).length
        let latest=last?.text||'Waiting for traffic';try{const packet=globalThis.parsePacket?.(latest);if(packet?.mode==='S')latest=globalThis.xcomPanelsContract?.receivedDisplayText?.(sendContext)||(sendContext?.keyRevision?'Secure message':'Secure message · load key in Comms');else if(packet?.templateId===13&&packet.mode==='C')latest=globalThis.decodeMessageClear(packet.payload).text||latest}catch{}
        extra.updatedAt=globalThis.xcomPanelsContract?.receivedObservationTime?.(sendContext)||0
        lines=[row('Link',ctx.route?ctx.route.label+(ctx.route.channel!=null?' CH '+ctx.route.channel:''):'Connect radio / MANET',ctx.route?'ok':'warning'),row('Recipient',Number(binding.recipientId??sendContext?.recipientId)?'U'+(binding.recipientId??sendContext.recipientId):'Team / channel'),row('Latest',latest),row('Unread / sender',unread+' · '+(ctx.person?.label||'Choose your identity'))]
        if(ctx.route&&ctx.person)buttons=[action('radio.received','RECEIVED'),action('radio.checkpoint','AT CHECKPOINT'),action('radio.supplies','NEED SUPPLIES')]
        if(open)buttons.push(open)
      } else if(role==='team') {
        const people=s?.kind==='person'?[data]:list(data)
        lines=people.slice(0,3).map(p=>row(p.label||'U'+p.unitId,(p.status??'Reported')+' · check-in '+age(p.reportedSeenAt||p.lastCommsAt)+' · pos '+age(p.reportedSeenAt||p.meshSeenAt||p.lastSeenAt),p.radioSosActive?'critical':undefined))
        if(!lines.length)lines=[row('Team','Choose a roster person / squad')]
        lines.push(row('Selected',s?.label||'No roster record'))
        if(all.filter(r=>r.role==='team'&&r.kind==='person').length>1)buttons.push(action('team.next','NEXT PERSON'))
        if(ctx.route&&ctx.person&&people.length)buttons.push(action('team.request','REQUEST CHECK-IN'))
        if(ctx.route&&ctx.person&&globalThis.getDefaultUserLocation?.())buttons.push(action('team.checkin','CHECK IN'))
        if(open)buttons.push({...open,label:'OPEN MAP'})
      } else if(role==='dispatch') {
        const task=s?.kind==='sar', title=task?data.plan?.name:data?.title, status=task?data.status:data?.state
        const target=task?(data.assignment?.label||data.assignment?.task||data.plan?.pattern):data?.payload
        lines=[row('Task',title||'Choose an incoming task'),row('Destination',typeof target==='string'?target:target?.destination||target?.text||'See task in XCOM'),row('State',status||'Waiting'),row('Deadline',(data?.dueAt||data?.plan?.operationalPeriodEndAt)?new Date(data.dueAt||data.plan.operationalPeriodEndAt).toLocaleString():'No deadline')]
        if(s&&(!data.expiresAt||data.expiresAt>Date.now())) {
          if(task&&['assigned','acknowledged','in-progress'].includes(status)) {
            if(status==='assigned'&&(!data.orderKey||ctx.route&&ctx.person))buttons.push(action('dispatch.ack','ACK TASK'))
            if(status==='acknowledged')buttons.push(action('dispatch.progress','IN PROGRESS'))
            if(status==='in-progress')buttons.push(action('dispatch.complete','COMPLETE',{confirm:true}))
          } else if(!task&&!['operator-acknowledged','operator-rejected','expired','failed'].includes(status)&&ctx.route&&ctx.person)buttons.push(action('dispatch.ack','ACK TASK'))
        }
        if(open)buttons.push(open)
        if(task)extra.progress={value:status==='complete'?100:status==='in-progress'?50:status==='acknowledged'?10:0,label:status}
      } else if(role==='alerts') {
        if(!s)lines=[row('Status','No active alerts','ok')]
        else if(s.kind==='rayhunter'){lines=[row(data.severity||'Warning',data.message||data.heuristic,'warning'),row('Observed',age(s.at))];buttons.push(action('alerts.ack','ACKNOWLEDGE'))}
        else if(s.kind==='sos')lines=[row('SOS',data.label,'critical'),row('Report',data.radioSosSummary),row('Observed',age(s.at))]
        else lines=[row('Sensor',s.label),...list(data.sensors).slice(0,2).map(v=>row('Reading '+v.type,v.value)),row('Observed',age(s.at))]
        if(s&&s.kind!=='rayhunter'&&!read().acks?.[s.kind+':'+s.id+':'+s.revision])buttons.push(action('alerts.localAck','ACK LOCALLY'))
        if(open)buttons.push(open)
      } else if(role==='power') {
        const values=data?.values||{},metric=Object.hasOwn(values,binding.metric)?binding.metric:Object.keys(values).find(k=>k==='batteryPct')||Object.keys(values)[0],reading=values[metric],stale=!reading?.at||Date.now()-reading.at>60000
        lines=[row('Equipment',s?.label||'Waiting for power equipment'),row('Readings',Object.entries(values).slice(0,3).map(([k,v])=>metricLabels[k]+': '+Number(v.value.toFixed(2))+metricUnits[k]).join(' · ')||'Standard readings configure automatically'),row('Sample',age(reading?.at),stale?'warning':undefined)]
        const warning=Number.isFinite(values.batteryPct?.value)&&values.batteryPct.value<=20?'Battery at or below 20%':values.temperatureC?.value>=60?'Battery temperature high':null
        const acknowledged=read().acks?.['power:'+s?.id+':'+s?.revision]
        lines.push(row('Warning',warning?(acknowledged?'Locally acknowledged · ':'')+warning:'Normal',warning?'warning':'ok'))
        if(s&&reading){
          const displayReading=(label,k)=>{const value=values[k];return row(label,value?Number(value.value.toFixed(2))+' '+metricUnits[k]:'Not reported',value?.at&&Date.now()-value.at>60000?'warning':undefined)}
          lines=Number.isFinite(values.batteryPct?.value)?[displayReading('Solar / input','inputW'),displayReading('Load / output','outputW'),displayReading('Voltage','voltageV'),displayReading('Temperature','temperatureC')]:Object.keys(values).filter(k=>k!==metric).slice(0,4).map(k=>displayReading(metricLabels[k],k))
          if(warning)lines[3]=row('Warning',(acknowledged?'Locally acknowledged · ':'')+warning,'warning')
          extra.title=short(s.label).toUpperCase()
        }
        if(s&&reading){extra.layout='metric';extra.metric={label:metricLabels[metric]||metric,value:String(Number(reading.value.toFixed(2))),unit:metricUnits[metric]};extra.trend={label:metricLabels[metric]||metric,unit:metricUnits[metric],values:(histories.get(s.id+':'+metric)||[]).map(v=>v.value)};extra.updatedAt=reading.at||0}
        if(all.filter(s=>s.role==='power').length>1)buttons.push(action('power.next','SWITCH EQUIPMENT'))
        if(warning&&!acknowledged)buttons.push(action('power.ack','ACK LOCALLY'))
        if(open)buttons.push({...open,label:'VIEW TRENDS'})
      } else if(role==='navigation') {
        const current=fix(), state=read(), trip=state.trips?.[s?.id],distance=s&&current?navigation(current,data):null
        lines=[row('Destination',s?.label||'Choose a saved waypoint'),row('GPS',current?age(current.at)+' ±'+Math.round(current.accuracy||0)+'m':gpsMessage,current?'ok':'warning'),row('Elapsed',trip?.startedAt?Math.floor((Date.now()-trip.startedAt)/60000)+' min':'Ready to start'),row('Checkpoint',trip?.arrivedAt?'Arrived '+new Date(trip.arrivedAt).toLocaleTimeString():'En route')]
        if(s&&globalThis.XcomPanelMap){extra.layout='navigation';extra.mapInput=XcomPanelMap.operationalMapInput(record,{lat:data.lat,lon:data.lon,label:s.label},lastFix(),data.mapGeometry||[]);if(extra.mapInput)extra.mapInput.elapsedSeconds=trip?.startedAt?Math.max(0,Math.floor((Date.now()-trip.startedAt)/1000)):0}
        if(s&&current){extra.layout='navigation';extra.bearing={degrees:distance.degrees,distance:distance.distance>=1000?(distance.distance/1000).toFixed(2)+' km':Math.round(distance.distance)+' m',label:s.label};extra.updatedAt=current.at;if(!trip?.startedAt)buttons.push(action('navigation.start','START'));else if(!trip.arrivedAt)buttons.push(action('navigation.arrive','ARRIVED',{confirm:true}))}
        if(all.filter(s=>s.role==='navigation').length>1)buttons.push(action('navigation.next','NEXT CHECKPOINT'))
        if(open)buttons.push({...open,label:'OPEN MAP'})
      } else if(role==='supply') {
        const e=data?.evidence,stock=data?.stock,request=data?.request,transfer=data?.transfer,quantity=Number(binding.quantity)||1000
        if(stock)lines=[row('Stock',stock.itemName+' · '+(list(e.sites).find(s=>s.id===stock.site)?.name||stock.bin)),row('Available',qty(stock.available)+' '+stock.unit,stock.low?'warning':'ok'),row('Requests',qty(list(e.requests).filter(r=>r.item===stock.item&&!r.cancelled).reduce((n,r)=>n+r.unallocated,0))+' '+stock.unit),row('Incoming',qty(list(e.transfers).filter(t=>!t.closed&&!t.cancelled&&list(e.requests).find(r=>r.id===t.request)?.site===stock.site).reduce((n,t)=>n+Math.max(0,t.dispatched-t.received),0))+' '+stock.unit)]
        else if(request)lines=[row('Request',s.label),row('Requested',qty(request.qty)),row('Unallocated',qty(request.unallocated)),row('Priority',request.priority)]
        else if(transfer)lines=[row('Transfer',transfer.id),row('Dispatched',qty(transfer.dispatched)),row('Received',qty(transfer.received)),row('Incoming',qty(Math.max(0,transfer.dispatched-transfer.received)))]
        else lines=[row('Supply','Choose an owned stock / request / transfer')]
        const actor=(await globalThis.xcomInventory?.identity?.())?.actor,siteId=stock?.site||request?.site||list(e?.requests).find(r=>r.id===transfer?.request)?.site,own=list(e?.sites).find(r=>r.id===siteId)?.owner===actor
        if(own&&stock) {
          if(stock.available>=quantity)buttons.push(action('supply.issue','ISSUE '+qty(quantity),{confirm:true}))
          buttons.push(action('supply.receive','RECEIVE '+qty(quantity),{confirm:true}),action('supply.request','REQUEST '+qty(quantity),{confirm:true}))
        } else if(own&&transfer&&transfer.dispatched-transfer.received>=quantity)buttons.push(action('supply.receive','RECEIVE '+qty(quantity),{confirm:true}))
        if(open)buttons.push(open)
      }
      if(role==='alerts'&&s&&['sos','rayhunter'].includes(s.kind))extra.priority=s.kind==='sos'||/critical|high/i.test(data?.severity||'')?'critical':'warning';let frame=makeFrame(role,s,lines,buttons,extra);if(sendContext)frame.context=sendContext
      frame.buttons=panel?.permissions?.control===false?[]:filteredButtons(frame,panel,role)
      const labels=panel?.layout?.labels
      if(labels?.[role])frame.title=short(labels[role])
      const result=results.get(panel?.id+':'+role)
      if(result)frame.actionResult={...result}
      frames[role]=frame
    }
    return frames
  }
  async function enqueue(command,ctx,payload,title) {
    if(!ctx.route||!ctx.person)throw new Error('Reconnect the selected radio and choose your identity.')
    const parts=await globalThis.xcomPanelsContract.protectPacket(command,ctx,payload)
    const outbox=globalThis.xcomDelivery?.outbox?.(),engine=globalThis.xsuiteAssuredDelivery
    if(!outbox||!engine?.nativeDeliveryOrder)throw new Error('Assured Delivery is still starting.')
    const now=Date.now(),orders=[]
    for(let index=0;index<parts.length;index++)orders.push({...engine.nativeDeliveryOrder(parts[index],{...command.context.route},await outbox.storage.number(),now),id:'panel:'+command.id+(parts.length>1?':'+(index+1):''),title,source:{module:'panels',record:command.id,panelId:command.panelId,profile:command.profile},expiresAt:command.expiresAt})
    await outbox.storage.add(orders);await outbox.tick()
    return {ok:true,message:'Queued in Assured Delivery.',outboxId:orders[0].id,outboxIds:orders.map(row=>row.id),state:'queued'}
  }
  function message(command,ctx,text,dst=0) {
    const saved=command.context;if(!saved)throw new Error('Refresh the display before sending a report.')
    const base=command.action.split(':')[0],reply=saved.replies?.[base]||text,recipient=saved.recipientId??dst
    return enqueue(command,ctx,globalThis.makeMessageClearPacket({src:saved.senderUnitId,dst:Number(recipient)||0,prec:'R',msgType:0,text:reply,t:Date.now()}),ctx.person.label+': '+reply)
  }
  async function enqueueReceipt(command,ctx,line,title) {
    await globalThis.xcomPanelsContract.validateNativeReceipt(command,ctx,line)
    const engine=globalThis.xsuiteAssuredDelivery,outbox=globalThis.xcomDelivery?.outbox?.()
    if(!outbox)throw new Error('Assured Delivery is still starting.')
    const now=Date.now(),order={...engine.nativeDeliveryOrder(line,{...command.context.route},await outbox.storage.number(),now),id:'panel:'+command.id,title,source:{module:'panels',record:command.id,panelId:command.panelId,profile:command.profile},expiresAt:command.expiresAt}
    await outbox.storage.add([order]);await outbox.tick()
    return {ok:true,message:'Native acknowledgement queued in Assured Delivery.',outboxId:order.id,outboxIds:[order.id],state:'queued'}
  }
  async function openRecord(record) {
    if(record.kind==='rayhunter'){if(!globalThis.xcomRayhunterAlerts?.open?.(record.id))throw new Error('That alert is no longer active.');return{ok:true,message:'Opened the selected security alert in XCOM.',state:'complete'}}
    const app=globalThis.radioApp
    if(!app?.loadModule)throw new Error('XCOM is still opening.')
    const role=record.kind==='sar'?'sar':record.kind==='delivery'?'delivery':['stock','supply-request','supply-transfer'].includes(record.kind)?'inventory':record.kind==='equipment'||record.kind==='power'?'panels':record.kind==='person'||record.kind==='sos'||record.kind==='squad'||record.kind==='waypoint'?'map':record.kind==='radio'?'comms':'xtoc-data'
    await app.loadModule(role)
    const mod=app.currentModuleInstance
    if(role==='sar'||role==='delivery'){mod.selectedKey=record.id;await mod.refresh?.();mod.renderRows?.();await mod.renderDetails?.()}
    else if(role==='xtoc-data') {const all=await catalog(globalThis.xcomPanelsContract.context()),source=all.find(s=>s.kind===record.kind&&s.id===record.id);const id=source?.data?.packetKey||record.id;mod._selectedKey=id;await mod.refresh?.({keepSelection:true});const packet=mod._packets?.find(p=>p.key===id);if(packet){mod.renderDetails(packet);mod.highlightSelectedRow?.();mod.syncInlineDetails?.()}}
    else if(role==='map') {
      const all=await catalog(globalThis.xcomPanelsContract.context()),s=all.find(s=>s.kind===record.kind&&s.id===record.id)
      let p=s?.data
      if(s?.kind==='person'||s?.kind==='sos')p={lat:p.reportedLat??p.meshLat??p.lastLat,lon:p.reportedLon??p.meshLon??p.lastLon}
      if(s?.kind==='squad')p=list(p).find(p=>Number.isFinite(p.lastLat))||{}
      const lat=Number(p?.lat??p?.lastLat),lon=Number(p?.lon??p?.lastLon)
      if(!Number.isFinite(lat)||!Number.isFinite(lon))throw new Error('This record has no reported position yet.')
      const deadline=Date.now()+10000;while(!mod.map&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,50));if(!mod.map)throw new Error('The map is still loading. Open the current source again.');mod.map.flyTo({center:[lon,lat],zoom:14})
      if(s?.kind==='waypoint')mod.openImportedPopup?.([lon,lat],s.data.feature,s.id)
    } else if(role==='panels') {mod.role='power';mod.formSignature='';mod.update(globalThis.xcomPanels.state);mod.draftSource=record.kind+':'+record.id;mod.get('panelsSource').value=mod.draftSource;await mod.previewDraft(true)} else if(role==='inventory') {
      const target={sourceType:record.kind,sourceId:record.id}
      if(typeof mod.openSource==='function')await mod.openSource(target)
      else {const deadline=Date.now()+10000;while(!document.querySelector('#inventory .inventoryWorkspace')&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,25));await new Promise(resolve=>setTimeout(resolve,0));globalThis.dispatchEvent(new CustomEvent('xsuite:display-open-source',{detail:target}))}
      const root=document.querySelector('#inventory');root?.setAttribute('data-panel-record',record.id)
    }
    return {ok:true,message:'Opened the selected record in XCOM.',state:'complete'}
  }
  async function perform(command,ctx,panel,claim) {
    const now=Date.now()
    if(!command?.id||!Number.isFinite(command.expiresAt)||!Number.isFinite(command.createdAt)||command.createdAt>command.expiresAt||command.expiresAt<=now||command.createdAt>now+5000)throw new Error('This panel action expired. Tap the current button again.')
    if(panel?.permissions?.view===false)throw new Error('Viewing is disabled for this display.');if(!panel?.paired||panel.ownerApp!=='xcom'||panel.clientId!==ctx.cfg.clientId)throw new Error('This display is no longer owned by this XCOM client.');if(panel.permissions?.control===false)throw new Error('Touch control is disabled for this display.')
    const takeover=command.profile==='alerts'&&command.binding&&Object.keys(command.binding).length===0&&panel?.alertTakeover?.enabled&&['rayhunter','sos'].includes(command.record?.kind)
    if(takeover)panel={...panel,binding:{},layout:{...panel.layout,bindings:{...panel.layout?.bindings,alerts:{}}}}
    const all=await catalog(ctx),frames=await build(ctx,panel,all),frame=frames[command.profile],button=frame?.buttons.find(b=>b.id===command.action)
    if(!button)throw new Error('The displayed action or record changed. Wait for the panel to refresh.')
    if(!command.record||command.record.kind!==frame.record?.kind||command.record.id!==frame.record?.id||command.record.revision!==frame.record?.revision)throw new Error('This record changed since it was displayed. Review its refreshed value.')
    if(command.binding&&hash(command.binding)!==hash(bindingFor(panel,command.profile)||{}))throw new Error('The panel assignment changed.')
    if(panel?.permissions?.view===false)throw new Error('Viewing is disabled for this display.');if(!panel?.paired||panel.ownerApp!=='xcom'||panel.clientId!==ctx.cfg.clientId)throw new Error('This display is no longer owned by this XCOM client.');if(panel.permissions?.control===false)throw new Error('Touch control is disabled for this display.')
    if(!await claim(command))return {ok:false,message:'This touch was already handled. Check the original result.'}
    const binding=bindingFor(panel,command.profile)||{},s=selected(all,command.profile,binding,ctx),data=s?.data,base=button.baseId
    let result
    if(base==='panel.open')result=await openRecord(command.record)
    else if(base.startsWith('radio.'))result=await message(command,ctx,{'radio.received':'Received','radio.checkpoint':'At checkpoint','radio.supplies':'Need supplies'}[base],binding.recipientId)
    else if(base==='team.request') {const person=s?.kind==='person'?data:list(data)[0];result=await message(command,ctx,'Check-in requested for '+s.label,s.kind==='person'?person?.unitId:0)}
    else if(base==='team.checkin') {const p=globalThis.getDefaultUserLocation?.();if(!p||!Number.isFinite(Number(p.lat))||!Number.isFinite(Number(p.lon)))throw new Error('Set My location before checking in.');result=await enqueue(command,ctx,globalThis.makeCheckinLocClearPacket({unitId:ctx.person.unitId,lat:Number(p.lat),lon:Number(p.lon),t:now,status:0}),ctx.person.label+' check-in')}
    else if(['team.next','power.next','navigation.next'].includes(base)) {
      const candidates=all.filter(r=>r.role===command.profile&&(command.profile!=='team'||r.kind==='person')),index=candidates.findIndex(r=>r.id===s?.id&&r.kind===s?.kind),next=candidates[(index+1)%candidates.length]
      if(!next)throw new Error('No other source is available.')
      const nextBinding={...binding,role:command.profile,sourceType:next.kind,sourceId:next.id,label:next.label}
      await globalThis.xcomPanels.manage('config',{panelId:command.panelId,profile:panel?.profile||command.profile,binding:panel?.profile===command.profile?nextBinding:panel?.binding,layout:{...panel?.layout,bindings:{...panel?.layout?.bindings,[command.profile]:nextBinding}}})
      result={ok:true,message:'Showing '+next.label,state:'complete'}
    } else if(base==='dispatch.ack') {
      const orderKey=s.kind==='sar'?data.orderKey:data.key
      if(orderKey){await globalThis.xcomPanelsContract.validateReceiptContext(command,ctx);const receipt=await globalThis.xcomDelivery.acknowledge(orderKey,{detail:'Acknowledged from XPanel.',beforeCommit:proposal=>globalThis.xcomPanelsContract.validateNativeReceipt(command,ctx,proposal.line)});result=await enqueueReceipt(command,ctx,receipt.line,'Task acknowledgement')}
      if(s.kind==='sar')await globalThis.xcomSar.updateAssignmentStatus(s.id,'acknowledged')
      result ||= {ok:true,message:'Task acknowledgement saved in XCOM.',state:'complete'}
    } else if(base==='dispatch.progress'||base==='dispatch.complete') {
      await globalThis.xcomSar.updateAssignmentStatus(s.id,base==='dispatch.complete'?'complete':'in-progress')
      result={ok:true,message:'Task status saved in XCOM.',state:'complete'}
    } else if(base==='alerts.ack') {
      const current=globalThis.xcomRayhunterAlerts?.getActive?.();if(current?.correlationId!==s.id)throw new Error('This alert changed.');globalThis.xcomRayhunterAlerts.acknowledge();result={ok:true,message:'Alert acknowledged in XCOM.',state:'complete'}
    } else if(base==='alerts.localAck'||base==='power.ack') {
      const state=read();state.acks={...state.acks,[command.profile==='power'?'power:'+s.id+':'+s.revision:s.kind+':'+s.id+':'+s.revision]:now};save(state);result={ok:true,message:'Local operator acknowledgement saved.',state:'complete'}
    } else if(base.startsWith('navigation.')) {
      const p=fix();if(!p)throw new Error('Wait for a current GPS fix.')
      const state=read(),trip=state.trips?.[s.id]||{}
      state.trips={...state.trips,[s.id]:{...trip,startedAt:trip.startedAt||now,...(base==='navigation.arrive'?{arrivedAt:now,lat:p.lat,lon:p.lon}:{})}};save(state)
      result=base==='navigation.arrive'&&ctx.route&&ctx.person?await message(command,ctx,'Arrived at '+s.label,binding.recipientId):{ok:true,message:base==='navigation.arrive'?'Arrival saved locally with GPS.':'Navigation started.',state:'complete'}
    } else if(base.startsWith('supply.')) {
      const store=globalThis.xcomInventory,state=await store.read(),eventIds=list(state.events).map(e=>e.id).join('|'),quantity=Number(binding.quantity)||1000
      if(!Number.isSafeInteger(quantity)||quantity<=0)throw new Error('Choose a valid issue/receive quantity.')
      if(hash([state.version,state.events?.map(e=>e.id)])!==data.version)throw new Error('Supply changed. Review the refreshed stock before acting.')
      let op
      if(base==='supply.receive'&&s.kind==='supply-transfer')op={kind:'receive-transfer',transfer:s.id,qty:quantity,note:'Received from XPanel'}
      else if(base==='supply.request') {const actor=(await store.identity()).actor;op={kind:'request',request:{id:actor+':'+crypto.randomUUID(),site:data.stock.site,bin:data.stock.bin,item:data.stock.item,qty:quantity,priority:'routine',neededBy:0,note:'Requested from XPanel',substitutes:'',createdAt:now,cancelled:false}}}
      else op={kind:'stock',site:data.stock.site,bin:data.stock.bin,item:data.stock.item,action:base==='supply.issue'?'use':'receive',qty:quantity,note:'XPanel operator transaction'}
      await store.commit(op,state.version,eventIds)
      result={ok:true,message:'Signed supply transaction saved.',state:'complete'}
    } else throw new Error('This action is unavailable.')
    const outcome={state:result.state||'complete',message:result.message,at:Date.now(),commandId:command.id,...(result.outboxId?{outboxId:result.outboxId}:{}),...(result.outboxIds?{outboxIds:result.outboxIds}:{})}
    results.set(command.panelId+':'+command.profile,outcome);const saved=read();saved.results=Object.fromEntries([...results].slice(-64));save(saved)
    return result
  }
  async function updateResults() {
    const outgoing=await globalThis.xcomDelivery?.listOutgoing?.()||[]
    const ranks={queued:0,dispatching:1,transmitted:2,'bearer-acknowledged':3,'operator-acknowledged':4,acknowledged:4,delivered:5,complete:5}
    for(const result of results.values())if(result.outboxId) {
      const ids=result.outboxIds?.length?result.outboxIds:[result.outboxId],orders=ids.map(id=>outgoing.find(order=>order.id===id)).filter(Boolean)
      if(orders.length!==ids.length){result.state='unknown';result.message='One saved delivery part is unavailable.';continue}
      const states=orders.flatMap(order=>list(order.recipients).map(recipient=>recipient.state)),failure=states.find(state=>['failed','expired','cancelled','closed'].includes(state))
      const state=failure||(orders.some(order=>order.paused)?'paused':states.slice().sort((a,b)=>(ranks[a]??-1)-(ranks[b]??-1))[0])||'unknown'
      result.state=state
      result.message=state.replaceAll('-',' ')+(ids.length>1?' · '+ids.length+' parts':'')
      result.at=Math.max(result.at,...orders.map(order=>Number(order.updatedAt||order.lastAttemptAt)||0))
    }
  }

  function recordFailure(command,message){results.set(command.panelId+':'+command.profile,{state:'failed',message:short(message),at:Date.now(),commandId:command.id})};globalThis.xcomPanelSources={actionChoices,recordFailure,roles,titles,catalog,build,perform,bindingFor,enqueueReceipt,openRecord,gps,fix,navigation,refreshPower,powerRequest,readSettings:read,saveSettings:save,updateResults,helper:()=>helper}
})();

