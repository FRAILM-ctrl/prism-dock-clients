import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { fireEvent, within } from '@testing-library/dom'
import { build } from 'esbuild'
import { JSDOM } from 'jsdom'
import { openUsageDb } from '../src/usage-db.mjs'
import { calendar, dateRange, metricText, rankModels } from '../src/usage-math.mjs'

// The plugin contributes an icon and a label. The actual launcher belongs to SidebarRoot.
const primitives = new URL('../../../packages/client/ui-primitives/', import.meta.url)
const requireUI = createRequire(new URL('package.json', primitives))
const { act, createElement: h } = requireUI('react')
const components = fileURLToPath(new URL('src/client/index.ts', primitives))
const compiled = await build({
  stdin: {
    contents: `
      export { apply } from './src/client-ui.mjs'
      export { SidebarRoot } from '../../packages/client/ui-sidebar/src/client/SidebarRoot.tsx'
    `,
    resolveDir: fileURLToPath(new URL('../', import.meta.url)),
  },
  bundle: true, write: false, platform: 'node', format: 'cjs', jsx: 'automatic',
  external: ['react', 'react-dom'], loader: { '.css': 'text', '.module.css': 'text', '.min.css': 'empty' },
  alias: { '@deepseek-ai/dsh-client-ui-primitives': components, '@deepseek-ai/dsh-client-ui-primitives/client': components },
})
const bundle = { exports: {} }
new Function('require', 'module', 'exports', compiled.outputFiles[0].text)(requireUI, bundle, bundle.exports)
const { apply, SidebarRoot } = bundle.exports

const alpha = 'sample@blue'
const beta = 'sample@green'
const today = '2024-03-01'
const archive = '2023-01-01'
const time = stamp => new Date(stamp).getTime()
const failed = { model: beta, at: time('2024-02-29T23:59'), status: 'failed', http: 503 }
const stream = { model: alpha, at: time(today + 'T14:00'), input: 30, cached: 270, output: 15, total: 315, firstMs: 250, elapsedMs: 1750 }
const samples = [
  { model: beta, at: time(archive + 'T12:00'), input: 8, output: 2, total: 10 },
  { model: alpha, at: time('2024-02-28T09:00'), input: 80, cached: 20, output: 5, total: 105 },
  failed, stream,
]

function history(t, rows = samples) {
  t.mock.timers.enable({ apis: ['Date'], now: time(today + 'T18:00') })
  const db = openUsageDb(':memory:')
  t.after(() => db.close())
  for (const row of rows) db.record({ id: randomUUID(), kind: 'text', status: 'ok', ...row })
  return db.read
}

const click = (node, options) => act(async () => { fireEvent.click(node, options) })
const change = (node, value) => act(async () => { fireEvent.change(node, { target: { value } }) })

async function mount(t, { language = 'zh', read = history(t) } = {}) {
  const { window } = new JSDOM('<!doctype html><div id="root"></div>', { pretendToBeVisual: true })
  const { document } = window
  const globals = { window, document, IS_REACT_ACT_ENVIRONMENT: true }
  const previous = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]))
  Object.assign(globalThis, globals)
  const root = requireUI('react-dom/client').createRoot(document.getElementById('root'))
  const effects = [], queries = [], entries = [], panels = new Map()
  t.after(async () => {
    try {
      await act(async () => root.unmount())
      for (const dispose of effects.reverse()) dispose()
    } finally {
      window.close()
      for (const [key, descriptor] of previous) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor)
        else delete globalThis[key]
      }
    }
  })

  window.myarthub = {
    state: async () => ({ account: { id: 'fixture' }, usageRevision: 1 }),
    onState: () => () => {},
    setLocale: async () => {},
    readUsage(query) { queries.push(query); return read(query) },
  }
  let dictionary
  const translate = key => dictionary[language][key]
  const selectPanel = id => {
    if (id === null) return root.render(sidebar)
    root.render(h(panels.get(id), { t: translate }))
  }
  apply({
    effect(start) { const dispose = start(); if (dispose) effects.push(dispose) },
    locale: {
      register(_name, copy) { dictionary = copy },
      bind: () => translate, getSnapshot: () => ({ active: language }), subscribe: () => () => {},
    },
    layout: { selectPanel },
    theme: { overrideTokens() {} },
    slots: {
      inject: (_name, register) => register(),
      register(options, component) {
        if (options.name === 'sidebar.panellist') entries.push({ id: options.id, label: options.label(), component })
        if (options.name === 'main') panels.set(options.key, component)
      },
    },
  })
  const sidebar = h(SidebarRoot, {
    collapsed: false, width: 300, drawer: false, animating: false, selectPanel, t: key => key,
    usePanels: select => select(entries), usePanelInfo: select => select({ activePanelId: null }),
    useRemoteAccess: () => false, useEntryPins: () => [], useEntryActions: () => false, useShortcuts: () => undefined,
    renderSlot: () => null,
    renderFactorySlot: (name, props) => {
      if (name === 'sidebar.panel.icon') return h(entries.find(entry => entry.id === props.id).component, props)
      return null
    },
  })
  await act(async () => root.render(sidebar))
  const ui = within(document.body)
  const name = language === 'zh' ? '用量' : 'Usage'
  assert.equal(queries.length, 0)
  await click(ui.getByRole('button', { name }))
  const main = ui.getByRole('main', { name: language === 'zh' ? '用量统计' : 'Usage statistics' })
  const day = date => main.querySelector('[data-date="' + date + '"]')
  const button = label => ui.queryByLabelText(label, { selector: 'button' }) ?? ui.getByText(label, { selector: 'button' })
  return { ...ui, button, day, main, queries }
}

