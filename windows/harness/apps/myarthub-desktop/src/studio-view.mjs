import { createElement as h, useEffect, useState, useRef } from 'react'

import { alignedSize, describeOptions, referenceBytes, validCustomSize } from './studio-options.mjs'
import { createStudioDrafts, fromReceipt, settingsFor, withSettings } from './studio-drafts.mjs'
import { Results } from './studio-results.mjs'

const labels = { image: '图像', video: '视频', library: '素材库' }
const icons = {
  image:'M3 5h18v14H3z M3 16l5-5 5 5 3-3 5 5 M15 8h.1',
  video:'M3 5h18v14H3z M10 9l5 3-5 3z',
  library:'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
}
export function StudioIcon({ kind }) {
  return h('svg',{className:'mah-nav-icon', viewBox:'0 0 24 24',width:16,height:16,fill:'none',stroke:'currentColor',strokeWidth:1.6,strokeLinejoin:'round',strokeLinecap:'round','aria-hidden':true},h('path',{d:icons[kind]}))
}

const sizeLabel = value => value.replace('x', ' × ')
function aspect(size) {
  const [width,height] = size.split('x').map(Number)
  const gcd = (a,b) => b ? gcd(b,a%b) : a
  if (width * 9 === height * 21) return '21:9'
  const divisor = gcd(width,height)
  return `${width/divisor}:${height/divisor}`
}
function RatioIcon({value}) {
  if (!value.includes(':')) return null
  const [width,height] = value.split(':').map(Number)
  const scale = 18 / Math.max(width,height)
  return h('i',{'aria-hidden':true,style:{width:width*scale,height:height*scale}})
}
function Choice({name,label,values,value,onChange,format=String,ratios=false}) {
  return h('div',{className:'pd-field',role:'group','aria-label':label},
    h('span',{className:'pd-label'},label),
    h('div',{id:'pd-'+name,className:'pd-choices'+(ratios?' pd-ratios':'')},...values.map(v=>
      h('button',{key:v,type:'button',value:v,'aria-pressed':v===value,onClick:()=>onChange(v)},
        ratios?h(RatioIcon,{value:v}):null,format(v)))))
}
function Sizes({rule,value,change,custom,invalid}) {
  const ratios = [...new Set(rule.options.map(aspect))]
  const current = custom ? '自定义' : aspect(value)
  const presets = rule.options.filter(size=>aspect(size)===current)
  const [width,height] = value.split('x')
  const suggested = invalid && alignedSize(value)
  const input = (label,number,update) => h('input',{type:'number',min:16,max:3840,step:16,required:true,
    'aria-label':label,'aria-invalid':invalid,value:number,onChange:e=>change(update(e.target.value))})
  return h('div',{className:'pd-sizes'},
    h(Choice,{name:'aspect',label:'画面比例',values:rule.custom?[...ratios,'自定义']:ratios,ratios:true,value:current,onChange:v=>{
      if (v!==current) change(v==='自定义' ? value : rule.options.find(size=>aspect(size)===v), v==='自定义')
    }}),
    h('div',{className:'pd-field'},h('span',{className:'pd-label'},'尺寸 · 像素'),
      custom ? h('div',{className:'pd-pixels'},input('宽度',width,w=>w+'x'+height),'×',input('高度',height,h=>width+'x'+h)) :
      h('select',{id:'pd-size','aria-label':'尺寸',value,onChange:e=>change(e.target.value),disabled:presets.length===1},
        ...presets.map(s=>h('option',{key:s,value:s},sizeLabel(s))))),
    custom && h('small',{className:'pd-help',role:invalid?'alert':undefined},
      (invalid?'尺寸无效。':'')+'宽高需为 16 的倍数，最长边 ≤ 3840，长宽比 ≤ 3:1，总像素 655360 至 8294400。',
      suggested && h('button',{type:'button',className:'pd-link',onClick:()=>change(suggested)},'改为 '+sizeLabel(suggested))))
}
function Parameters({fields,options,settings,custom,invalid}) {
  const change = key=>(v,nextCustom=custom)=>settings({options:{...options,[key]:v},custom:nextCustom})
  const choice = (name,label,format,ratios=false)=>h(Choice,{name,label,values:fields[name].options,value:options[name],onChange:change(name),format,ratios})
  const durationKey = fields.duration ? 'duration' : 'seconds'
  const times = fields[durationKey]?.options
  return h('div',{className:'pd-params'},
    fields.size && h(Sizes,{rule:fields.size,value:options.size,change:change('size'),custom,invalid}),
    fields.ratio && choice('ratio','画面比例',v=>/^(auto|adaptive)$/i.test(v)?'自动':v,true),
    h('div',{className:'pd-pair'},
      fields.quality && choice('quality','图像质量',v=>({low:'低',medium:'中',high:'高'})[v]??'自动'),
      fields.n && choice('n','生成数量',v=>v+' 张'),
      fields.resolution && (fields.resolution.options.length>1 ? choice('resolution','分辨率') :
        h('div',{className:'pd-field'},h('span',{className:'pd-label'},'分辨率'),h('span',{className:'pd-fixed',id:'pd-resolution'},options.resolution,' · 此模型固定'))),
      times && h('div',{className:'pd-field'},h('label',{htmlFor:'pd-duration'},'视频时长'),
        h('div',{className:'pd-duration'},
          times.length>1 && h('input',{type:'range',min:0,max:times.length-1,step:1,'aria-label':'调整时长','aria-valuetext':options[durationKey]+' 秒',
            value:times.indexOf(options[durationKey]),onChange:e=>change(durationKey)(times[e.target.value])}),
          h('select',{id:'pd-duration',value:options[durationKey],onChange:e=>change(durationKey)(times[e.target.selectedIndex])},
            ...times.map(v=>h('option',{key:v,value:v},v+' 秒')))))),
    !Object.keys(fields).length && h('small',null,'此线路未声明可调参数，将使用模型设置。'))
}

