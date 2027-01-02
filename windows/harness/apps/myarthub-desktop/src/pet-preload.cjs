// Data-only companion player. No workspace bridge, file API or network access.
const { ipcRenderer } = require('electron')
const signal=kind=>ipcRenderer.send('pet:gesture',kind)
const installPanel=require('./pet-panel.cjs')
window.addEventListener('DOMContentLoaded',()=>{
  const body=document.body, canvas=document.querySelector('canvas')
  const context=canvas.getContext('2d')
  const expanded=installPanel(ipcRenderer,canvas)
  let hold
  const reduced=matchMedia('(prefers-reduced-motion: reduce)')
  let down, moving, motion, reaction, timer, endPose, hover, sleep
  let pack, bitmap, releaseVideo, review, state={}, request=0, wheelAt=0
  const pending=new Map()
  const still=()=>state.paused || reduced.matches
  const has=key=>Object.hasOwn(pack?.rows ?? {},key) || Object.hasOwn(pack?.clips ?? {},key)
  const decode=bytes=>createImageBitmap(new Blob([bytes],{type:'image/png'}))

  function stop() {
    ++request
    clearTimeout(timer)
    releaseVideo?.()
    releaseVideo=undefined
  }
  function draw(source,x,y,w,h) {
    const scale=canvas.width/Math.max(w,h)
    context.clearRect(0,0,canvas.width,canvas.height)
    context.drawImage(source,x,y,w,h,(canvas.width-w*scale)/2,
      (canvas.height-h*scale)*(state.docked?1:.5),w*scale,h*scale)
    canvas.hidden=false
  }

  function playClip(data,token) {
    const video=document.createElement('video')
    const url=URL.createObjectURL(new Blob([data],{type:'video/webm'}))
    video.muted=true
    video.loop=true
    video.preload='auto'
    return new Promise((resolve,reject)=>{
      const timeout=setTimeout(reject,10000)
      releaseVideo=()=>{
        clearTimeout(timeout)
        video.onloadeddata=video.onerror=null
        video.pause()
        video.removeAttribute('src')
        video.load()
        URL.revokeObjectURL(url)
        resolve(0)
      }
      const tick=()=>{
        if (token!==request) return
        draw(video,0,0,video.videoWidth,video.videoHeight)
        if (!still()) video.requestVideoFrameCallback(tick)
      }
      video.onerror=()=>{ clearTimeout(timeout); reject() }
      video.onloadeddata=async()=>{
        clearTimeout(timeout)
        if (token!==request) return
        if (!video.videoWidth || !video.videoHeight || Math.max(video.videoWidth,video.videoHeight)>2048) {
          reject()
          return
        }
        try {
          tick()
          if (!still()) await video.play()
          resolve(Number.isFinite(video.duration)?video.duration*1000:4000)
        } catch { reject() }
      }
      video.src=url
    })
  }

  async function play(key,token) {
    const row=pack.rows?.[key]
    if (row) {
      let i=0
      const next=()=>{
        if (token!==request) return
        draw(bitmap,row.w*i,row.y,row.w,row.h)
        i=(i+1)%row.frames
        if (!still() && row.frames>1) timer=setTimeout(next,row.ms)
      }
      next()
      return row.frames*row.ms
    }
    const {kind,ms}=pack.clips[key]
    // Share the IPC reply as well as the disk read. Only the latest paint decodes it.
    let load=pending.get(key)
    if (!load) {
      load=ipcRenderer.invoke('pet:media',pack.version,key).finally(()=>{
        if (pending.get(key)===load) pending.delete(key)
      })
      pending.set(key,load)
    }
    const data=await load
    if (token!==request) return 0
    if (!data?.length) throw new Error('Missing action')
    if (kind==='video') return playClip(data[0],token)
    let i=0
    const next=async()=>{
      const started=performance.now()
      const frame=await decode(data[i])
      try {
        if (token!==request) return
        draw(frame,0,0,frame.width,frame.height)
        i=(i+1)%data.length
        if (!still() && data.length>1) {
          timer=setTimeout(()=>next().catch(()=>unavailable(token,key)),Math.max(1,ms-performance.now()+started))
        }
      } finally { frame.close() }
    }
    await next()
    return ms*data.length
  }

  function unavailable(token,key) {
    if (token!==request) return
    if (review || key==='idle') { stop();signal('error');return }
    // One damaged optional action does not disable a usable character.
    delete pack.clips[key]
    reaction=undefined
    paint()
  }
  function choose(pose) {
    const options=[pose]
    if (pose==='running-left' || pose==='running-right') options.push('swim','running')
    if (pose==='waiting' || pose==='review') options.push('running')
    options.push('idle')
    for (const key of options) {
      if (state.docked && has('sit:'+key)) return 'sit:'+key
      if (has(key)) return key
    }
    return 'idle'
  }
  async function paint() {
    if (!pack) return false
    stop()
    clearTimeout(endPose)
    clearTimeout(sleep)
    const token=request
    const pose=moving || reaction || (state.waiting?'waiting':state.running?'running':motion || 'idle')
    const key=choose(pose)
    body.dataset.pose=pose
    body.toggleAttribute('data-paused',!!state.paused)
    try {
      const duration=await play(key,token)
      if (token!==request) return false
      body.dataset.action=key
      body.dataset.format=pack.clips[key]?.kind ?? 'grid'
      if (reaction && !review && !moving) {
        endPose=setTimeout(()=>{reaction=undefined;paint()},Math.min(15000,Math.max(1500,duration)))
      } else if (pose==='idle' && !review && !still() && (has('sleep') || has('sit:sleep'))) {
        sleep=setTimeout(()=>{reaction='sleep';paint()},180000)
      }
      return true
    } catch { unavailable(token,key); return false }
  }
  ipcRenderer.on('pet:state',(_event,value)=>{
    state=value
    reaction=value.reaction
    paint()
  })
  ipcRenderer.on('pet:motion',(_event,pose)=>{
    motion=pose
    if (!review && !moving) paint()
  })
  function showReview(labels) {
    body.classList.add('review')
    body.classList.toggle('dark',labels.dark)
    document.documentElement.lang=labels.en?'en':'zh-CN'
    for (const [selector,text] of [['h1',labels.name],['p',labels.hint],['#cancel',labels.cancel],['#accept',labels.accept]]) {
      const field=document.querySelector(selector)
      field.textContent=text
      field.hidden=false
    }
    document.querySelector('footer').hidden=false
    const cancel=document.getElementById('cancel')
    const accept=document.getElementById('accept')
    cancel.addEventListener('click',()=>signal('cancel'))
    accept.addEventListener('click',()=>{if (!accept.disabled) signal('accept')})
    document.addEventListener('keydown',event=>{if (event.key==='Escape') signal('cancel')})
    const select=document.querySelector('select')
    if (labels.choices.length>1) {
      select.hidden=false
      select.setAttribute('aria-label',labels.en?'Preview action':'预览动作')
      for (const {key,label} of labels.choices) select.add(new Option(label,key))
      select.value='idle'
      select.addEventListener('change',async()=>{
        accept.disabled=true
        reaction=select.value
        if (await paint()) accept.disabled=false
      })
    }
    cancel.focus()
  }
  let generation=0
  ipcRenderer.on('pet:grid',async (_event,next,labels)=>{
    const version=++generation
    stop()
    pending.clear()
    bitmap?.close()
    bitmap=pack=undefined
    review=!!labels
    canvas.hidden=true
    body.removeAttribute('data-grid')
    if (!next) return
    try {
      if (next.png) {
        const decoded=await decode(next.png)
        if (version!==generation) { decoded.close();return }
        const last=Object.values(next.rows).at(-1)
        if (last.y+last.h!==decoded.height || Object.values(next.rows).some(row=>row.w*row.frames>decoded.width)) {
          decoded.close()
          signal('error')
          return
        }
        bitmap=decoded
        next.png=undefined
        body.setAttribute('data-grid','')
      }
      pack=next
      if (labels) showReview(labels)
      if (await paint() && labels) signal('ready')
    } catch { if (version===generation) signal('error') }
  })

  const accessibility=()=>signal(reduced.matches?'reduce':'normal')
  reduced.addEventListener('change',()=>{accessibility();paint()})
  accessibility()
  body.addEventListener('pointerenter',()=>{
    if (review || expanded() || still() || down || state.running || !has('jumping')) return
    clearTimeout(hover)
    hover=setTimeout(()=>{if (!down && !state.running && !still()) {reaction='jumping';paint()}},1200)
  })
  body.addEventListener('pointerleave',()=>clearTimeout(hover))
  body.addEventListener('pointerdown',event=>{
    if (review || expanded() || event.button!==0 || down) return
    clearTimeout(hover)
    down={id:event.pointerId,x:event.screenX,y:event.screenY}
    body.setPointerCapture(event.pointerId)
    signal('start')
    hold=setTimeout(()=>{
      if (!down || moving || expanded()) return
      down=undefined
      signal('menu')
    },600)
  })
  body.addEventListener('pointermove',event=>{
    if (down?.id!==event.pointerId) return
    signal('move')
    const dx=event.screenX-down.x
    if (Math.abs(dx)<2 && Math.abs(event.screenY-down.y)<2) return
    clearTimeout(hold)
    const pose=has('drag')?'drag':dx>0?'running-right':'running-left'
    if (moving!==pose) { moving=pose; paint() }
    down.x=event.screenX
    down.y=event.screenY
  })
  const release=event=>{
    if (event.pointerId!==down?.id) return
    clearTimeout(hold)
    down=moving=undefined
    signal('end')
    paint()
  }
  for (const type of ['pointerup','pointercancel','lostpointercapture']) body.addEventListener(type,release)
  body.addEventListener('wheel',event=>{
    if (review || expanded() || down || !event.deltaY || Date.now()-wheelAt<250) return
    wheelAt=Date.now()
    signal(event.deltaY<0?'larger':'smaller')
  })
  body.addEventListener('dblclick',()=>{if(!review && !expanded()) signal('show')})
  body.addEventListener('contextmenu',event=>{
    event.preventDefault()
    clearTimeout(hold)
    clearTimeout(hover)
    if (!review && !expanded()) signal('menu')
  })
})
