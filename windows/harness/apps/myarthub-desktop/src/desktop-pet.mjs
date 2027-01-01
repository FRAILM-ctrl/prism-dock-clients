import { actionKeys, mediaSource, petName, petPage, petSandbox, previewPet, restrictPet } from './pet-preview.mjs'
import { menuActions } from './pet-actions.mjs'
import { modes, placement } from './pet-placement.mjs'
import { petBounds, petSizes } from './pet-store.mjs'

/**
 * One account, one optional sandbox. The companion never sees the account, file
 * paths, Session ids or user input. Keep work and persistence off the chat path.
 */
export function createDesktopPet({electron,store,locale,scheme,notify}) {
  const turns = new Set(), waiting = new Set()
  let settings, owner, overlay, busy = Promise.resolve(), layout, warning, media, keys=[]
  let generation = 0, lifetime
  const current = () => owner && !owner.isDestroyed()
  const text = (zh,en) => locale() === 'en' ? en : zh
  const snapshot = () => {
    if (!settings) return warning ? {warning} : null
    return {installed:settings.installed,enabled:!!overlay,warning,mode:settings.mode ?? 'fixed'}
  }
  const send = (event, value) => {
    if (!overlay) return
    if (overlay.isDestroyed() || overlay.webContents.isDestroyed()) { hide(); return }
    try { overlay.webContents.send(event,value) }
    catch (error) {
      // Closing a companion between turn events must not interrupt chat.
      hide()
      failed()
    }
  }
  function sync(reaction) {
    layout?.activity()
    send('pet:state',{paused:settings?.paused,running:turns.size>0,waiting:turns.size>0 && waiting.size===turns.size,
      docked:settings?.mode==='composer',reaction})
  }
  function showPack(pack) {
    keys=actionKeys(pack)
    send('pet:grid',media(pack))
  }
  const serialize = fn => {
    const started=generation
    const action=busy.then(async()=>{
      if (started === generation && current()) await fn(()=>started === generation && current())
    })
    busy=action.catch(()=>{})
    return action
  }
  function hide() {
    const old=overlay
    overlay=media=undefined
    keys=[]
    layout?.dispose()
    layout=undefined
    if (old && !old.isDestroyed()) old.destroy()
  }
  function failed() {
    if (!current()) return
    warning=text('桌宠暂不可用，请重新导入角色包或重试。','Please import the companion again or retry.')
    notify()
  }
  const update = command => {
    const active=generation
    void change(command).catch(()=>{ if (active===generation) failed() })
  }
  function dismiss(refocus=true) {
    if (!layout?.expanded) return
    send('pet:panel',null)
    layout?.closePanel(refocus)
  }
  function menu() {
    if (layout.expanded) return dismiss()
    const frame=layout.openPanel()
    if (!frame) return
    const {appearance,size,mode,paused}=settings
    const en=locale()==='en', theme=scheme?.()
    send('pet:panel',{...frame,en,dark:theme==='dark' || (theme!=='light' && !!electron.nativeTheme?.shouldUseDarkColors),
      name:petName(appearance,en),choices:menuActions(keys,en),portrait:appearance==='png',
      size,mode:mode ?? 'fixed',paused,warning})
  }
  // Only the currently displayed pet can edit its preferences. The settings
  // bridge accepts setup/visibility/recovery, never everyday adjustments.
  function select(win,command,value) {
    if (overlay!==win || !current() || !layout?.expanded) return
    dismiss()
    if (command==='close') return
    if (command==='show' || (command==='mode' && value==='composer')) {
      owner.show()
      owner.focus()
      if (command==='show') return
    }
    if (command==='play' && keys.includes(value)) return sync(value)
    const animated=settings.appearance!=='png'
    if (command==='mode' && modes.includes(value) && (animated || value!=='roam')) return update({mode:value})
    if (command==='size' && typeof value==='string' && Object.hasOwn(petSizes,value)) return update({size:value})
    if (command==='paused' && animated && typeof value==='boolean') return update({paused:value})
    if (command==='reset') return update({position:undefined})
    if (command==='off') return update({enabled:false})
    if (command==='import' || (command==='append' && animated)) {
      const active=generation
      void change({import:true,append:command==='append',from:win}).catch(()=>{
        if (generation!==active || win!==overlay || !current()) return
        warning=importError()
        notify()
        if (win.isVisible() && !layout.expanded) menu()
      })
    }
  }
  const importError=()=>text('请选择完整的 DSH 图集、序列帧或 WebM 角色包。静态 PNG 请单独导入。',
    'Select a complete DSH grid, sequence or WebM pack. Import a PNG portrait separately.')
  function area(position) {
    const screen=electron.screen
    if (position) return screen.getDisplayNearestPoint(position).workArea
    return screen.getDisplayMatching(owner.getBounds()).workArea
  }
  function gestures(win) {
    const view=win.webContents
    media=mediaSource(view)
    layout=placement({win,owner,screen:electron.screen,dismiss,preferences:()=>settings,
      working:()=>turns.size>0,onDrop:position=>update({position}),wave:()=>sync('waving'),
      pose:value=>send('pet:motion',value)})
    win.on('blur',()=>{if (overlay===win) dismiss(false)})
    view.ipc.on('pet:select',(event,command,value)=>{
      if (event.senderFrame===view.mainFrame) select(win,command,value)
    })
    view.ipc.on('pet:gesture',(event,kind)=>{
      if (win!==overlay || !current() || event.senderFrame!==view.mainFrame) return
      if (kind==='error') {
        hide()
        update({enabled:false,invalid:true})
      } else if (kind==='show') {
        owner.show(); owner.focus()
      } else if (kind==='menu') menu()
      else if (kind==='larger' || kind==='smaller') {
        const sizes=Object.keys(petSizes)
        const size=sizes[sizes.indexOf(settings.size)+(kind==='larger'?1:-1)]
        if (size) update({size})
      } else layout?.gesture(kind)
    })
  }
  async function display(valid,pack,reposition=true) {
    if (!settings.enabled) { hide(); return }
    if (overlay) {
      layout.align(reposition)
      if (pack!==undefined) showPack(pack)
      sync()
      return
    }
    if (!settings.installed) throw new Error('Companion not installed')
    if (!pack) pack=await store.read()
    if (!valid()) return
    settings.appearance=pack.appearance
    const bounds=petBounds(area(settings.position),settings.size,settings.position)
    const win=new electron.BrowserWindow({
      ...bounds, title:'Prism Dock · Companion', show:false, frame:false,
      transparent:true, backgroundColor:'#00000000', hasShadow:false, alwaysOnTop:true, skipTaskbar:true,
      resizable:false, minimizable:false, maximizable:false, fullscreenable:false, focusable:false,
      webPreferences:petSandbox(),
    })
    overlay=win
    restrictPet(win.webContents)
    win.webContents.on('render-process-gone',()=>{ if (overlay===win) { hide(); failed() } })
    win.once('closed',()=>{
      if (overlay!==win) return
      hide()
      update({enabled:false})
    })
    gestures(win)
    try {
      await win.loadFile(petPage())
      if (!valid() || overlay!==win) return
      showPack(pack)
      sync('waving')
      if (overlay===win) layout.show()
    } catch (error) {
      if (overlay===win) hide()
      throw error
    }
  }
  async function change(command) {
    return serialize(async valid=>{
      let pack
      const next={...settings}
      if (command.import) {
        if (command.from && command.from!==overlay) return
        const parent=command.from?.isVisible() ? command.from : owner
        const result=await electron.dialog.showOpenDialog(parent,{
          title:text('选择一个或多个 DSH 角色包','Choose one or more DSH packs'),
          properties:['openFile','multiSelections'],filters:[{name:'DSH / PNG',extensions:command.append?['zip','json']:['zip','json','png']}],
        })
        if (result.canceled || !valid()) return
        pack=await store.prepare(result.filePaths,command.append)
        try {
          if (!valid()) return
          const approved=await previewPet({electron,owner:parent,pack,signal:lifetime.signal,locale:locale(),scheme:scheme?.()})
          if (!approved || !valid()) return
          await store.install(pack)
        } finally { await pack.dispose?.() }
        next.installed=next.enabled=true
        next.appearance=pack.appearance
        if (next.appearance==='png' && next.mode==='roam') next.mode='fixed'
      } else Object.assign(next,command)
      if (next.enabled && !next.installed) throw new Error('Companion not installed')
      if (!valid()) return
      if (!next.enabled) hide()
      await store.save(next)
      if (!valid()) return
      settings=next
      warning=command.invalid ? text('无法读取形象，请重新导入。','Cannot read this portrait. Please import it again.') : undefined
      await display(valid,pack,!!(command.size || command.mode || ('position' in command && !command.position)))
      if (valid()) notify()
    })
  }
  function stop() {
    generation++
    lifetime?.abort()
    owner=undefined
    turns.clear()
    waiting.clear()
    hide()
    settings=warning=undefined
    return busy
  }
  return {
    start(window) {
      if (owner===window || !window || window.isDestroyed()) return
      void stop()
      owner=window
      lifetime=new AbortController()
      void serialize(async valid=>{
        const saved=await store.load()
        if (!valid()) return
        settings=saved
        await display(valid)
        if (valid()) notify()
      }).catch(()=>{
        if (owner!==window) return
        settings??={installed:false,size:'medium',paused:false,enabled:false}
        failed()
      })
    },
    stop, snapshot,
    turn(id,start,reason) {
      if (!current()) return
      waiting.delete(id)
      if (start) turns.add(id)
      else if (!turns.delete(id)) return
      sync(turns.size ? undefined : reason==='completed'?'jumping':reason==='error'?'failed':undefined)
    },
    waiting(id,paused) {
      if (!current() || !turns.has(id)) return
      if (paused) waiting.add(id)
      else waiting.delete(id)
      sync()
    },
    async action(input) {
      if (!current() || !settings) throw new Error(text('桌宠设置不可用','Companion settings unavailable'))
      const command=input?.command, value=input?.value
      if (command==='anchor') { layout?.anchor(value);return }
      if (command==='recall') { layout?.recall();return }
      let patch
      if (command==='enabled' && typeof value==='boolean') patch={enabled:value}
      if (command==='import' && (!settings.installed || (!overlay && warning))) patch={import:true}
      if (!patch) throw new Error(text('无效的桌宠设置','Invalid companion setting'))
      const active=generation
      try { await change(patch) } catch (error) {
        if (active!==generation || !current()) return
        if (patch.import) throw new Error(importError())
        failed()
        throw new Error(warning)
      }
    },
  }
}
