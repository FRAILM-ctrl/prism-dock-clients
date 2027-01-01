/** Calendar and display calculations for local usage; never reinterpret a local day as an instant. */
export const metrics = ['requests', 'input', 'output', 'total', 'hitRate']
export const weekdays = [0, 2, 4, 6]
const dayMs = 86_400_000
const dayIndex = day => Date.parse(day + 'T00:00:00Z') / dayMs
const dayName = index => new Date(index * dayMs).toISOString().slice(0, 10)
const whole = new Intl.NumberFormat('en-US')
const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 })

/** @returns {string} Local ISO calendar date, including dates near UTC midnight. */
export function localDay(date = new Date()) {
  return dayName(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / dayMs)
}

/** @returns {{from:string,to:string}} Inclusive range; empty bounds mean all time. */
export function dateRange(preset, today) {
  const end = dayIndex(today)
  switch (preset) {
    case 'today': return { from: today, to: today }
    case 'week': return { from: dayName(end - 6), to: today }
    case 'month': return { from: dayName(end - 29), to: today }
    case 'thisMonth': return { from: today.slice(0, 7) + '-01', to: today }
    default: return { from: '', to: '' }
  }
}

/** @returns {string[]} Chronological days including the endpoints. */
export function span(from, to) {
  const start = dayIndex(from)
  return Array.from({ length: dayIndex(to) - start + 1 }, (_, offset) => dayName(start + offset))
}

const firstMonday = now => now - (now + 3) % 7 - 7 * 52

/** @returns {number} The 53-week page containing the end of a custom date interval. */
export function calendarPage(today, day) {
  if (!day || day < '1970-01-01') return 0
  return Math.max(0, Math.ceil((firstMonday(dayIndex(today)) - dayIndex(day)) / 371))
}

/** @returns {object} One Monday-first 53-week board, with no future buttons. */
export function calendar(today, page) {
  const now = dayIndex(today)
  const start = firstMonday(now) - page * 371
  const from = dayName(start)
  const to = dayName(Math.min(now, start + 370))
  const days = span(from, to)
  const months = []
  for (let column = 0; column < 53; column++) {
    const label = Number(days[column * 7].slice(5, 7))
    if (months.at(-1)?.label === label) continue
    if (column < 3) months.pop()
    months.push({ column, label })
  }
  return { days, from, to, months }
}

/** Combine *reported* values for the staged range. Never average percentages. */
export function selectionStats(days, { from, to }) {
  const result = { requests: 0, input: null, output: null, total: null, hitRate: null }
  let reads = 0, inputs = 0
  for (const row of days) {
    if (row.day < from || row.day > to) continue
    for (const key of ['requests','input','output','total']) {
      if (row[key] != null) result[key] = (result[key] ?? 0) + row[key]
    }
    inputs += row.hitInput ?? 0
    reads += row.hitRead ?? 0
  }
  if (inputs) result.hitRate = reads / inputs
  return result
}

/** Inclusive date preview remains separate from the main table filter. */
export function chooseDay(selection, day, extend) {
  const anchor = extend && selection ? selection.anchor : day
  return { anchor, from: day < anchor ? day : anchor, to: day > anchor ? day : anchor }
}

/** Preserve a fixed scale across months. No report is distinct from a reported 0% hit rate. */
export function tone(value, maximum, metric) {
  if (metric === 'hitRate') {
    if (value == null) return 0
    if (value < 0.5) return 1
    if (value < 0.75) return 2
    if (value < 0.9) return 3
    return value < 0.95 ? 4 : 5
  }
  if (value == null || value <= 0 || maximum <= 0) return 0
  return Math.min(5, Math.max(1, Math.ceil(5 * Math.sqrt(value / maximum))))
}

/** @returns {string} Keep missing data distinct from a reported zero. */
export function metricText(key, value, exact = false) {
  if (!Number.isFinite(value)) return '—'
  if (key === 'hitRate' || key === 'successRate') return (value * 100).toFixed(1) + '%'
  if (key === 'firstMs' || key === 'elapsedMs') return value < 1000 ? Math.round(value) + ' ms' : (value / 1000).toFixed(1) + ' s'
  if (key === 'speed') return whole.format(Math.round(value * 10) / 10) + ' tok/s'
  if (exact || key === 'requests' || value < 10000) return whole.format(value)
  return compact.format(value)
}

/** Per-row rate includes only observed, completed streaming responses. */
export function logSpeed(row) {
  if (row.kind !== 'text' || row.status !== 'ok' || row.output == null || row.firstMs == null || !(row.elapsedMs > row.firstMs)) return null
  return 1000 * row.output / (row.elapsedMs - row.firstMs)
}

/** Stable ranking with unknown values at the bottom in both sort directions. */
export function rankModels(rows, { key, reverse }) {
  return rows.map(row => ({ ...row, successRate: row.successes / row.requests })).sort((a,b) => {
    if (a[key] == null || b[key] == null) return Number(b[key] != null) - Number(a[key] != null)
    const order = key === 'model' ? a.model.localeCompare(b.model) : a[key] - b[key]
    return (reverse ? -order : order) || a.model.localeCompare(b.model)
  })
}
