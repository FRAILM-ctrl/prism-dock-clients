/** Accessible calendar and drill-down for the desktop usage panel. */
import { createElement as h, useMemo, useState } from 'react'
import { calendar, metrics, metricText, selectionStats, span, tone, weekdays } from './usage-math.mjs'

const strokes = {
  chart: 'M3 3v17a1 1 0 0 0 1 1h17 M8 15v-5 M13 15V4 M18 15V8',
  calendar: 'M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z M7 3v4m10-4v4 M3 10h18',
  model: 'm12 3 9 5-9 5-9-5z M3 12l9 5 9-5 M3 16l9 5 9-5',
  refresh: 'M20 6v5h-5 M19.5 11a8 8 0 1 0-1 5',
  back: 'M20 12H4m7-7-7 7 7 7', close: 'm6 6 12 12m0-12L6 18',
  right: 'm9 6 6 6-6 6', left: 'm15 6-6 6 6 6', down: 'm6 9 6 6 6-6', up: 'm6 15 6-6 6 6',
  info: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z M12 11v5 M12 8h.01',
  filter: 'M3 6h18 M6 12h12 M10 18h4',
}

/** @returns {object} One decorative, monochrome outline glyph. */
export function UsageIcon({ icon = 'chart', size = 16 }) {
  return h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': true,
    stroke: 'currentColor', strokeWidth: 1.75, strokeLinecap: 'round', strokeLinejoin: 'round' }, h('path',{ d: strokes[icon] }))
}

function metricTitle(t, key, value) {
  return t(key) + ': ' + metricText(key, value, true)
}

/** @returns {object} The same five definitions drive the overview and selected period. */
export function Totals({ t, data, metric, change }) {
  const active = Boolean(change)
  return h('div', { className: active ? 'pdu-metrics' : 'pdu-mini' },
    metrics.map(key => {
      const title = metricTitle(t, key, data[key])
      const props = active ? { type: 'button', 'aria-pressed': key === metric,
        onClick: () => change(key), title: title + '\n' + t(key + 'Hint') } : { title }
      return h(active ? 'button' : 'div', { ...props, key, className: 'pdu-metric', 'data-metric': key },
        h('span', null, t(key)),
        h('strong', null, metricText(key, data[key])))
    }))
}

const formatDay = (format, day) => format.format(new Date(day + 'T00:00Z'))
const shortDay = day => day.slice(5).replace('-', '/')
const dayRange = (from, to) => from === to ? from : from + '  –  ' + to
const localHour = hour => String(hour).padStart(2,'0') + ':00'
const within = (day, range) => range && day >= range.from && day <= range.to
const counts = { requests: 0 }
const offsets = { ArrowLeft: -7, ArrowRight: 7, ArrowUp: -1, ArrowDown: 1 }

function DayTip({ t, day, date, data }) {
  return h('div', { className: 'pdu-tip', role: 'tooltip', style: { '--pdu-anchor': '--day-' + day } },
    h('strong', null, date),
    metrics.map(key => h('div', { key }, h('span', null, t(key)), h('b', null, metricText(key, data[key], true)))))
}

function Board({ t, board, rows, metric, applied, selection, selectDay, format }) {
  const [hover, show] = useState(null)
  const locale = t('locale')
  const weekdaysFormat = new Intl.DateTimeFormat(locale, { timeZone: 'UTC', weekday: 'short' })
  const monthFormat = new Intl.DateTimeFormat(locale, { timeZone: 'UTC', month: 'short' })
  const cells = useMemo(() => {
    const max = metric === 'hitRate' ? 1 : Math.max(1, ...board.days.map(day => rows.get(day)?.[metric] ?? 0))
    const focusDay = within(selection?.to, board) ? selection.to : board.to
    return board.days.map((day, i) => {
      const data = rows.get(day) ?? counts
      const selected = within(day, selection)
      const outside = Boolean(applied.from && !within(day, applied))
      return h('button', { type: 'button', key: day, 'data-date': day, 'data-outside': outside || undefined,
        className: 'pdu-cell', tabIndex: day === focusDay ? 0 : -1,
        style: { gridColumn: Math.floor(i / 7) + 2, gridRow: 2 + i % 7, '--pdu-anchor': '--day-' + day },
        'aria-label': [formatDay(format,day), ...metrics.map(key => metricTitle(t,key,data[key]))].join(' · '),
        'aria-pressed': Boolean(selected), 'data-tone': tone(data[metric], max, metric),
        'data-edge': day === selection?.from || day === selection?.to || undefined,
        onPointerEnter: () => show(day), onFocus: () => show(day), onBlur: () => show(null),
        onClick: event => { show(null); selectDay(day, event.shiftKey) },
        onKeyDown: event => {
          if (event.key === 'Escape') { show(null); return }
          const offset = offsets[event.key]
          if (!offset) return
          event.preventDefault()
          const next = board.days[i + offset]
          if (next) event.currentTarget.parentNode.querySelector('[data-date="' + next + '"]').focus()
        },
      })
    })
  }, [board, rows, metric, applied, selection, selectDay, format, t])
  return h('div', { className: 'pdu-board-scroll', onPointerLeave: () => show(null), onScroll: () => show(null) },
    h('div', { className: 'pdu-board', role: 'group', 'aria-label': t('heat') },
      board.months.map(({ column, label }) => {
        const end = column > 49
        return h('span', { key: column, className: 'pdu-month',
          style: { gridColumn: end ? '51 / 55' : (column + 2) + ' / span 4', gridRow: 1, textAlign: end ? 'right' : undefined } },
        monthFormat.format(new Date(Date.UTC(2000, label - 1, 1))))
      }),
      weekdays.map(i => h('span', { key: 'w' + i, className: 'pdu-weekday', style: { gridRow: i + 2, gridColumn: 1 } },
        formatDay(weekdaysFormat, board.days[i]))),
      cells),
    hover && within(hover, board) && h(DayTip, { t, day: hover, date: formatDay(format,hover), data: rows.get(hover) ?? counts }))
}

