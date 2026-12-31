import { createElement as h, useEffect, useState, useRef } from 'react'

import { describeOptions, validCustomSize } from './studio-options.mjs'

const labels = { image: '图像', video: '视频', library: '素材库' }
const states = { sending:'提交中', pending:'待查询', unknown:'结果未确认，请先核对账单', partial:'部分已保存，请核对账单', failed:'生成失败', done:'已保存' }
const icons = {
  image:'M3 5h18v14H3z M3 16l5-5 5 5 3-3 5 5 M15 8h.1',
  video:'M3 5h18v14H3z M10 9l5 3-5 3z',
  library:'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
}
export function StudioIcon({ kind }) {
  return h('svg',{className:'mah-nav-icon', viewBox:'0 0 24 24',width:16,height:16,fill:'none',stroke:'currentColor',strokeWidth:1.6,strokeLinejoin:'round',strokeLinecap:'round','aria-hidden':true},h('path',{d:icons[kind]}))
}

function Preview({ id, index, kind, call }) {
  const [url,setUrl] = useState('')
  const [failed,setFailed] = useState(false)
  useEffect(() => {
    let alive=true, link
    call({operation:'preview',id,index}).then(({data,mime})=>{
      if (!alive) return
      link=URL.createObjectURL(new Blob([data],{type:mime}));setUrl(link)
    }).catch(()=>{if(alive)setFailed(true)})
    return ()=>{alive=false;if (link) URL.revokeObjectURL(link)}
  },[id,index,call])
  if (failed || !url) return h('p',null,failed?'预览不可用，可尝试另存文件。':'正在读取素材…')
  const tag = kind==='video' ? 'video' : 'img'
  return h(tag,{src:url,alt:'生成结果',className:'pd-preview',controls:kind==='video',onError:()=>setFailed(true)})
}

