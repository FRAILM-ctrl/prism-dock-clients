/** Request-level detail and model-only grouping over the same filtered history. */
import { createElement as h, useMemo, useState } from 'react'
import { logSpeed, metricText, rankModels } from './usage-math.mjs'
import { UsageIcon } from './usage-figures.mjs'

const grouping = ['model','requests','input','output','total','hitRate','successRate','speed','firstMs']
const columns = ['time','model','status','input','output','cached','total','effort','speed','firstMs','elapsedMs','write','type']
const hints = new Set(['firstMs','speed','input','hitRate','requests','output','total','successRate'])
const statuses = ['', 'ok', 'pending', 'incomplete', 'failed', 'cancelled']
const clock = new Intl.DateTimeFormat('en-GB',{ hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23' })
const localStamp = new Intl.DateTimeFormat('sv-SE',{ year:'numeric',month:'2-digit',day:'2-digit' })

function cell(t, row, key, chooseModel, isLog) {
  switch (key) {
    case 'model':
      return h('button', { type:'button', className:'pdu-model', title:row.model,
        onClick:()=>chooseModel(row.model) }, row.model)
    case 'time': {
      const date = new Date(row.at)
      const day = localStamp.format(date)
      const time = clock.format(date)
      return h('time', { dateTime:date.toISOString(),title:day + ' ' + time }, day.slice(5).replace('-','/'), ' ', time)
    }
    case 'status': {
      const label = t(row.status)
      const title = row.http == null ? label : label + ' · HTTP ' + row.http
      return h('span',{ className:'pdu-status','data-state':row.status,title },label)
    }
    case 'type': return t(row.kind)
    case 'effort': return row.effort || '—'
    default: {
      const value = key === 'speed' && isLog ? logSpeed(row) : row[key]
      return h('span', { title:metricText(key,value,true) }, metricText(key,value))
    }
  }
}

function DataTable({ t, isLog, rows, sort, setSort, chooseModel }) {
  const keys = isLog ? columns : grouping
  const label = t(isLog ? 'logs' : 'models')
  return h('div',{className:'pdu-table-scroll',tabIndex:0,role:'region','aria-label':label},
    h('table',{className:'pdu-table','aria-label':label},
      h('thead',null,h('tr',null,keys.map(key => {
        const active = !isLog && sort.key === key
        const order = sort.reverse ? 'descending' : 'ascending'
        const nextReverse = active ? !sort.reverse : key !== 'model'
        const glyph = sort.reverse ? '↓' : '↑'
        return h('th',{ key,scope:'col','data-field':key, 'aria-sort':active ? order : undefined,
          title:hints.has(key) ? t(key+'Hint') : undefined },
        isLog ? t(key) : h('button',{ type:'button',onClick:()=>setSort({ key,reverse:nextReverse }) },
          t(key),active && h('span',{ 'aria-hidden':true },glyph)))
      }))),
      h('tbody',null,rows.map((row,i) => h('tr',{ key:isLog ? row.at + ':' + i : row.model },
        keys.map(key => h('td',{key,'data-field':key}, cell(t,row,key,chooseModel,isLog))))))))
}

/** @returns {object} Distinct counts for retained request rows and aggregate models. */
export function UsageTables({ t, data, status, changeStatus, chooseModel, changePage, loading }) {
  const [isLog, setIsLog] = useState(true)
  const [sort, setSort] = useState({ key:'requests', reverse:true })
  const ranked = useMemo(()=>rankModels(data.byModel,sort), [data.byModel,sort])
  const rows = isLog ? data.logs : ranked
  const emptyMessage = isLog ? 'noDetails' : 'emptyFilter'
  const pages = Math.max(1,Math.ceil(data.count / 50))
  const tab = (label, active, count, value) => h('button',{
    type:'button', className:'pdu-tab', 'aria-pressed':active, onClick:()=>setIsLog(value),
  },t(label),h('span',null,metricText('requests',count)))
  return h('section',{ className:'pdu-box pdu-tables' },
    h('div',{ className:'pdu-line pdu-tabs' },
      h('div',{className:'pdu-tools'},tab('logs',isLog,data.count,true),tab('models',!isLog,ranked.length,false)),
      isLog && h('label',{ className:'pdu-select pdu-state-filter' },h(UsageIcon,{icon:'filter'}),
        h('select',{'aria-label':t('status'),value:status,onChange:e=>changeStatus(e.target.value)},
          statuses.map(s=>h('option',{key:s,value:s},t(s || 'anyStatus')))),h(UsageIcon,{icon:'down',size:14}))),
    rows.length ? h(DataTable,{ t,isLog,rows,sort,setSort,chooseModel })
      : h('p',{className:'pdu-empty'},t(emptyMessage)),
    h('div',{ className:'pdu-line pdu-table-footer' },
      h('span',null, isLog ? t('recent') : t('missing')),
      isLog && pages > 1 && h('div',{ className:'pdu-tools' },
        h('button',{ className:'pdu-icon',type:'button','aria-label':t('prev'),disabled:loading || data.page<=1,
          onClick:()=>changePage(data.page-1)},h(UsageIcon,{icon:'left'})),
        h('span',null,data.page+' / '+pages),
        h('button',{ className:'pdu-icon',type:'button','aria-label':t('next'),disabled:loading || data.page>=pages,
          onClick:()=>changePage(data.page+1)},h(UsageIcon,{icon:'right'})))))
}
