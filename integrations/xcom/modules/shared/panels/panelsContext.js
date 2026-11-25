/** Contextual panel assignment. Carries stable source IDs, never executable code. */
(() => {
  if(globalThis.xcomPanelsContext)return
  function show(role,binding){globalThis.dispatchEvent(new CustomEvent('xsuite:show-on-display',{detail:{role,binding}}))}
  let picker=null
  async function choose(detail) {
    const role=detail?.role,binding=detail?.binding
    if(!xcomPanelSources.roles.includes(role)||!binding||typeof binding.sourceId!=='string'||typeof binding.sourceType!=='string')return
    picker?.remove()
    const layer=document.createElement('div');layer.className='xpanelPicker';layer.setAttribute('role','dialog');layer.setAttribute('aria-modal','true');layer.setAttribute('aria-label','Show on display')
    const box=document.createElement('section'),title=document.createElement('h3'),text=document.createElement('p'),status=document.createElement('p')
    title.textContent='Show on display';text.textContent=binding.label||xcomPanelSources.titles[role];box.append(title,text,status);layer.append(box);document.body.append(layer);picker=layer
    const close=()=>{document.removeEventListener('keydown',escape);layer.remove();if(picker===layer)picker=null},escape=e=>{if(e.key==='Escape'){close();document.removeEventListener('keydown',escape)}}
    document.addEventListener('keydown',escape)
    try{await xcomPanels.refresh()}catch(e){status.textContent=e.message}
    const cfg=xcomPanels.getConfig(),panels=xcomPanels.state.panels.filter(p=>p.paired&&p.ownerApp==='xcom'&&p.clientId===cfg.clientId)
    for(const panel of panels){
      const button=document.createElement('button');button.textContent=(panel.name||panel.id)+' · '+(panel.online?'Connected':'Reconnecting')
      button.onclick=async()=>{button.disabled=true;try{
        const source={...binding,role}
        await xcomPanels.manage('config',{panelId:panel.id,profile:role,binding:source,layout:{...panel.layout,bindings:{...panel.layout?.bindings,[role]:source}}})
        close()
      }catch(e){status.textContent=e.message;button.disabled=false}}
      box.append(button)
    }
    if(!panels.length){status.textContent ||= 'Connect your first USB display in Panels.';const b=document.createElement('button');b.textContent='Open Panels';b.onclick=async()=>{close();await globalThis.radioApp?.loadModule('panels')};box.append(b)}
    const cancel=document.createElement('button');cancel.textContent='Cancel';cancel.onclick=()=>{close();document.removeEventListener('keydown',escape)};box.append(cancel);box.querySelector('button')?.focus()
  }
  function add(parent,role,binding) {
    if(!parent)return
    const id=role+':'+binding.sourceType+':'+binding.sourceId
    let button=parent.querySelector(':scope > .xpanelContextButton')
    if(button?.dataset.source===id)return
    button?.remove();button=document.createElement('button');button.type='button';button.className='xBtn xpanelContextButton';button.textContent='Show on display';button.dataset.source=id
    button.onclick=e=>{e.preventDefault();e.stopPropagation();show(role,binding)}
    parent.append(button)
  }
  function resolveWaypoint(all,feature,markerId) {
    const sources=all.filter(s=>s.role==='navigation'),id=String(markerId||feature?.id||'')
    const exact=sources.filter(s=>id&&String(s.data.feature?.id||'')===id)
    if(exact.length===1)return exact[0]
    const packet=sources.filter(s=>id.startsWith('imported:'+s.data.packetKey+':')&&JSON.stringify(s.data.feature?.geometry)===JSON.stringify(feature?.geometry))
    if(packet.length===1)return packet[0]
    const identical=sources.filter(s=>JSON.stringify(s.data.feature)===JSON.stringify(feature))
    return identical.length===1?identical[0]:null
  }
  let timer
  function decorate() {
    const state=xcomPanels.state,all=state.catalog||[]
    for(const node of document.querySelectorAll('[data-radio-edit]')){
      const person=globalThis.xcomListRosterMembers?.().find(p=>String(p.unitId)===node.dataset.radioEdit)
      if(person)add(node.closest('li')||node.parentElement,'team',{sourceType:'person',sourceId:String(person.unitId),label:person.label})
    }
    add(document.getElementById('xcomTeamRadioEditor'),'team',{sourceType:'squad',sourceId:'all',label:'Whole team'})
    const alert=globalThis.xcomRayhunterAlerts?.getActive?.()
    if(alert)add(document.querySelector('#xcomRayhunterAlert .xRayhunterAlertPanel'),'alerts',{sourceType:'rayhunter',sourceId:String(alert.correlationId),label:alert.message||alert.heuristic})
    const d=globalThis.deliveryModule;if(d?.selectedKey)add(document.getElementById('deliveryDetails'),'dispatch',{sourceType:'delivery',sourceId:d.selectedKey,label:d.orders?.find(r=>r.key===d.selectedKey)?.title})
    const sar=globalThis.sarFieldModule;if(sar?.selectedKey)add(document.getElementById('sarDetails'),'dispatch',{sourceType:'sar',sourceId:sar.selectedKey,label:sar.assignments?.find(r=>r.key===sar.selectedKey)?.plan?.name})
    const packets=globalThis.xtocDataModule,packet=packets?._packets?.find(p=>p.key===packets._selectedKey)
    if(packet){
      const source=all.find(s=>s.data?.packetKey===packet.key||s.kind==='sensor'&&s.id===packet.key)
      if(source)add(document.getElementById('xtocDataDetails'),source.role,{sourceType:source.kind,sourceId:source.id,label:source.label})
    }
    const map=globalThis.mapModule
    if(map&&!map._xpanelPopupWrapped&&typeof map.openImportedPopup==='function'){
      map._xpanelPopupWrapped=true;const original=map.openImportedPopup
      map.openImportedPopup=function(lngLat,feature,markerId){const result=original.call(this,lngLat,feature,markerId),coordinates=feature?.geometry?.coordinates
        const source=resolveWaypoint(xcomPanels.state.catalog||[],feature,markerId)
        if(source)add(this._importedPopup?.getElement?.()?.querySelector('.maplibregl-popup-content'),'navigation',{sourceType:source.kind,sourceId:source.id,label:source.label})
        return result}
    }
  }
  function start(){const observer=new MutationObserver(()=>{clearTimeout(timer);timer=setTimeout(decorate,120)});observer.observe(document.body,{childList:true,subtree:true});xcomPanels.subscribe(()=>{clearTimeout(timer);timer=setTimeout(decorate,120)});decorate()}
  globalThis.addEventListener('xsuite:show-on-display',event=>void choose(event.detail))
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',start,{once:true});else start()
  globalThis.xcomPanelsContext={show,choose,decorate,resolveWaypoint}
})();