const sizeLabel = value => value.replace('x', ' × ')
function aspect(size) {
  const [width,height] = size.split('x').map(Number)
  const gcd = (a,b) => b ? gcd(b,a%b) : a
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
function Sizes({rule,value,change,custom,setCustom,invalid}) {
  const ratios = [...new Set(rule.options.map(aspect))]
  const current = custom ? '自定义' : aspect(value)
  const presets = rule.options.filter(size=>aspect(size)===current)
  const [width,height] = value.split('x')
  const input = (label,number,update) => h('input',{type:'number',min:16,max:3840,step:16,required:true,
    'aria-label':label,'aria-invalid':invalid,value:number,onChange:e=>change(update(e.target.value))})
  return h('div',{className:'pd-sizes'},
    h(Choice,{name:'aspect',label:'画面比例',values:rule.custom?[...ratios,'自定义']:ratios,ratios:true,value:current,onChange:v=>{
      setCustom(v==='自定义')
      if (v!==current && v!=='自定义') change(rule.options.find(size=>aspect(size)===v))
    }}),
    h('div',{className:'pd-field'},h('span',{className:'pd-label'},'尺寸 · 像素'),
      custom ? h('div',{className:'pd-pixels'},input('宽度',width,w=>w+'x'+height),'×',input('高度',height,h=>width+'x'+h)) :
      h('select',{id:'pd-size','aria-label':'尺寸',value,onChange:e=>change(e.target.value),disabled:presets.length===1},
        ...presets.map(s=>h('option',{key:s,value:s},sizeLabel(s))))),
    custom && h('small',{className:'pd-help',role:invalid?'alert':undefined},
      (invalid?'尺寸无效。':'')+'宽高须为 16 的倍数，最长边不超过 3840，长短边比不超过 3:1，总像素 655360 – 8294400。'))
}
function Parameters({fields,options,setOptions,custom,setCustom,invalid}) {
  const change = key=>v=>setOptions(old=>({...old,[key]:v}))
  const choice = (name,label,format,ratios=false)=>h(Choice,{name,label,values:fields[name].options,value:options[name],onChange:change(name),format,ratios})
  const durationKey = fields.duration ? 'duration' : 'seconds'
  const times = fields[durationKey]?.options
  return h('div',{className:'pd-params'},
    fields.size && h(Sizes,{rule:fields.size,value:options.size,change:change('size'),custom,setCustom,invalid}),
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

function Receipt({row,call,act,busy,expanded,toggle}) {
  const [index,setIndex]=useState(0)
  const count=row.assets?.length ?? 1
  const ready=row.status==='done'||row.status==='partial'
  return h('article',{className:'pd-item'},
    h('div',{className:'pd-row'},h('div',{className:'pd-meta'},h('b',null,row.model),
      h('small',null,new Date(row.time).toLocaleString('zh-CN')+' · '+states[row.status]),
      row.options && h('small',null,describeOptions(row.options))),
      row.status==='pending' && h('button',{disabled:busy,onClick:()=>act({operation:'check',id:row.id})},'查询进度'),
      ready && h('div',{className:'pd-buttons'},
        count>1 && h('select',{'aria-label':'选择生成结果',value:index,onChange:e=>setIndex(Number(e.target.value))},
          ...row.assets.map((_,i)=>h('option',{key:i,value:i},`第 ${i+1} 张`))),
        h('button',{onClick:toggle},expanded?'收起':'预览'),
        h('button',{disabled:busy,onClick:()=>act({operation:'save',id:row.id,index})},'另存为'))),
    row.status==='partial' && h('small',null,'实际保存 '+count+' 张，未重新提交。'),
    h('p',{className:'pd-description'},row.prompt),
    ready && expanded && h(Preview,{key:index,id:row.id,index,kind:row.kind,call}))
}

/** The active model owns its choices. Parameter changes never trigger a site request. */
export function Studio({ kind, call, revision, close }) {
  const library = kind==='library'
  const [models,setModels]=useState([]), [model,setModel]=useState(''), [prompt,setPrompt]=useState('')
  const [options,setOptions]=useState({}), [custom,setCustom]=useState(false)
  const [rows,setRows]=useState([]), [expanded,setExpanded]=useState(''), [filter,setFilter]=useState('all')
  const [busy,setBusy]=useState(false), [notice,setNotice]=useState(''), [loading,setLoading]=useState(!library)
  const [refresh,setRefresh]=useState(0), lock=useRef(false)
  const selected=models.find(row=>row.id===model)
  const invalid=custom&&!validCustomSize(options.size)
  function choose(id) {
    const fields=models.find(row=>row.id===id)?.fields ?? {}
    setModel(id);setCustom(false);setNotice('')
    setOptions(Object.fromEntries(Object.entries(fields).map(([key,rule])=>[key,rule.initial])))
  }
  useEffect(()=>{
    if (!call || library) return
    let active=true
    setLoading(true)
    call({operation:'models',refresh:refresh>0}).then(data=>{
      if(active)setModels(data[kind] ?? [])
    }).catch(e=>{if(active){setModels([]);setNotice(e.message)}}).finally(()=>{if(active)setLoading(false)})
    return ()=>{active=false}
  },[call,kind,library,refresh])
  useEffect(()=>{
    if(!call)return
    let active=true
    call({operation:'library'}).then(list=>{if(active)setRows(list)}).catch(e=>{if(active)setNotice(e.message)})
    return ()=>{active=false}
  },[call,revision])
  async function act(input) {
    if (!call || lock.current) return
    lock.current=true;setBusy(true);setNotice('')
    try {
      const result = await call(input)
      if(result.status==='done'||result.status==='partial')setExpanded(result.id)
      if(result.status==='partial')setNotice('仅保存了部分结果，请先核对账单，避免重复生成。')
      if(result.status==='pending')setNotice('任务已保存，稍后点击「查询进度」。')
      if(result.status==='failed')setNotice('生成失败，请先核对任务记录。')
      if(result.saved)setNotice('文件已另存。')
    } catch(e){setNotice(e.message)} finally {lock.current=false;setBusy(false)}
  }
  const available=!!selected&&!!prompt.trim()&&!busy&&!loading&&!invalid
  const shown=rows.filter(row=>library?(filter==='all'||filter===row.kind):row.kind===kind)
  return h('section',{className:'pd-studio','aria-label':labels[kind]},h('div',{className:'pd-frame'},
    h('header',{className:'pd-heading'},h('h1',null,h(StudioIcon,{kind}),labels[kind]),h('button',{className:'pd-subtle',type:'button',onClick:close},'返回对话')),
    library ? h('div',{className:'pd-filters'},...[['all','全部'],['image','图像'],['video','视频']].map(([id,text])=>h('button',{key:id,'aria-pressed':filter===id,onClick:()=>setFilter(id)},text))) :
    h('form',{className:'pd-compose',onSubmit:e=>{e.preventDefault();if(available)void act({operation:'generate',kind,model,prompt,options})}},
      h('fieldset',{disabled:busy},
        h('div',{className:'pd-field'},h('label',{htmlFor:'pd-model'},'生成模型'),
          h('div',{className:'pd-selector'},h('select',{id:'pd-model',value:model,title:model,disabled:loading,onChange:e=>choose(e.target.value)},
            h('option',{value:''},loading?'正在读取模型…':'选择'+labels[kind]+'模型'),...models.map(row=>h('option',{key:row.id,value:row.id},row.id))),
          h('button',{type:'button',className:'pd-subtle',disabled:loading,onClick:()=>{choose('');setRefresh(n=>n+1)}},'刷新列表'))),
        !loading&&!models.length && h('p',null,'当前站点未返回可用的'+labels[kind]+'生成模型，请检查模型权限。'),
        h('div',{className:'pd-field'},h('label',{htmlFor:'pd-prompt'},'创作描述'),
          h('textarea',{id:'pd-prompt',rows:3,maxLength:6000,value:prompt,placeholder:kind==='image'?'描述主体、光线与构图…':'描述场景、动作和镜头变化…',onChange:e=>setPrompt(e.target.value)})),
        selected ? h(Parameters,{fields:selected.fields,options,setOptions,custom,setCustom,invalid}) :
          h('small',{className:'pd-guide'},kind==='image'?'选择图像模型后，可调整画面比例、尺寸、数量和支持的图像质量。':'选择视频模型后，可调整时长、分辨率和支持的画面比例。'),
        h('footer',{className:'pd-row'},h('small',null,'确认后提交，按站点实际用量计费'),
          h('button',{className:'pd-primary',type:'submit',disabled:!available},busy?'正在处理…':'生成'+labels[kind])))),
    notice?h('p',{role:'status'},notice):null,
    h('h2',null,library?'本机素材':'最近创作'),
    !shown.length?h('p',{className:'pd-empty'},library?'本机还没有素材。生成的图像和视频会保存在这里。':'还没有创作记录。'):null,
    ...shown.map(row=>h(Receipt,{key:row.id,row,call,act,busy,expanded:expanded===row.id,toggle:()=>setExpanded(expanded===row.id?'':row.id)}))))
}
