import { actionKeys, mediaSource, petName, petPage, petSandbox, previewPet, restrictPet } from './pet-preview.mjs'
import { menuActions } from './pet-actions.mjs'
import { modes, placement } from './pet-placement.mjs'
import { petBounds, petSizes } from './pet-store.mjs'
import { readBundledPet } from './pet-discovery.mjs'

class BundleError extends Error {}

/**
 * One account, one optional sandbox. The companion never sees the account, file
 * paths, Session ids or user input. Keep work and persistence off the chat path.
 */
export function createDesktopPet({electron,store,locale,scheme,notify,resourcesPath}) {
  const turns = new Set(), waiting = new Set()
  let settings, owner, overlay, activePack, busy = Promise.resolve(), layout, warning, media, keys=[]
  let generation = 0, lifetime
  const current = () => owner && !owner.isDestroyed()
  const text = (zh,en) => locale() === 'en' ? en : zh
  const bundleError = () => text('内置桌宠资源缺失或损坏，请修复应用后重试',
    'The built-in companion is missing or damaged. Repair the app and try again.')
  const preferences = () => activePack?.builtin ? {...settings,appearance:activePack.appearance} : settings
  const snapshot = () => {
    if (!settings) return warning ? {warning} : null
    const fallback = settings.installed && activePack?.builtin
    const notice = fallback ? text('当前形象无法读取，已使用内置桌宠','Your saved character is unavailable. Using the built-in companion.') : undefined
    return {installed:settings.installed,enabled:!!overlay,warning:warning ?? notice,mode:settings.mode ?? 'fixed'}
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
    activePack=pack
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
    overlay=media=activePack=undefined
    keys=[]
    layout?.dispose()
    layout=undefined
    if (old && !old.isDestroyed()) old.destroy()
  }
  function failed(error) {
    if (!current()) return
    warning=error instanceof BundleError ? bundleError() : text('桌宠暂不可用，请重试','Companion unavailable. Please try again.')
    notify()
  }
  const update = (command,recovery=false) => {
    const active=generation
    void change(command,recovery).catch(error=>{ if (active===generation) failed(error) })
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
    const {appearance,size,mode,paused}=preferences()
    const en=locale()==='en', theme=scheme?.()
    send('pet:panel',{...frame,en,dark:theme==='dark' || (theme!=='light' && !!electron.nativeTheme?.shouldUseDarkColors),
      name:petName(appearance,en),choices:menuActions(keys,en),portrait:appearance==='png',
      size,mode:mode ?? 'fixed',paused,warning})
  }
  // Only the currently displayed pet can edit its preferences. The settings
  // bridge accepts visibility and recovery only.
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
    const animated=preferences().appearance!=='png'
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
  const importError=()=>text('无法使用所选形象，请检查文件是否完整','Cannot use this character. Check the selected files.')
  function area(position) {
    const screen=electron.screen
    if (position) return screen.getDisplayNearestPoint(position).workArea
    return screen.getDisplayMatching(owner.getBounds()).workArea
  }
  function gestures(win) {
    const view=win.webContents
    media=mediaSource(view)
    layout=placement({win,owner,screen:electron.screen,dismiss,preferences,
      working:()=>turns.size>0,onDrop:position=>update({position}),wave:()=>sync('waving'),
      pose:value=>send('pet:motion',value)})
    win.on('blur',()=>{if (overlay===win) dismiss(false)})
    view.ipc.on('pet:select',(event,command,value)=>{
      if (event.senderFrame===view.mainFrame) select(win,command,value)
    })
    view.ipc.on('pet:gesture',(event,kind)=>{
      if (win!==overlay || !current() || event.senderFrame!==view.mainFrame) return
      if (kind==='error') {
        // Decode errors arrive after the window opens. Fall back at most once.
        const retry=!activePack?.builtin
        hide()
        update({enabled:retry},true)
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
  async function loadPack(valid,forceBuiltin=false) {
    if (settings.installed && !forceBuiltin) {
      try { return await store.read() }
      catch (error) { /* Leave the saved character intact and try the bundled data. */ }
    }
    if (!valid()) return
    if (!resourcesPath) throw new BundleError()
    try {
      const {trustedPetPacks}=await import('./pet-bundle.mjs')
      if (valid()) return await readBundledPet(resourcesPath,trustedPetPacks)
    } catch (error) { throw new BundleError('Bundled companion unavailable',{cause:error}) }
  }
  async function display(valid,pack,reposition=true) {
    if (!settings.enabled) { hide(); return }
    if (overlay) {
      if (pack!==undefined) showPack(pack)
      layout?.align(reposition)
      sync()
      return
    }
    if (!pack) pack=await loadPack(valid)
    if (!valid()) return
    if (!pack.builtin) settings.appearance=pack.appearance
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
  async function change(command,recovery=false) {
    return serialize(async valid=>{
      if (recovery && (!settings.enabled || overlay)) return
      let pack
      const next={...settings}
      if (command.import) {
        if (command.from!==overlay) return
        const parent=command.from.isVisible() ? command.from : owner
        const result=await electron.dialog.showOpenDialog(parent,{
          title:text('选择一个或多个 DSH 角色包','Choose one or more DSH packs'),
          properties:['openFile','multiSelections'],filters:[{name:'DSH / PNG',extensions:command.append?['zip','json']:['zip','json','png']}],
        })
        if (result.canceled || !valid() || command.from!==overlay) return
        pack=await store.prepare(result.filePaths,command.append,activePack)
        try {
          if (!valid() || command.from!==overlay) return
          const approved=await previewPet({electron,owner:parent,pack,signal:lifetime.signal,locale:locale(),scheme:scheme?.()})
          if (!approved || !valid() || command.from!==overlay) return
          await store.install(pack)
        } finally { await pack.dispose?.() }
        next.installed=next.enabled=true
        next.appearance=pack.appearance
        if (next.appearance==='png' && next.mode==='roam') next.mode='fixed'
      } else Object.assign(next,command)
      if (next.enabled && !overlay && !pack) pack=await loadPack(valid,recovery)
      if (!valid()) return
      if (!next.enabled) hide()
      await store.save(next)
      if (!valid()) return
      settings=next
      warning=recovery && !next.enabled ? bundleError() : undefined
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
      const active=generation
      owner=window
      lifetime=new AbortController()
      void serialize(async valid=>{
        const saved=await store.load()
        if (!valid()) return
        settings=saved
        await display(valid)
        if (valid()) notify()
      }).catch(error=>{
        if (active!==generation) return
        settings??={installed:false,size:'medium',paused:false,enabled:false}
        failed(error)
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
      if (command!=='enabled' || typeof value!=='boolean') throw new Error(text('无效的桌宠设置','Invalid companion setting'))
      const active=generation
      try { await change({enabled:value}) } catch (error) {
        if (active!==generation || !current()) return
        failed(error)
        throw new Error(warning)
      }
    },
  }
}