function totals(scope) {
  return [...scope.querySelectorAll('[data-metric]')].map(node => node.textContent.replace(/\s/g, '')).sort()
}

test('the usage launcher opens local totals and back returns to the sidebar', async t => {
  const ui = await mount(t)
  assert.deepEqual(totals(ui.main), ['总请求数4', '新增输入118', '输出22', '总Tokens430', '缓存命中率72.5%'].sort())
  assert.ok(ui.getByText('部分请求未返回 Token 数据'))
  assert.ok(ui.getByText('10 tok/s'))
  await click(ui.button('返回对话'))
  assert.equal(ui.queryByRole('main'), null)
  assert.ok(ui.getByRole('button', { name: '用量' }))
})

for (const [language, logs, models] of [['zh', '请求日志', '模型'], ['en', 'Request log', 'Models']]) {
  test(language + ' usage omits providers, costs and private fields from both tables and tooltips', async t => {
    const read = history(t)
    const extra = { provider: 'fixture-private', cost: 98765.43, prompt: 'fixture-private', accountId: 'fixture-private' }
    const ui = await mount(t, { language, read(query) {
      const data = read(query)
      for (const row of [data.summary, ...data.logs, ...data.days, ...data.byModel]) Object.assign(row, extra)
      return data
    } })
    const check = name => {
      assert.ok(ui.getByRole('table', { name }))
      const labels = [...ui.main.querySelectorAll('[title],[aria-label]')].flatMap(node => [node.title, node.ariaLabel])
      const sensitive = /provider|supplier|cost|price|charge|费用|金额|计费|价格|供应商|提供商|[¥￥$]|fixture-private|98,?765/i
      assert.doesNotMatch([ui.main.textContent, ...labels].join(' '), sensitive)
    }
    await act(async () => { fireEvent.pointerOver(ui.day(today)) })
    assert.ok(ui.getByRole('tooltip'))
    check(logs)
    await click(ui.button(models))
    check(models)
  })
}

test('model and local dates combine, custom dates stay in draft until a valid submit, and reset restores all rows', async t => {
  const ui = await mount(t)
  const model = ui.getByLabelText('模型', { selector: 'select' })
  const period = ui.getByLabelText('日期范围')
  await change(model, alpha)
  await change(period, 'thisMonth')
  const march = { from: today, to: today, model: alpha, page: 1, hourDay: '', status: '' }
  assert.deepEqual(ui.queries.at(-1), march)
  assert.equal(ui.getByRole('table').tBodies[0].rows.length, 1)
  assert.ok(totals(ui.main).includes('总Tokens315'))

  await change(period, 'custom')
  await change(ui.getByLabelText('结束日期'), '2024-02-29')
  await click(ui.button('确定'))
  assert.deepEqual(ui.queries.at(-1), march)
  await change(ui.getByLabelText('开始日期'), '2024-02-28')
  assert.deepEqual(ui.queries.at(-1), march)
  await click(ui.button('确定'))
  assert.deepEqual(ui.queries.at(-1), { ...march, from: '2024-02-28', to: '2024-02-29' })
  assert.ok(totals(ui.main).includes('总Tokens105'))
  await click(ui.button('清除筛选'))
  assert.equal(model.value, '')
  assert.equal(period.value, 'all')
  assert.equal(ui.getByRole('table').tBodies[0].rows.length, 3)
})

