/** In-workspace panel. The only data operation is a named local history read. */
import { createElement as h, useCallback, useEffect, useMemo, useState } from 'react'
import { calendar, calendarPage, chooseDay, dateRange, localDay } from './usage-math.mjs'
import { Figures, Totals, UsageIcon } from './usage-figures.mjs'
import { UsageTables } from './usage-tables.mjs'

const presets = ['all','today','week','month','thisMonth','custom']
const initial = { preset:'all',from:'',to:'',model:'',status:'',page:1 }

function Filters({ t, filter, update, models, today, partial, switching }) {
  const [draft, setDraft] = useState(null)
  useEffect(() => { setDraft(null) }, [filter.from, filter.to])
  const custom = filter.preset === 'custom'
  const setPreset = preset => {
    if (preset === 'custom') {
      setDraft(filter.from ? { from:filter.from, to:filter.to } : dateRange('month',today))
    } else {
      setDraft(null)
      update({ preset, ...dateRange(preset,today) })
    }
  }
  const dateText = filter.from === filter.to ? filter.from : filter.from + ' – ' + filter.to
  const customLabel = custom ? dateText : t('custom')
  const active = filter.preset !== 'all' || filter.model || filter.status
  return h('div',{ className:'pdu-filters' },
    h('label',{className:'pdu-select'},h(UsageIcon,{icon:'calendar'}),
      h('select', { value:draft ? 'custom' : filter.preset, 'aria-label':t('period'), onChange:e=>setPreset(e.target.value) },
        presets.map(p=>h('option',{ key:p,value:p },p === 'custom' ? t('custom') : t(p)))),
      h(UsageIcon,{icon:'down',size:14})),
    custom && !draft && h('button',{ type:'button',className:'pdu-button',onClick:()=>setPreset('custom') },customLabel),
    draft && h('form',{ className:'pdu-custom',onSubmit:e=>{
      e.preventDefault()
      if (draft.from && draft.from <= draft.to && draft.to <= today) {
        update({ preset:'custom',...draft })
        setDraft(null)
      }
    } },
    h('input',{ type:'date',value:draft.from,max:today,required:true,'aria-label':t('start'),onChange:e=>setDraft({...draft,from:e.target.value}) }),
    h('span',null,'–'),
    h('input',{ type:'date',value:draft.to,min:draft.from,max:today,required:true,'aria-label':t('end'),onChange:e=>setDraft({...draft,to:e.target.value}) }),
    h('button',{ type:'submit',className:'pdu-button pdu-apply' },t('apply')),
    h('button',{ type:'button',className:'pdu-button',onClick:()=>setDraft(null) },t('cancel'))),
    h('label',{className:'pdu-select pdu-model-filter'},h(UsageIcon,{icon:'model'}),
      h('select',{value:filter.model,'aria-label':t('model'),title:filter.model || t('allModels'),onChange:e=>update({model:e.target.value})},
        h('option',{value:''},t('allModels')),models.map(id=>h('option',{key:id,value:id},id))),
      h(UsageIcon,{icon:'down',size:14})),
    active && h('button',{ type:'button',className:'pdu-reset',onClick:()=>{setDraft(null);update(initial)} },t('clear')),
    switching && h('span',{className:'pdu-coverage',role:'status'},t('loading')),
    !switching && partial && h('span',{className:'pdu-coverage'},t('partial')))
}

function useHistory(read, query, revision, attempt) {
  const [state, set] = useState({})
  useEffect(()=>{
    let active = true
    const request = { query, revision, attempt }
    void Promise.resolve().then(()=>read(query)).then(
      data => { if (active) set({ ...request, data }) },
      () => { if (active) set({ ...request, error:true }) })
    return () => { active = false }
  }, [read,query,revision,attempt])
  // Keep the panel mounted across refreshes and rapid changes, but don't
  // present the previous filter's totals as a result of the new selection.
  const switching = !!state.data && ['from','to','model','status','page'].some(key => state.query[key] !== query[key])
  return { ...state, switching, loading:state.query !== query || state.revision !== revision || state.attempt !== attempt }
}

