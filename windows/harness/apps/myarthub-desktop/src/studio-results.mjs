import { createElement as h, useEffect, useRef, useState } from 'react'
import { describeOptions } from './studio-options.mjs'

const states = {
  sending:'正在提交', pending:'待查询', unknown:'结果未确认', partial:'部分已保存', failed:'生成失败', done:'已保存',
}
const ready = row => row.status === 'done' || row.status === 'partial'
const label = row => row.kind === 'image' ? '图像' : '视频'
const date = at => new Date(at).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})

function Asset({ id, index, kind, call, small = false }) {
  const [url, setUrl] = useState('')
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let active = true, link
    const operation = small ? 'thumbnail' : 'preview'
    call({ operation, id, index }).then(({data, mime}) => {
      if (!active) return
      link = URL.createObjectURL(new Blob([data], { type:mime }))
      setUrl(link)
    }).catch(() => { if (active) setFailed(true) })
    return () => { active = false; if (link) URL.revokeObjectURL(link) }
  }, [call, id, index, small])
  if (failed) return h('small', null, small ? '图像' : '无法预览，可另存后用本机软件打开。')
  if (!url) return h('span', { className:'pd-wait', role:'status' }, small ? '…' : '正在读取素材…')
  const props = { src:url, onError:() => setFailed(true) }
  return kind === 'video'
    ? h('video', { ...props, controls:true, playsInline:true, preload:'metadata', 'aria-label':'生成的视频' })
    : h('img', { ...props, alt:'第 ' + (index+1) + ' 张图像' })
}

function Gallery({row, call, save, saving, useReference, preview, closePreview}) {
  const [index, setIndex] = useState(0)
  const count = row.assets?.length ?? 1
  const image = row.kind === 'image'
  const dialog = useRef()
  useEffect(() => {
    const node = dialog.current
    if (!node || !preview) return
    node.showModal()
    return () => node.close()
  }, [preview])
  function move(by) { setIndex(i => (i + count + by) % count) }
  const asset = () => h(Asset,{ key:index, id:row.id, index, kind:row.kind, call })
  const download = () => h('button',{type:'button',disabled:saving,onClick:() => save(index)}, saving ? '正在另存…' : '另存为')
  return h('div',{className:'pd-gallery'},
    h('div',{className:'pd-preview'}, preview ? null : asset()),
    h('div',{className:'pd-row'},
      count > 1 && h('div',{className:'pd-strip','aria-label':'选择生成结果'},...row.assets.map((_,n) =>
        h('button',{type:'button', key:n,'aria-label':'第 '+(n+1)+' 张','aria-pressed':index===n,onClick:()=>setIndex(n)},
          h(Asset,{id:row.id,index:n,kind:'image',call,small:true})))),
      h('div',{className:'pd-buttons'},
        image && useReference && h('button',{type:'button',onClick:()=>useReference(row,index)},'用作参考图'),
        h('button',{type:'button',onClick:()=>closePreview(true)},'放大查看'),download())),
    preview && h('dialog',{ref:dialog, className:'pd-focus','aria-label':'素材预览',onCancel:()=>closePreview(false),
      onKeyDown:e=>{
        if (count===1) return
        if (e.key==='ArrowLeft') move(-1)
        if (e.key==='ArrowRight') move(1)
      }},
      h('div',{className:'pd-row'},
        h('strong',null,label(row)+'预览'+(count>1?'  '+(index+1)+' / '+count:'')),
        h('div',{className:'pd-buttons'},
          count>1 && h('button',{type:'button',onClick:()=>move(-1)},'上一张'),
          count>1 && h('button',{type:'button',onClick:()=>move(1)},'下一张'),
          download(),h('button',{type:'button',onClick:()=>closePreview(false)},'关闭'))),
      h('div',{className:'pd-full'},asset())))
}

// One visible receipt at a time can follow an already accepted task. No timer creates a new job.
function Task({ row, checking, check, following, follow }) {
  const hasProgress = Number.isFinite(row.progress) && row.progress >= 0 && row.progress <= 100
  return h('div',{className:'pd-task'},
    h('div',{className:'pd-row'},
      h('span',null,hasProgress ? '生成进度 '+row.progress+'%' : '等待站点返回进度'),
      row.checkedAt && h('small',null,'更新于 '+date(row.checkedAt))),
    h('progress',{max:100,value:hasProgress ? row.progress : undefined,'aria-label':'视频生成进度'}),
    h('div',{className:'pd-row'},
      h('small',{className:'pd-task-id'},'任务号 '+row.task),
      h('div',{className:'pd-buttons'},
        h('button',{type:'button',onClick:follow,'aria-pressed':following}, following ? '停止跟踪' : '跟踪进度'),
        h('button',{type:'button',disabled:checking,onClick:check},checking ? '查询中…' : '查询进度'))),
    h('small',null,following ? '每 15 秒查一次原任务，最多 10 次。离开页面即停。' : '查询不会重新生成。可关闭页面，稍后在素材库查询。'))
}

