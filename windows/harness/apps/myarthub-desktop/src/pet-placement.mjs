import { petBounds, petSizes } from './pet-store.mjs'
import { petMotion } from './pet-motion.mjs'

export const modes=['fixed','roam','composer']

/** Convert just a visible card rect from CSS pixels to Electron screen DIPs.
 * A stale or invalid anchor must not become a desktop overlay. */
export function dockBounds(content,anchor,size) {
  if (!anchor || !Object.hasOwn(petSizes,size)) return
  const {x,y,width,height,viewWidth,viewHeight}=anchor
  if (![x,y,width,height,viewWidth,viewHeight].every(n=>Number.isFinite(n) && n>=0 && n<100000) ||
      width<64 || height<12 || x+width>viewWidth || y+height>viewHeight) return
  const sx=content.width/viewWidth, sy=content.height/viewHeight
  if (Math.min(sx,sy)<.2 || Math.max(sx,sy)>5) return
  const side=Math.floor(Math.min(petSizes[size],width*sx,y*sy))
  if (side<48) return
  const margin=Math.min(32,(width*sx-side)/2)
  return {x:content.x+Math.round((x+width)*sx-side-margin),
    y:content.y+Math.round(y*sy-side),width:side,height:side}
}

// Expand the same transparent window toward the side with the most space.
// Coordinates of the original pet stay fixed, even on negative-origin screens.
export function panelBounds(work,pet,portrait=false) {
  const limit=(value,min,max)=>Math.max(min,Math.min(value,max))
  const width=Math.min(312,work.width), height=Math.min(portrait?256:348,work.height)
  const gap=8
  const right=work.x+work.width, bottom=work.y+work.height
  const leftRoom=pet.x-work.x, rightRoom=right-pet.x-pet.width
  const side=leftRoom>rightRoom?-1:1
  const above=pet.y-work.y>bottom-pet.y-pet.height
  const vertical=Math.max(leftRoom,rightRoom)<width+gap
  const wantedX=vertical?pet.x+(pet.width-width)/2:side<0?pet.x-width-gap:pet.x+pet.width+gap
  const wantedY=vertical?(above?pet.y-height-gap:pet.y+pet.height+gap):pet.y+(pet.height-height)/2
  const x=limit(Math.round(wantedX),work.x,right-width)
  const y=limit(Math.round(wantedY),work.y,bottom-height)
  const start=Math.min(x,pet.x), top=Math.min(y,pet.y)
  return {
    bounds:{x:start,y:top,width:Math.max(x+width,pet.x+pet.width)-start,
      height:Math.max(y+height,pet.y+pet.height)-top},
    panel:{x:x-start,y:y-top,width,height},
    canvas:{x:pet.x-start,y:pet.y-top,width:pet.width,height:pet.height},
  }
}

export function placement({win,owner,screen,preferences,working,onDrop,wave,pose,dismiss}) {
  let anchor, drag, folded, reduced=true, ready=false
  const active=()=>ready && !win.isDestroyed() && !owner.isDestroyed()
  const area=point=>point ? screen.getDisplayNearestPoint(point).workArea :
    screen.getDisplayMatching(owner.getBounds()).workArea
  const motion=petMotion({
    bounds:()=>win.getBounds(),
    area:()=>screen.getDisplayMatching(win.getBounds()).workArea,
    move:point=>{ if (active()) win.setPosition(point.x,point.y) },pose,
  })
  function activity() {
    const settings=preferences()
    if (active() && !folded && settings.mode==='roam' && settings.appearance!=='png' &&
        !reduced && !working() && !settings.paused) motion.start()
    else motion.stop()
  }
  function dock() {
    if (folded || !active() || preferences().mode!=='composer') return
    const target=owner.isFocused() && !owner.isMinimized() && owner.isVisible() &&
      dockBounds(owner.getContentBounds(),anchor,preferences().size)
    if (!target) { win.hide();return }
    win.setBounds(target)
    if (!win.isVisible()) win.showInactive()
  }
  function align(reset=true) {
    if (!active() || folded) return
    const {position,size,mode}=preferences()
    if (mode==='composer') dock()
    else {
      anchor=undefined
      if (reset || !win.isVisible?.()) win.setBounds(petBounds(area(position),size,position))
      if (!win.isVisible?.()) win.showInactive()
    }
    activity()
  }
  const realign=()=>{ if (folded) dismiss(false);align() }
  function openPanel() {
    if (!active() || folded) return
    drag=undefined
    folded=win.getBounds()
    motion.stop()
    const work=screen.getDisplayMatching(folded).workArea
    // A display may have disappeared before its metrics event reaches us.
    // Never create a transparent window spanning the gap to a lost display.
    if (folded.x+folded.width<=work.x || folded.x>=work.x+work.width ||
        folded.y+folded.height<=work.y || folded.y>=work.y+work.height) {
      folded=petBounds(work,preferences().size,folded)
    }
    const {bounds,canvas,panel}=panelBounds(work,folded,preferences().appearance==='png')
    win.setBounds(bounds)
    win.setFocusable(true)
    win.focus()
    return {canvas,panel}
  }
  function closePanel(refocus) {
    if (!folded || !active()) return
    const restore=folded
    folded=undefined
    win.setBounds(restore)
    win.setFocusable(false)
    if (preferences().mode==='composer') {
      if (refocus && !owner.isMinimized()) owner.focus()
      dock()
    }
    activity()
  }
  function recall() {
    if (!active() || folded || preferences().mode==='composer') return
    motion.stop()
    win.setBounds(petBounds(area(),preferences().size))
    win.showInactive()
    activity()
  }

  const ownerEvents=['move','resize','focus','blur','hide','show','minimize','restore']
  const screenEvents=['display-removed','display-metrics-changed']
  for (const type of ownerEvents) owner.on?.(type,dock)
  for (const type of screenEvents) screen.on(type,realign)

  function gesture(kind) {
    if (kind==='reduce' || kind==='normal') { reduced=kind==='reduce';activity();return }
    if (!active() || folded) return
    if (kind==='start') {
      const at=screen.getCursorScreenPoint()
      drag={at,from:win.getBounds()}
      motion.grab(at)
    } else if (drag && kind==='move') {
      const p=screen.getCursorScreenPoint()
      const dx=p.x-drag.at.x, dy=p.y-drag.at.y
      if (!drag.moved && Math.hypot(dx,dy)<3) return
      drag.moved=true
      win.setBounds(petBounds(area(p),preferences().size,{x:drag.from.x+dx,y:drag.from.y+dy}))
      motion.drag(p)
    } else if (drag && kind==='end') {
      if (!drag.moved) wave()
      else if (preferences().mode==='composer') dock()
      else {
        const {x,y}=win.getBounds()
        onDrop({x,y})
      }
      drag=undefined
      motion.release()
    }
  }
  return {
    show(){ready=true;align()},
    align,gesture,activity,openPanel,closePanel,recall,
    get expanded(){return !!folded},
    anchor(rect){if (!folded && preferences().mode==='composer') {anchor=rect;dock()}},
    dispose(){
      ready=false
      motion.stop()
      for (const type of ownerEvents) owner.off?.(type,dock)
      for (const type of screenEvents) screen.off(type,realign)
    },
  }
}