function Reference({ image, pick, remove, busy }) {
  const input = useRef()
  return h('div',{className:'pd-field'},
    h('div',{className:'pd-row'},h('span',{className:'pd-label'},'参考图'),h('small',null,'可选 · 本机处理')),
    h('input',{hidden:true, ref:input,type:'file',accept:'image/png,image/jpeg,image/webp','aria-label':'选择参考图',
      onChange:e=>{const files=Array.from(e.target.files);e.target.value='';if(files.length)pick(files)}}),
    image ? h('div',{className:'pd-ref'},
      h('img',{src:image.thumb,alt:'所选参考图'}),
      h('div',{className:'pd-meta'},h('strong',null,image.width+' × '+image.height),h('small',null,'确认后上传 PNG')),
      h('div',{className:'pd-buttons'},
        h('button',{type:'button',onClick:()=>input.current.click()},'更换'),
        h('button',{type:'button',onClick:remove},'移除'))) :
      h('button',{type:'button',className:'pd-drop',onClick:()=>input.current.click()},
        h('span',null,busy ? '正在读取图片…' : '＋ 选择、拖入或粘贴图片'),
        h('small',null,'PNG / JPG / WebP · ≤ 12 MiB')))
}

function useStudioModels(call, kind, revision, report) {
  const [models,setModels] = useState([])
  const [loading,setLoading] = useState(kind !== 'library')
  const [request,setRequest] = useState(0)
  const refresh = useRef(false)
  useEffect(()=>{
    if (!call || kind==='library') return
    let active = true
    const manual = refresh.current
    refresh.current = false
    setLoading(true)
    call({operation:'models',refresh:manual}).then(data=>{
      if (active) setModels(data[kind] ?? [])
    }).catch(()=>{
      if (active) report('未能更新模型列表，请检查连接后再试。')
    }).finally(()=>{if(active)setLoading(false)})
    return ()=>{active=false}
  },[call,kind,revision,report,request])
  return {models,loading,reload:()=>{refresh.current=true;setRequest(n=>n+1)}}
}

/** @param {object} props Current panel, account-local drafts and native operations.
 * @returns {object} An editor with a local gallery. Changes never send a paid request.
 */