function Receipt({row,call,expanded,toggle,report,edit,useReference,following,follow}) {
  const lock = useRef(false)
  const [action,setAction] = useState('')
  const [preview,setPreview] = useState(false)
  const pending = row.status === 'pending' && !!row.task
  const available = ready(row)
  const thumbnail = available && row.kind === 'image' && !expanded
  const run = async input => {
    if (lock.current) return
    lock.current = true
    setAction(input.operation)
    try {
      const result = await call({ ...input, id:row.id })
      if (result.saved) report('文件已另存。')
      if (result.status === 'done' || result.status === 'partial') {
        report('结果已保存到本机素材库。')
        if (!expanded) toggle()
      }
      if (result.status === 'failed') report('站点报告任务失败，未重新提交。')
      return result
    } catch (e) { report(e.message) }
    finally { lock.current = false; setAction('') }
  }
  const check = () => run({operation:'check'})
  const latest = useRef()
  useEffect(() => { latest.current = { check, follow, report } })
  useEffect(() => {
    if (!following || !pending) return
    let active = true, count = 0, timer
    const stop = () => {
      if (!active) return
      active = false
      clearTimeout(timer)
      latest.current.follow(false)
    }
    function visibility() { if (document.hidden) stop() }
    async function next() {
      if (!active || document.hidden) return stop()
      const result = await latest.current.check()
      if (!active) return
      if (result?.status !== 'pending') return stop()
      if (++count >= 10) {
        latest.current.report('已暂停跟踪，可继续查询原任务。')
        return stop()
      }
      timer = setTimeout(next,15000)
    }
    timer = setTimeout(next,15000)
    document.addEventListener('visibilitychange',visibility)
    return () => { active = false; clearTimeout(timer); document.removeEventListener('visibilitychange',visibility) }
  }, [pending,following])
  return h('article',{className:'pd-item','data-status':row.status},
    h('div',{className:'pd-summary'},
      thumbnail && h('button',{className:'pd-mini',type:'button',onClick:toggle,'aria-label':'打开图像预览'},
        h(Asset,{id:row.id,index:0,kind:'image',call,small:true})),
      h('div',{className:'pd-meta'},
        h('div',{className:'pd-line'},h('span',{className:'pd-state'},states[row.status] ?? '未确认'),
          h('small',null,date(row.time)), h('small',null,row.usedReference?'参考图创作':label(row))),
        h('strong',{title:row.model},row.model),
        row.options && h('small',null,describeOptions(row.options))),
      available && h('button',{type:'button','aria-expanded':expanded,onClick:toggle},
        expanded ? '收起' : '预览')),
    expanded && available && h(Gallery,{row,call,saving:action==='save',save:index=>run({operation:'save',index}),
      preview,closePreview:setPreview,useReference}),
    pending && h(Task,{row,checking:action==='check',check,following,follow:()=>follow(!following)}),
    row.status==='partial' && h('p',null,'已保留 '+row.assets.length+' 张有效图片，未自动补发。请先核对任务或账单。'),
    row.status==='unknown' && h('p',null,'未确认生成结果，请先在站点核对任务或账单，避免重复生成。'),
    h('div',{className:'pd-foot'},
      h('p',{className:'pd-description',title:row.prompt},row.prompt),
      h('button',{type:'button',className:'pd-link',onClick:()=>edit(row)},'复用参数')))
}

/** @param {object} props Read-only local receipts and explicit user actions.
 * @returns {object} A filtered, progressively revealed collection without background media downloads.
 */
export function Results({ rows, kind, call, edit, useReference, report, opened, setOpened, loading }) {
  const library = kind === 'library'
  const [filter,setFilter] = useState('all')
  const [search,setSearch] = useState('')
  const [following,setFollowing] = useState('')
  const [limit,setLimit] = useState(8)
  const term = search.trim().toLowerCase()
  const filtered = rows.filter(row => {
    if (!library && row.kind !== kind) return false
    if (filter === 'pending' && row.status !== 'pending') return false
    if (filter !== 'all' && filter !== 'pending' && row.kind !== filter) return false
    return !term || [row.model,row.prompt,row.task].some(s => typeof s==='string' && s.toLowerCase().includes(term))
  })
  const list = filtered.slice(0,limit)
  function reset() { setLimit(8); setFollowing('') }
  return h('div',{className:'pd-results'},
    h('div',{className:'pd-row pd-results-head'},
      h('h2',null,library?'本机素材':'最近创作',h('span',null,filtered.length)),
      library && h('div',{className:'pd-filters'},...Object.entries({all:'全部', image:'图像',video:'视频',pending:'待查询'}).map(([id,name]) =>
        h('button',{key:id,type:'button','aria-pressed':filter===id,onClick:()=>{reset();setFilter(id)}},name))),
      library && h('input',{type:'search','aria-label':'搜索素材',placeholder:'搜索描述、模型或任务号',value:search,
        onChange:e=>{reset();setSearch(e.target.value)}})),
    !list.length && h('div',{className:'pd-empty'},
      h('div',{className:'pd-art','aria-hidden':true},h('i'),h('i'),h('i')),
      h('strong',null,loading?'正在读取本机素材…':(search||filter!=='all'?'没有匹配的素材':'还没有创作记录')),
      !loading && h('small',null,library?'已保存的图像和视频只从本机读取。':'作品会保存在本机，可以预览、另存或复用参数。')),
    ...list.map(row=>h(Receipt,{key:row.id,row,call,edit,useReference,report,
      following:following===row.id,follow:on=>setFollowing(on ? row.id : ''),
      expanded:opened===row.id,toggle:()=>setOpened(opened===row.id?'':row.id)})),
    filtered.length > limit && h('button',{type:'button',className:'pd-more',onClick:()=>setLimit(n=>n+8)},'显示更多'))
}
