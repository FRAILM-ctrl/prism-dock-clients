// A local popover inside the companion's own transparent window. No separate
// application page, HTML from the pack, native paths or workspace bridge.
module.exports = function installPanel(ipc,canvas) {
  const panel=document.getElementById('pet-panel')
  const send=(command,value)=>ipc.send('pet:select',command,value)
  const box=(node,rect)=>{
    Object.assign(node.style,{left:rect.x+'px',top:rect.y+'px',width:rect.width+'px',height:rect.height+'px'})
  }
  const el=(tag,className,label)=>{
    const node=document.createElement(tag)
    if (className) node.className=className
    if (label) node.textContent=label
    return node
  }
  const button=(label,onClick,style='')=>{
    const control=el('button',style,label)
    control.type='button'
    control.addEventListener('click',onClick)
    return control
  }
  const row=(...nodes)=>{
    const line=el('div','line')
    line.append(...nodes)
    return line
  }
  const group=(label,options,selected,command)=>{
    const list=el('div','segments')
    list.setAttribute('role','group')
    list.setAttribute('aria-label',label)
    for (const [key,title] of options) {
      const item=button(title,()=>send(command,key))
      item.setAttribute('aria-pressed',String(key===selected))
      list.append(item)
    }
    return list
  }
  let back
  function render(data) {
    const {en,portrait,choices}=data
    const t=(zh,english)=>en?english:zh
    const close=button('×',()=>send('close'),'plain close')
    close.setAttribute('aria-label',t('收起','Dismiss'))
    const title=el('strong','title',data.name)
    const bar=row(title,close)
    const actions=button(t('播放动作','Actions'),list,'play')
    actions.append(el('span','count',String(choices.length)),el('span','arrow','›'))
    actions.disabled=data.paused
    const modes=[['fixed',t('桌面固定','Fixed')],['composer',t('停靠输入框','Composer')]]
    if (!portrait) modes.splice(1,0,['roam',t('自由漫游','Roam')])
    const sizes=[['small',t('小','S')],['medium',t('中','M')],['large',t('大','L')]]
    const size=row(el('span','label',t('大小','Size')),group(t('大小','Size'),sizes,data.size,'size'))
    if (data.mode!=='composer') size.append(button(t('重置位置','Reset position'),()=>send('reset'),'plain'))
    const paused=button(t('暂停动画','Pause'),()=>send('paused',!data.paused),'pause')
    paused.setAttribute('role','switch')
    paused.setAttribute('aria-checked',String(data.paused))
    paused.append(el('span','switch'))
    const imports=row()
    if (!portrait) imports.append(button(t('合并动作','Merge actions'),()=>send('append')))
    imports.append(button(t('更换形象','Change character'),()=>send('import')))
    const bottom=row(button(t('返回工作台','Show Prism Dock'),()=>send('show'),'plain'),
      button(t('关闭桌宠','Turn off'),()=>send('off'),'plain off'))
    bottom.classList.add('bottom')
    function home(){
      back=undefined
      panel.replaceChildren(bar)
      if (data.warning) panel.append(el('p','notice',data.warning))
      if (!portrait) panel.append(row(actions,paused))
      panel.append(group(t('位置','Placement'),modes,data.mode,'mode'),size,imports,bottom)
      panel.scrollTop=0
    }
    function list(){
      back=()=>{home();actions.focus()}
      const search=el('input')
      search.type='search'
      search.placeholder=t('搜索动作','Search actions')
      search.setAttribute('aria-label',search.placeholder)
      const results=el('div','choices')
      const fill=()=>{
        const q=search.value.trim().toLowerCase()
        results.replaceChildren()
        for (const {key,label} of choices) {
          if (q && !label.toLowerCase().includes(q) && !key.toLowerCase().includes(q)) continue
          const item=button(label,()=>send('play',key))
          item.title=label
          results.append(item)
        }
        if (!results.childElementCount) results.append(el('p',null,t('没有匹配的动作','No matches')))
        results.scrollTop=0
      }
      search.addEventListener('input',fill)
      search.addEventListener('keydown',event=>{
        if (event.key==='Enter' && !event.isComposing) results.querySelector('button')?.click()
      })
      panel.replaceChildren(row(button('‹ '+t('返回','Back'),back,'plain'),el('strong',null,t('播放动作','Actions')),close),search,results)
      panel.scrollTop=0
      fill()
      search.focus()
    }
    home()
  }
  ipc.on('pet:panel',(_event,data)=>{
    panel.hidden=!data
    document.body.classList.toggle('with-panel',!!data)
    if (!data) {
      panel.replaceChildren()
      canvas.removeAttribute('style')
      back=undefined
      return
    }
    panel.classList.toggle('dark',data.dark)
    panel.classList.toggle('portrait',data.portrait)
    panel.setAttribute('aria-label',data.en?'Companion controls':'桌宠控制')
    document.documentElement.lang=data.en?'en':'zh-CN'
    box(panel,data.panel)
    box(canvas,data.canvas)
    render(data)
    panel.focus({preventScroll:true})
  })
  document.addEventListener('pointerdown',event=>{
    if (!panel.hidden && !panel.contains(event.target)) {
      event.stopPropagation()
      send('close')
    }
  },true)
  document.addEventListener('keydown',event=>{
    if (panel.hidden || event.isComposing) return
    if (event.key==='Escape') {
      event.preventDefault()
      if (back) back()
      else send('close')
    }
    if (event.key==='Tab') {
      const items=panel.querySelectorAll('button:not(:disabled), input')
      const first=items[0], last=items[items.length-1]
      if (event.shiftKey && (document.activeElement===first || document.activeElement===panel)) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement===last) {
        event.preventDefault()
        first.focus()
      }
    }
  })
  return ()=>!panel.hidden
}