/** @returns {object} Usage stats for exactly one mounted account. No polling, web links or provider data. */
export function UsageView({ read, revision, close, t }) {
  const [attempt, reload] = useState(0)
  // A panel can stay open across midnight, including a suspended laptop.
  // One local calendar alarm and focus recovery; no polling and no gateway access.
  useEffect(() => {
    let current = localDay(), alarm
    const check = () => {
      clearTimeout(alarm)
      const now = new Date()
      const next = localDay(now)
      if (next !== current) {
        current = next
        reload(i => i + 1)
      }
      const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)
      alarm = setTimeout(check, Math.max(100, midnight.getTime() - now.getTime() + 100))
    }
    check()
    window.addEventListener('focus', check)
    return () => { clearTimeout(alarm); window.removeEventListener('focus', check) }
  }, [])
  const [metric, change] = useState('total')
  const [selection, preview] = useState(null)
  const [filter, setFilter] = useState(initial)
  const [boardPage,setBoardPage] = useState(0)
  const hourDay = selection && selection.from === selection.to ? selection.from : ''
  const query = useMemo(()=>{
    const { preset, ...args } = filter
    if (preset !== 'custom') Object.assign(args, dateRange(preset,localDay()))
    return { ...args, hourDay }
  }, [filter, hourDay, attempt, revision])
  const { data, error, loading, switching } = useHistory(read, query, revision, attempt)
  const selectDay = useCallback((day,extend)=>preview(prev=>chooseDay(prev,day,extend)),[])
  const update = next => {
    setFilter(prev=>({ ...prev,page:1,...next }))
    preview(null)
    if (next.preset) setBoardPage(next.preset === 'custom' ? calendarPage(data.today, next.to) : 0)
  }
  const apply = () => {
    setFilter(prev=>({ ...prev,preset:'custom',from:selection.from,to:selection.to,page:1 }))
    preview(null)
  }
  const refresh = ()=>reload(i=>i+1)
  const empty = data && !data.models.length
  const board = data && calendar(data.today,boardPage)
  const dateMatch = board && (query.to === '' || (query.to >= board.from && query.from <= board.to))
  return h('div',{ className:'pdu-root' },
    h('main',{className:'pdu-page','aria-label':t('title'),'aria-busy':loading,'data-switching':switching},
      h('header',{className:'pdu-line pdu-header'},
        h('div',{className:'pdu-tools'},h(UsageIcon,{size:20}),h('h1',null,t('title')),
          h('span',{className:'pdu-local',tabIndex:0,title:t('source'),'aria-label':t('source')},t('local'),h(UsageIcon,{icon:'info',size:14}))),
        h('div',{className:'pdu-tools'},
          h('button',{type:'button',className:'pdu-icon pdu-refresh',title:t('refresh'),'aria-label':t('refresh'),disabled:loading,
            onClick:refresh},h(UsageIcon,{icon:'refresh',size:18})),
          h('button',{type:'button',className:'pdu-button',onClick:close},h(UsageIcon,{icon:'back'}),t('back')))),
      !data && loading && h('p',{className:'pdu-empty',role:'status'},t('loading')),
      error && !loading && h('div',{className:'pdu-note',role:'alert'},t('failedRead'),
        h('button',{type:'button',className:'pdu-button',onClick:refresh},t('retry')),
        (filter.preset !== 'all' || filter.model || filter.status || selection) &&
          h('button',{type:'button',className:'pdu-button',onClick:()=>update(initial)},t('clear'))),
      data && h(Filters,{ t, filter, update, switching, models:data.models, today:data.today, partial:data.summary.requests>data.summary.reported }),
      data?.failedWrite && h('p',{ className:'pdu-note', role:'status' },t('lost')),
      data && h('section',{className:'pdu-box pdu-overview'},
        h(Totals,{ t, data:data.summary, metric, change }),
        h(Figures,{t,data,metric,applied:query,selection,selectDay,apply,loading,
          dismiss:()=>preview(null),page:boardPage,setPage:p=>{setBoardPage(p);preview(null)}})),
      data && !dateMatch && h('div',{className:'pdu-note'},t('period')+': '+query.from+' – '+query.to),
      empty && h('div',{className:'pdu-box pdu-empty'},h('h2',null,t('none')),h('p',null,t('empty'))),
      data && !empty && h(UsageTables,{t,data,status:filter.status,loading,
        changeStatus:status=>setFilter(prev=>({...prev,status,page:1})),
        chooseModel:model=>update({ model }),
        changePage:page=>setFilter(prev=>({...prev,page})),
      })))
}