function Trend({ t, hours, rows, selection, metric }) {
  const single = selection.from === selection.to
  const label = t(metric) + ' · ' + t(single ? 'hour' : 'day')
  const samples = single
    ? Array.from({length: 24}, (_, i) => ({ label: localHour(i), value: hours.find(row => row.hour === i)?.[metric] }))
    : span(selection.from,selection.to).map(day => ({ label: shortDay(day), value: rows.get(day)?.[metric] }))
  if (!samples.some(({value}) => value != null)) return h('div', { className: 'pdu-note' }, t('noValues'))
  const max = metric === 'hitRate' ? 1 : Math.max(1,...samples.map(row => row.value ?? 0))
  const tick = Math.ceil(samples.length / 8)
  const interval = single ? 3 : tick
  return h('div', { className: 'pdu-trend', role: 'group', 'aria-label': label },
    h('h4', null, label),
    h('div', { className: 'pdu-plot' },
      h('div', { className: 'pdu-axis' },
        [max, max / 2, 0].map(n => h('span', { key: n }, metricText(metric, n)))),
      h('div', { className: 'pdu-bars' }, samples.map(({ label, value }, i) => {
        const detail = label + ' · ' + metricTitle(t,metric,value)
        return h('div', { key: i, role: 'img', title: detail, 'aria-label': detail, className: 'pdu-bar' },
          h('i', { style: { height: (value ?? 0) / max * 100 + '%' } }),
          i % interval === 0 && h('span', null, label))
      }))))
}

function DayDetails({ t, data, rows, selection, apply, dismiss, metric, format, loading }) {
  const single = selection.from === selection.to
  const archived = single && selection.from < data.cutoff
  const preview = selectionStats(data.days,selection)
  return h('section', { className: 'pdu-detail', 'aria-label': t('staged') },
    h('div', { className: 'pdu-line' },
      h('h3', null, single ? formatDay(format, selection.from) : dayRange(selection.from,selection.to)),
      h('div', { className: 'pdu-tools' },
        h('button', { type: 'button', className: 'pdu-button', onClick: apply }, t('selection')),
        h('button', { type: 'button', className: 'pdu-icon', 'aria-label': t('close'), title: t('close'), onClick: dismiss }, h(UsageIcon,{ icon:'close' })))),
    h(Totals,{ t, data: preview, metric }),
    archived && h('div',{ className: 'pdu-note' }, h(UsageIcon,{icon:'info'}),
      h('div',null,h('strong',null,t('archived')),h('p',null,t('dailyOnly')))),
    !archived && single && loading && h('div',{ className: 'pdu-note' },t('loading')),
    !archived && !(single && loading) && h(Trend,{ t, hours:data.hours, rows, selection, metric }))
}

/** @returns {object} Calendar, uncommitted day preview and hourly/daily distribution. */
export function Figures({ t, data, metric, applied, selection, selectDay, apply, dismiss, loading, page, setPage }) {
  const [open, setOpen] = useState(true)
  const board = useMemo(() => calendar(data.today, page), [data.today, page])
  const rows = useMemo(() => new Map(data.days.map(row => [row.day,row])), [data.days])
  const locale = t('locale')
  const format = useMemo(() => new Intl.DateTimeFormat(locale, {
    year:'numeric',month:'long',day:'numeric',weekday:'short',timeZone:'UTC',
  }), [locale])
  const older = data.days.length > 0 && data.days[0].day < board.from
  const label = t(open ? 'collapse' : 'expand')
  return h('div',{ className:'pdu-figures' },
    h('div',{ className:'pdu-line' },
      h('div',{ className:'pdu-chart-title' }, h('h2',null,t('heat')),h('span',null,t(metric))),
      h('div',{ className:'pdu-tools' },
        (older || page > 0) && h('button',{type:'button',className:'pdu-icon',disabled:!older,title:t('prevYear'),'aria-label':t('prevYear'),
          onClick:()=>setPage(page+1)},h(UsageIcon,{icon:'left'})),
        h('span',{className:'pdu-dates'},dayRange(board.from, board.to)),
        (older || page > 0) && h('button',{type:'button',className:'pdu-icon',disabled:page===0,title:t('nextYear'),'aria-label':t('nextYear'),
          onClick:()=>setPage(page-1)},h(UsageIcon,{icon:'right'})),
        h('button',{type:'button',className:'pdu-icon',title:label,'aria-label':label,'aria-expanded':open,onClick:()=>setOpen(!open)},
          h(UsageIcon,{icon:open?'up':'down'})))),
    open && h(Board, { t,board,rows,metric,applied,selection,selectDay,format }),
    open && h('div',{className:'pdu-line pdu-footnote'},
      h('span',null,t('heatHint')),
      h('div',{className:'pdu-scale',title:metric==='hitRate'?t('hitScale'):undefined},
        t('less'),[0,1,2,3,4,5].map(n=>h('i',{key:n,'data-tone':n})),t('more'))),
    open && selection && h(DayDetails,{t,data,rows,selection,apply,dismiss,metric,format,loading}))
}