test('hover previews all five values, click shows hours and reverse Shift-click stages an inclusive, weighted range', async t => {
  const ui = await mount(t)
  await change(ui.getByLabelText('模型'), alpha)
  const before = ui.queries.at(-1)
  await click(ui.getByRole('button', { name: /^缓存命中率/ }))
  await act(async () => { fireEvent.pointerOver(ui.day(today)) })
  const tip = within(ui.getByRole('tooltip'))
  for (const value of ['1', '30', '15', '315', '90.0%']) assert.ok(tip.getByText(value))
  assert.equal(ui.queries.at(-1), before)
  await click(ui.day(today))
  assert.equal(ui.queryByRole('tooltip'), null)
  assert.deepEqual(ui.queries.at(-1), { ...before, hourDay: today })
  const hours = within(ui.getByRole('group', { name: /缓存命中率.*按小时/ }))
  assert.equal(hours.getAllByRole('img').length, 24)
  assert.ok(hours.getByRole('img', { name: /14:00.*90\.0%/ }))

  await click(ui.day('2024-02-28'), { shiftKey: true })
  assert.deepEqual(ui.queries.at(-1), before)
  assert.equal(ui.day('2024-02-29').getAttribute('aria-pressed'), 'true')
  assert.equal(ui.day('2024-02-27').getAttribute('aria-pressed'), 'false')
  const detail = ui.getByLabelText('所选日期')
  assert.deepEqual(totals(detail), ['总请求数2', '新增输入110', '输出20', '总Tokens420', '缓存命中率72.5%'].sort())
  assert.equal(within(detail).getAllByRole('img').length, 3)
  await click(ui.button('应用到主筛选'))
  assert.deepEqual(ui.queries.at(-1), { ...before, from: '2024-02-28', to: today })
  assert.equal(ui.queryByLabelText('所选日期'), null)
  assert.equal(ui.getByLabelText('日期范围').value, 'custom')
})

test('older heatmap pages preserve archived daily totals without inventing hourly bars or log entries', async t => {
  const ui = await mount(t)
  assert.equal(ui.day(archive), null)
  assert.equal(ui.button('后 53 周').disabled, true)
  await click(ui.button('前 53 周'))
  assert.equal(ui.button('前 53 周').disabled, true)
  await click(ui.day(archive))
  const detail = within(ui.getByLabelText('所选日期'))
  assert.ok(detail.getByText('仅保留每日汇总'))
  assert.ok(detail.getByText('10'))
  assert.equal(detail.queryByRole('img'), null)
  await click(ui.button('应用到主筛选'))
  assert.ok(ui.getByText('没有匹配的请求明细'))
  await click(ui.button('模型'))
  assert.ok(within(ui.getByRole('table')).getByText(beta))
  await click(ui.button('后 53 周'))
  assert.ok(ui.day(today))
})

test('an archived custom range and model selection keep the relevant calendar page visible', async t => {
  const ui = await mount(t)
  await change(ui.getByLabelText('日期范围'), 'custom')
  await change(ui.getByLabelText('开始日期'), archive)
  await change(ui.getByLabelText('结束日期'), archive)
  await click(ui.button('确定'))
  assert.ok(ui.day(archive))
  await click(ui.button('模型'))
  await click(within(ui.getByRole('table')).getByText(beta))
  assert.equal(ui.queries.at(-1).model, beta)
  assert.ok(ui.day(archive))
  await click(ui.button('清除筛选'))
  assert.ok(ui.day(today))
})

test('cache map separates missing, 0%, 70%, 83%, 91% and 98% on a common scale', async t => {
  const days = [null, 0, 70, 83, 91, 98].map((cached, index) => ({
    model: alpha, at: time('2024-02-1' + index + 'T09:00'), cached, input: 100 - (cached ?? 0), total: 100,
  }))
  const ui = await mount(t, { read: history(t, days) })
  await click(ui.getByRole('button', { name: /^缓存命中率/ }))
  assert.deepEqual(days.map((_, i) => ui.day('2024-02-1' + i).dataset.tone), ['0','1','2','3','4','5'])
})

test('resuming on a new local day refreshes a relative date filter once, without polling', async t => {
  const ui = await mount(t)
  await change(ui.getByLabelText('日期范围'), 'today')
  const reads = ui.queries.length
  const resume = () => act(async () => { window.dispatchEvent(new window.Event('focus')) })
  await resume()
  assert.equal(ui.queries.length, reads)
  t.mock.timers.setTime(time('2024-03-02T06:04:00'))
  await resume()
  await resume()
  assert.equal(ui.queries.length, reads + 1)
  assert.equal(ui.queries.at(-1).from, '2024-03-02')
  assert.ok(totals(ui.main).includes('总请求数0'))
})