export function Studio({ kind, call, revision, catalogRevision, close, open, drafts }) {
  const library = kind === 'library'
  const [store] = useState(() => drafts ?? createStudioDrafts())
  const [draft,setDraft] = useState(()=>store.read(kind))
  const [rows,setRows] = useState([]), [opened,setOpened] = useState('')
  const [busy,setBusy] = useState(''), [notice,setNotice] = useState('')
  const [reading,setReading] = useState(true)
  const {models,loading,reload} = useStudioModels(call, kind, catalogRevision, setNotice)
  const lock = useRef(false), frame = useRef(), promptInput = useRef()
  const mounted = useRef(false)
  const [drag,setDrag] = useState(false)
  const model = draft.model || models[0]?.id || ''
  const selected = models.find(row=>row.id===model)
  const {custom,options} = settingsFor(draft, selected)
  const prompt = draft.prompt
  const invalid = custom && !validCustomSize(options.size)
  const mismatch = !!draft.reference && !selected?.edit
  const missing = !!draft.model && !selected && !loading
  const available = !!selected && !!prompt.trim() && !busy && !loading && !invalid && !mismatch && !draft.needsReference
  const summary = !invalid && selected && describeOptions(options)
  function commit(next) {
    store.write(kind,next)
    setDraft(next)
  }
  function update(patch) { commit({...draft,model,...patch}) }
  function settings(patch) { commit(withSettings(draft,model,{options,custom,...patch})) }
  function choose(id) {
    update({model:id,copied:false})
    setNotice('')
  }
  useEffect(()=>{mounted.current=true;return ()=>{mounted.current=false}},[])
  useEffect(()=>{
    if (!call) return
    let active=true
    call({operation:'library'}).then(list=>{if(active)setRows(list)})
      .catch(()=>{if(active)setNotice('未能读取本机素材。')})
      .finally(()=>{if(active)setReading(false)})
    return ()=>{active=false}
  },[call,revision])
  function release(value) {
    if (value) void call({operation:'release-reference',key:value.key}).catch(()=>{})
  }
  function remove() {
    release(draft.reference)
    update({reference:undefined,needsReference:false})
  }
  function goToEdit(next, target) {
    if (target !== kind) {
      store.write(target,next)
      open(target)
      return
    }
    commit(next)
    frame.current.scrollTop = 0
    promptInput.current?.focus()
  }
  function edit(row) {
    if (lock.current) return
    const previous = store.read(row.kind)
    release(previous.reference)
    setNotice('')
    goToEdit(fromReceipt(previous,row),row.kind)
  }
  async function act(operation,work) {
    if (!call || lock.current) return
    lock.current=true
    setBusy(operation)
    setNotice('')
    try {
      await work()
    } catch(e) {
      if (mounted.current) setNotice(e.message || '未能完成操作。')
    } finally {
      lock.current=false
      if (mounted.current) setBusy('')
    }
  }
  function receive(files) {
    if (!selected?.edit) { setNotice('当前模型不支持参考图。');return }
    const [file] = files
    if (files.length!==1 || !file || !file.size || file.size>referenceBytes) {
      setNotice('请选择一张不超过 12 MiB 的参考图。')
      return
    }
    void act('reference',async()=>{
      const data = new Uint8Array(await file.arrayBuffer())
      if (!mounted.current) return
      const reference = await call({operation:'reference',data})
      if (mounted.current) update({reference,needsReference:false})
      else release(reference)
    })
  }
  function reuseImage(row,index) {
    void act('reference',async()=>{
      const eligible = (await call({operation:'models'})).image.filter(m=>m.edit)
      if (!eligible.length) throw new Error('当前账号没有可用的参考图模型。')
      const target = store.read('image')
      const compatible = eligible.find(m=>m.id===(target.model||row.model)) ?? eligible[0]
      if (!mounted.current) return
      const reference = await call({operation:'use-reference',id:row.id,index})
      if (mounted.current) goToEdit({...target,model:compatible.id,reference,needsReference:false,copied:false},'image')
      else release(reference)
    })
  }
  function generate(e) {
    e.preventDefault()
    if (!available) return
    void act('generate',async()=>{
      const input = {operation:'generate',kind,model,prompt,options}
      if (draft.reference) input.reference = draft.reference.key
      const result = await call(input)
      if (!mounted.current || result.status==='cancelled') return
      if (['done','partial'].includes(result.status)) setOpened(result.id)
      setNotice(({done:'已保存到本机素材库。',partial:'仅保存了部分结果，请先核对账单，未重新提交。',
        pending:'任务已记录，点击「查询进度」或选择跟踪。',failed:'站点报告生成失败，未重新提交。'})[result.status] || '')
    })
  }
  function drop(e) {
    e.preventDefault()
    e.stopPropagation()
    setDrag(false)
    if (!busy) receive(Array.from(e.dataTransfer.files))
  }
  const attach = kind==='image' && selected?.edit
  const placeholder = kind==='image' ? '描述主体、光线、构图，或说明要怎样修改参考图…' : '描述场景、主体动作、镜头运动与节奏…'
  return h('section',{ref:frame,className:'pd-studio','aria-label':labels[kind]},h('div',{className:'pd-frame'},
    h('header',{className:'pd-heading'},
      h('h1',null,h(StudioIcon,{kind}),labels[kind]),
      h('div',{className:'pd-buttons'},
        open && Object.keys(labels).filter(k=>k!==kind).map(k=>h('button',{key:k,type:'button',className:'pd-nav',onClick:()=>open(k)},
          h(StudioIcon,{kind:k}),labels[k])),
        h('button',{className:'pd-subtle',type:'button',onClick:close},'返回对话'))),
    notice && h('div',{role:'status',className:'pd-notice'},h('span',null,notice),
      h('button',{type:'button','aria-label':'关闭提示',onClick:()=>setNotice('')},'×')),
    h('div',{className:library?'pd-library':'pd-grid'},
      !library && h('form',{className:'pd-compose','data-drag':drag,onSubmit:generate,
        onPaste:e=>{if(e.clipboardData.files.length){e.preventDefault();receive(Array.from(e.clipboardData.files))}},
        onDragOver:e=>{if(e.dataTransfer.types.includes('Files')){e.preventDefault();setDrag(true)}},
        onDragLeave:e=>{if(!e.currentTarget.contains(e.relatedTarget)) setDrag(false)},onDrop:drop},
        h('fieldset',{disabled:!!busy},
          h('div',{className:'pd-field'},
            h('div',{className:'pd-row'},h('label',{htmlFor:'pd-model'},'生成模型'),
              h('button',{type:'button',className:'pd-link',disabled:loading,onClick:()=>{setNotice('');reload()}},loading?'读取中…':'刷新列表')),
            h('select',{id:'pd-model',value:selected?model:'',title:model,disabled:loading||!models.length,onChange:e=>choose(e.target.value)},
              h('option',{value:'',disabled:true},loading?'正在读取模型…':'选择'+labels[kind]+'模型'),
              ...models.map(row=>h('option',{key:row.id,value:row.id},row.id))),
            !loading&&!models.length && h('p',null,'当前站点没有返回可用的'+labels[kind]+'生成模型，请检查账号权限。'),
            missing && h('small',{role:'alert'},'原模型当前不可用，请重新选择。'),
            draft.copied && selected && h('small',null,'已填入描述和仍可用的参数，请核对后再生成。')),
          h('div',{className:'pd-field'},
            h('div',{className:'pd-row'},h('label',{htmlFor:'pd-prompt'},'创作描述'),h('small',null,prompt.length+' / 6000')),
            h('textarea',{ref:promptInput,id:'pd-prompt',rows:3,maxLength:6000,value:prompt,placeholder,
              onChange:e=>update({prompt:e.target.value,copied:false})})),
          attach && h(Reference,{image:draft.reference,pick:receive,remove,busy:busy==='reference'}),
          (mismatch || draft.needsReference) && h('div',{className:'pd-row'},
            h('small',{role:'alert'},mismatch?'当前模型不支持已选参考图。':'历史记录不保存原参考图，请重新选择。'),
            h('button',{type:'button',className:'pd-link',onClick:remove},'改用纯文字')),
          selected && h(Parameters,{fields:selected.fields,options,settings,custom,invalid}),
          h('footer',null,
            summary && h('div',{className:'pd-brief'},summary,
              h('button',{type:'button',className:'pd-link',onClick:()=>settings({options:{},custom:false})},'重置参数')),
            h('div',{className:'pd-row'},h('small',null,'确认后才提交，按站点用量计费'),
              h('button',{className:'pd-primary',type:'submit',disabled:!available},
                busy==='generate'?'正在处理…':'生成'+labels[kind]))))),
      h(Results,{rows,kind,call,edit,report:setNotice,opened,setOpened,loading:reading,
        useReference:kind==='video'?undefined:reuseImage}))))
}