test('log pages stop at 50, status resets the page without changing totals, and a model row filters the panel', async t => {
  const rows = [...Array(50).fill(stream), failed]
  const ui = await mount(t, { read: history(t, rows) })
  const logs = () => ui.getByRole('table', { name: '请求日志' }).tBodies[0]
  assert.equal(logs().rows.length, 50)
  assert.equal(ui.button('上一页').disabled, true)
  await click(ui.button('下一页'))
  assert.equal(ui.button('下一页').disabled, true)
  assert.equal(logs().rows.length, 1)
  assert.ok(within(logs()).getByText(beta))
  await change(ui.getByLabelText('状态'), 'failed')
  assert.equal(ui.queries.at(-1).page, 1)
  assert.equal(ui.queries.at(-1).status, 'failed')
  assert.ok(within(logs()).getByText('失败'))
  assert.ok(totals(ui.main).includes('总请求数51'))
  await click(ui.button('模型'))
  const models = within(ui.getByRole('table', { name: '模型' }))
  assert.ok(models.getByText('100.0%'))
  assert.ok(models.getByText('0.0%'))
  await click(models.getByText(beta))
  assert.equal(ui.getByLabelText('模型', { selector: 'select' }).value, beta)
  assert.ok(totals(ui.main).includes('总请求数1'))
})

test('a failed read hides native details and retry can recover to an empty account', async t => {
  const read = history(t, [])
  const pending = Promise.withResolvers()
  const ui = await mount(t, { read: t.mock.fn(read, () => pending.promise, { times: 1 }) })
  assert.equal(ui.main.getAttribute('aria-busy'), 'true')
  assert.equal(ui.button('刷新').disabled, true)
  await act(async () => { pending.reject(new Error('fixture-private')) })
  assert.match(ui.getByRole('alert').textContent, /无法读取本机用量/)
  assert.doesNotMatch(ui.main.textContent, /fixture-private/)
  await click(ui.button('重试'))
  assert.equal(ui.queryByRole('alert'), null)
  assert.equal(ui.main.getAttribute('aria-busy'), 'false')
  assert.ok(ui.getByText('暂无用量记录'))
  assert.ok(totals(ui.main).includes('总Tokens—'))
})

test('late results and failures cannot replace a newer model selection', async t => {
  const read = history(t)
  const first = Promise.withResolvers()
  const second = Promise.withResolvers()
  const ui = await mount(t, { read(query) {
    if (query.model === alpha) return first.promise
    if (query.model === beta) return second.promise
    return read(query)
  } })
  const model = ui.getByLabelText('模型')
  await change(model, alpha)
  assert.equal(ui.main.dataset.switching, 'true')
  assert.equal(ui.getByRole('status').textContent, '正在读取本机用量…')
  await change(model, beta)
  assert.equal(ui.main.dataset.switching, 'true')
  await change(model, '')
  assert.equal(ui.main.dataset.switching, 'false')
  assert.equal(ui.queryByRole('status'), null)
  assert.deepEqual(ui.queries.map(query => query.model), ['', alpha, beta, ''])
  await act(async () => { first.resolve(read({ model: alpha })) })
  await act(async () => { second.reject(new Error('stale')) })
  assert.equal(ui.queryByRole('alert'), null)
  assert.equal(ui.main.getAttribute('aria-busy'), 'false')
  assert.ok(totals(ui.main).includes('总请求数4'))
  assert.equal(ui.getByRole('table').tBodies[0].rows.length, 3)
})

test('local date presets cross leap day and adjacent 53-week boards neither skip nor repeat days', () => {
  assert.deepEqual(dateRange('week', today), { from: '2024-02-24', to: today })
  assert.deepEqual(dateRange('month', today), { from: '2024-02-01', to: today })
  const current = calendar(today, 0)
  const previous = calendar(today, 1)
  assert.equal(current.days.at(-1), today)
  assert.equal(current.days[0], '2023-02-27')
  assert.equal(previous.days.at(-1), '2023-02-26')
  assert.equal(previous.days.length, 53 * 7)
})

test('missing rates sort last in either direction and stay distinct from a measured zero', () => {
  const rows = [null, 0.25, 0].map((hitRate, i) => ({ model: String(i), requests: 1, successes: 1, hitRate }))
  const rates = reverse => rankModels(rows, { key: 'hitRate', reverse }).map(row => metricText('hitRate', row.hitRate))
  assert.deepEqual(rates(false), ['0.0%', '25.0%', '—'])
  assert.deepEqual(rates(true), ['25.0%', '0.0%', '—'])
})
