import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { JSDOM } from 'jsdom'
import { replyImageAssets } from '../src/reply-images.mjs'
import { studioCatalog } from '../src/studio.mjs'

const requireUI = createRequire(new URL('../../../packages/client/ui-primitives/package.json', import.meta.url))
const React = requireUI('react')
const { createRoot } = requireUI('react-dom/client')
const act = React.act ?? requireUI('react-dom/test-utils').act
const primitives = fileURLToPath(new URL('../../../packages/client/ui-primitives/src/client/', import.meta.url))
const compiled = await build({
  entryPoints: [fileURLToPath(new URL('../src/client-ui.mjs', import.meta.url))],
  bundle: true, write: false, platform: 'node', format: 'cjs', jsx: 'automatic',
  external: ['react', 'react/*', 'react-dom', 'react-dom/*'], loader: { '.css': 'text', '.module.css': 'text' },
  plugins: [{
    name: 'public-ui-components',
    setup(builder) {
      builder.onResolve({ filter: /^@deepseek-ai\/dsh-client-ui-primitives$/ }, () => ({ path: 'components', namespace: 'public-ui' }))
      builder.onLoad({ filter: /.*/, namespace: 'public-ui' }, () => ({
        contents: "export { Menu } from './Menu.tsx'; export { Switch } from './Switch.tsx'; export { Toast } from './Toast.tsx'; export { Tooltip } from './Tooltip.tsx'; export { IconChevronRightOutlineRegular, IconDownloadOutlineRegular, IconGaugeOutlineRegular } from './icons/index.tsx'",
        resolveDir: primitives, loader: 'js',
      }))
    },
  }],
})

const image = (assetId, token) => ({ assetId, url: 'http://127.0.0.1:43995/assets/' + token.repeat(48) })
const task = {
  sessionId: 'session-a', taskId: 'task-a', callId: 'call-a', operationId: 'operation-a',
  state: 'succeeded', elapsedMs: 42000,
  images: [image('asset-a', 'a'), image('asset-b', 'b')],
}
const labels = {
  en: { save: 'Save locally', pending: 'Saving image', saved: 'Image saved', cancelled: 'Save cancelled', failed: 'Could not save image', video: 'Open video studio', canvas: 'Open library' },
  zh: { save: '保存到本地', pending: '正在保存图片', saved: '图片已保存', cancelled: '已取消保存', failed: '图片保存失败', video: '打开视频工作台', canvas: '打开作品库' },
}

function deferred() {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

async function renderCard(t, { language = 'en', saveImage = async () => ({ status: 'saved' }), openBrowserPage = async () => {}, panel, currentTask = task, operationResult = { ...task, images: [image('asset-a', 'a')] }, localResult, operationError, metadata = { sessionId: 'session-a', taskId: 'task-a' }, reply } = {}) {
  const dom = new JSDOM('<!doctype html><html><head></head><body><div id="root"></div></body></html>', { url: 'http://127.0.0.1/', pretendToBeVisual: true })
  // JSDOM has no layout observer; rendered geometry is checked by the Electron proof.
  dom.window.ResizeObserver = class { observe() {} disconnect() {} }
  const globals = ['window', 'document', 'Element', 'HTMLElement', 'HTMLButtonElement', 'MutationObserver', 'Node', 'navigator', 'ResizeObserver', 'requestAnimationFrame', 'cancelAnimationFrame', 'IS_REACT_ACT_ENVIRONMENT']
  const previous = new Map(globals.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]))
  for (const key of globals) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: key === 'IS_REACT_ACT_ENVIRONMENT' ? true : dom.window[key] })
  const saves = [], panels = [], browserCalls = [], effects = [], slots = [], nativeLocales = [], queries = [], nativeCalls = [], localeListeners = new Set(), stateListeners = new Set()
  let localeSnapshot = { active: language, revision: 0, locales: [{ id: 'zh' }, { id: 'en' }] }
  const api = {
    onState: listener => { stateListeners.add(listener); return () => stateListeners.delete(listener) },
    state: async () => ({ tasks: currentTask ? [currentTask] : [], brandTheme: false }),
    imageTask: async (sessionId, taskId) => {
      assert.equal(sessionId, 'session-a'); assert.equal(taskId, 'task-a')
      return currentTask
    },
    imageOperation: async (sessionId, operationId, options) => {
      assert.equal(sessionId, 'session-a'); assert.equal(operationId, 'operation-a')
      queries.push([sessionId, operationId])
      if (options?.localOnly && localResult) return localResult()
      if (operationError) throw operationError
      return operationResult
    },
    saveImage: (sessionId, assetId) => { saves.push([sessionId, assetId]); return saveImage(sessionId, assetId) },
    studio: async ({operation}) => operation === 'models' ? studioCatalog({data:[
      {id:'gpt-image-2.5-sunburst@image',supported_endpoint_types:['image-generation']},
      {id:'sample-image',supported_endpoint_types:['image-generation']},
      {id:'Seedance2.5-满血满参-三挡按条@video',supported_endpoint_types:['openai']},
      {id:'Seedance2.0-fast-孤勇者@video',supported_endpoint_types:['openai']},
    ]}) : [],
    openBrowserPage: (path, assetId, sessionId) => { browserCalls.push([path, assetId, sessionId]); return openBrowserPage(path, assetId, sessionId) },
    setLocale: async locale => { nativeLocales.push(locale) },
  }
  dom.window.myarthub = new Proxy(api, {
    get(target, key) {
      const value = Reflect.get(target, key)
      return typeof value === 'function' ? (...args) => { nativeCalls.push(key); return value(...args) } : value
    },
  })
  let dictionary
  const ctx = {
    effect: action => { const dispose = action(); if (typeof dispose === 'function') effects.push(dispose) },
    locale: {
      register: (namespace, copy) => { dictionary = copy; return () => {} },
      bind: () => key => dictionary[localeSnapshot.active]?.[key] ?? dictionary.en[key],
      getLocale: () => localeSnapshot,
      getSnapshot: () => localeSnapshot,
      subscribe: listener => { localeListeners.add(listener); return () => localeListeners.delete(listener) },
    },
    theme: { overrideTokens: (_source,tokens) => {
      for(const [name,value] of Object.entries(tokens)) dom.window.document.body.style.setProperty(name,value.light)
      return () => dom.window.document.body.removeAttribute('style')
    } },
    layout: { selectPanel: panel => panels.push(panel) },
    slots: {
      inject: (name, register) => register(),
      register: (options, component) => { slots.push({ options, component }); return () => {} },
    },
  }
  const module = { exports: {} }
  new Function('require', 'module', 'exports', compiled.outputFiles[0].text)(requireUI, module, module.exports)
  module.exports.apply(ctx)
  const entry = slots.find(slot => panel
    ? slot.options.name === 'main' && slot.options.key === panel
    : reply
    ? slot.options.name === 'conversation.chat.assistant-actions' && slot.options.id === 'myarthub-image-download'
    : slot.options.name === 'tool.call.toolview' && slot.options.key === 'myarthub_generate_image')
  assert.ok(entry, 'the requested image surface is registered')
  const Card = entry.component
  const root = createRoot(dom.window.document.getElementById('root'))
  const props = reply
    ? { messageId: reply.messageId, useChat: selector => selector(reply.snapshot), sessionId: 'session-a', t: ctx.locale.bind('myarthub') }
    : { phase: 'result', block: { meta: metadata, isError: false }, sessionId: 'session-a', callId: 'call-a', t: ctx.locale.bind('myarthub') }
  const render = async nextProps => { await act(async () => { root.render(React.createElement(Card, { ...props, ...nextProps })) }) }
  t.after(async () => {
    await act(async () => { root.unmount() })
    for (const dispose of effects.reverse()) dispose()
    dom.window.close()
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete globalThis[key]
    }
  })
  await render()
  const button = (name, index = 0) => [...dom.window.document.querySelectorAll('button')].filter(node => node.getAttribute('aria-label') === name || node.textContent === name)[index]
  const click = async (node, count = 1) => {
    assert.ok(node, 'the image action is rendered')
    await act(async () => { for (let index = 0; index < count; index++) node.click() })
  }
  const changeLocale = async active => {
    await act(async () => {
      localeSnapshot = { ...localeSnapshot, active, revision: localeSnapshot.revision + 1 }
      for (const listener of localeListeners) listener()
    })
    await render()
  }
  const emitState = async value => { await act(async () => { for (const listener of stateListeners) listener(value) }) }
  return { document: dom.window.document, button, click, render, saves, panels, browserCalls, slots, nativeLocales, changeLocale, queries, nativeCalls, emitState }
}

function replySnapshot({ multi = false, error = false, incomplete = false } = {}) {
  const result = (callId, sessionId, assetIds) => ({
    kind: 'tool-result', seq: 6, time: 1000, callId, name: 'myarthub_generate_image',
    call: { name: 'myarthub_generate_image', argsRaw: '{"prompt":"fixture"}' },
    args: {}, callTime: 500, content: [], isError: false,
    meta: { sessionId, taskId: callId, state: 'succeeded', images: assetIds.map(id => image(id, 'a')) }, subCalls: [],
  })
  const nodes = [
    { key: 'old-tool', kind: 'tool-call', location: { kind: 'step', turn: { turn: 1 } }, visibility: 'hidden',
      data: { root: result('old-call', 'session-a', ['old-asset']) } },
    { key: 'old-tail', kind: 'turn-tail', location: { kind: 'turn', turn: { turn: 1 } }, visibility: 'visible',
      data: { turn: 1, closing: { finalNode: { messageId: 'old-reply' } } } },
    { key: 'new-tool', kind: 'tool-call', location: { kind: 'step', turn: { turn: 2 } }, visibility: 'hidden',
      data: { root: { ...result('new-call', 'session-a', multi ? ['new-asset-a', 'new-asset-b'] : ['new-asset-a']), isError: error } } },
    { key: 'new-tail', kind: 'turn-tail', location: { kind: 'turn', turn: { turn: 2 } }, visibility: 'visible',
      data: { turn: 2, closing: incomplete ? null : { finalNode: { messageId: 'new-reply' } } } },
  ]
  const map = new Map(nodes.map(node => [node.key, node]))
  return {
    order: nodes.filter(node => node.visibility === 'visible').map(node => node.key),
    nodes: { values: () => nodes, get: key => map.get(key) },
    locations: { getTurn: turn => nodes.filter(node => node.data.turn === turn || node.location.turn.turn === turn).map(node => node.key) },
    timeline: { turnOrder: [1, 2], turns: new Map() },
    legacy: { nodes: [], partial: null, runningCalls: [], turnTimings: new Map(), turnEnds: new Map() },
  }
}

for (const [language, label] of [['zh', '下载图片'], ['en', 'Download image']]) {
  test(`${language} closing reply downloads its own image without mounting or opening the folded tool`, async t => {
    const ui = await renderCard(t, { language, reply: { messageId: 'new-reply', snapshot: replySnapshot() } })
    const download = ui.button(label)
    assert.ok(download)
    assert.equal(download.title, label)
    assert.equal(ui.document.querySelector('[data-tool]'), null)
    assert.equal(ui.document.querySelector('[data-action="save-image"]'), null)
    await ui.click(download)
    assert.deepEqual(ui.saves, [['session-a', 'new-asset-a']])
    assert.deepEqual(ui.nativeCalls.filter(action => !['onState', 'state', 'setLocale'].includes(action)), ['saveImage'])
  })
}

test('the desktop plugin leaves draft media to the native attachment rail without a second overlay', async t => {
  const { slots } = await renderCard(t)
  const entries = slots.map(({ options }) => options)
    .filter(({ name }) => name === 'conversation.input.overlay' || name === 'conversation.input.attachments')
  assert.deepEqual(entries.map(({ name, id }) => [name, id]), [])
})

test('historical reply actions never select the latest turn image', async t => {
  const ui = await renderCard(t, { reply: { messageId: 'old-reply', snapshot: replySnapshot() } })
  await ui.click(ui.button('Download image'))
  assert.deepEqual(ui.saves, [['session-a', 'old-asset']])
})

test('PTC child results use their persisted image JSON and deduplicate images within the reply', async t => {
  const snapshot = replySnapshot()
  const root = snapshot.nodes.get('new-tool').data.root
  const child = { ...root, callId: 'child-image', parentCallId: 'ptc-root',
    content: [{ type: 'text', text: JSON.stringify({ ...root.meta, images: [image('new-asset-a', 'a'), image('new-asset-a', 'a'), image('new-asset-b', 'b')] }) }] }
  delete child.meta
  snapshot.nodes.get('new-tool').data.root = { ...root, name: 'ptc', call: { name: 'ptc' }, meta: undefined, subCalls: [child] }
  const ui = await renderCard(t, { reply: { messageId: 'new-reply', snapshot } })
  await ui.click(ui.button('Download image'))
  assert.equal(ui.document.querySelectorAll('[role="menuitem"]').length, 2)
  await ui.click(ui.button('Image 2'))
  assert.deepEqual(ui.saves, [['session-a', 'new-asset-b']])
})

test('PTC image extraction ignores unrelated tools, malformed JSON and unsuccessful results', () => {
  const snapshot = replySnapshot()
  const root = snapshot.nodes.get('new-tool').data.root
  const cases = [
    { ...root, name: 'another_tool', call: { name: 'another_tool' }, content: [{ type: 'text', text: JSON.stringify(root.meta) }] },
    { ...root, content: [{ type: 'text', text: '{broken' }] },
    { ...root, content: [{ type: 'text', text: 'null' }] },
    { ...root, content: [{ type: 'text', text: JSON.stringify({ ...root.meta, state: 'unknown' }) }] },
    { ...root, isError: true, content: [{ type: 'text', text: JSON.stringify(root.meta) }] },
  ]
  for (const child of cases) {
    delete child.meta
    child.parentCallId = 'ptc-root'
    snapshot.nodes.get('new-tool').data.root = { ...root, name: 'ptc', call: { name: 'ptc' }, meta: undefined, subCalls: [child] }
    assert.deepEqual(replyImageAssets(snapshot, 'new-reply'), [])
  }
})

test('multiple reply images open a keyboard-dismissable choice before saving the selected image', async t => {
  const ui = await renderCard(t, { language: 'zh', reply: { messageId: 'new-reply', snapshot: replySnapshot({ multi: true }) } })
  await ui.click(ui.button('下载图片'))
  assert.deepEqual(ui.saves, [])
  assert.equal(ui.document.querySelectorAll('[role="menuitem"]').length, 2)
  assert.ok(ui.document.activeElement.matches('[role="menuitem"]'))
  await act(async () => {
    ui.document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  })
  assert.equal(ui.document.querySelector('[role="menu"]'), null)
  await ui.click(ui.button('下载图片'))
  await ui.click(ui.button('图片 2'))
  assert.deepEqual(ui.saves, [['session-a', 'new-asset-b']])
  assert.equal(ui.document.querySelector('[role="menu"]'), null)
})

test('reply saving disables repeated requests and permits retry after cancellation', async t => {
  const pending = deferred()
  let attempt = 0
  const ui = await renderCard(t, { reply: { messageId: 'new-reply', snapshot: replySnapshot() },
    saveImage: () => ++attempt === 1 ? pending.promise : Promise.resolve({ status: 'saved' }) })
  await ui.click(ui.button('Download image'), 2)
  assert.deepEqual(ui.saves, [['session-a', 'new-asset-a']])
  assert.equal(ui.document.querySelector('[data-action="download-reply-image"]').disabled, true)
  await act(async () => { pending.resolve({ status: 'cancelled' }) })
  assert.match(ui.document.querySelector('[role="status"]').textContent, /Save cancelled/)
  await ui.click(ui.button('Download image'))
  assert.equal(ui.saves.length, 2)
  assert.match(ui.document.querySelector('[role="status"]').textContent, /Image saved/)
})

test('reply save errors remain localized and do not expose native details', async t => {
  const ui = await renderCard(t, { language: 'zh', reply: { messageId: 'new-reply', snapshot: replySnapshot() },
    saveImage: async () => { throw new Error('private-native-path-and-token') } })
  await ui.click(ui.button('下载图片'))
  assert.equal(ui.document.querySelector('[role="alert"]').textContent, '图片保存失败')
  assert.equal(ui.document.body.textContent.includes('private-native-path-and-token'), false)
})

for (const [name, options, messageId] of [
  ['failed image tool', { error: true }, 'new-reply'],
  ['unfinished turn', { incomplete: true }, 'new-reply'],
  ['unrelated reply', {}, 'missing-reply'],
]) {
  test(`${name} does not borrow images from a different reply`, async t => {
    const ui = await renderCard(t, { reply: { messageId, snapshot: replySnapshot(options) } })
    assert.equal(ui.document.querySelector('[data-action="download-reply-image"]'), null)
    assert.deepEqual(ui.saves, [])
  })
}

for (const language of ['en', 'zh']) {
  test(`${language} image cards expose accessible localized save controls and open the desktop panels without private references`, async t => {
    const ui = await renderCard(t, { language }), text = labels[language]
    assert.equal(ui.document.querySelectorAll('img').length, 2)
    const save = ui.document.querySelector('[data-action="save-image"]')
    assert.ok(save, 'each image has a save control')
    assert.equal(save.getAttribute('title'), text.save)
    assert.equal(save.getAttribute('aria-label'), text.save)
    assert.ok(save.querySelector('svg'), 'the existing public download icon is rendered')
    await ui.click(ui.button(text.video))
    assert.deepEqual(ui.panels, ['myarthub-videos'])
    await ui.click(ui.button(text.canvas, 1))
    assert.deepEqual(ui.browserCalls, [])
    assert.deepEqual(ui.panels, ['myarthub-videos','myarthub-canvas'])
    assert.deepEqual(ui.saves, [])
  })
}

for (const [panel,label] of [['myarthub-images','图像'],['myarthub-videos','视频'],['myarthub-canvas','素材库']]) {
  test(panel + ' mounts the native plugin and closes only on request', async t => {
    const ui = await renderCard(t, { panel })
    assert.equal(ui.document.body.style.getPropertyValue('--dsw-alias-bg-base'),'#f7f3e8','old brandTheme:false cannot remove the product palette')
    assert.equal(ui.document.querySelector('h1').textContent,label)
    assert.deepEqual(ui.browserCalls, [])
    assert.deepEqual(ui.panels, [])
    const entries = ui.slots.filter(slot => slot.options.name === 'sidebar.panellist')
    assert.deepEqual(entries.sort((a, b) => a.options.order - b.options.order).map(slot => slot.options.id),
      ['prism-usage', 'myarthub-images', 'myarthub-videos', 'myarthub-canvas'])
    await ui.render()
    assert.equal(ui.browserCalls.length, 0)
    await ui.click(ui.button('返回对话'))
    assert.deepEqual(ui.panels,[null])
  })
}

for(const panel of ['myarthub-images','myarthub-videos']) {
  test(panel+' exposes editable choices and resets unsupported fields after a switch',async t=>{
    const ui=await renderCard(t,{panel})
    const find=selector=>ui.document.querySelector(selector)
    async function select(selector,index) {
      const field=find(selector)
      await act(async()=>{field.selectedIndex=index;field.dispatchEvent(new window.Event('change',{bubbles:true}))})
    }
    await select('#pd-model',1)
    if(panel==='myarthub-images') {
      await ui.click(ui.button('16:9'));await select('#pd-size',1)
      await ui.click(ui.button('高'));await ui.click(ui.button('4 张'))
      assert.equal(find('#pd-size').value,'2560x1440')
      assert.equal(find('#pd-quality [aria-pressed=true]').value,'high')
      assert.equal(find('#pd-n [aria-pressed=true]').value,'4')
      await select('#pd-model',2)
      assert.equal(find('#pd-quality'),null)
      assert.equal(find('#pd-n [aria-pressed=true]').value,'1')
    } else {
      await ui.click(ui.button('1080p'));await ui.click(ui.button('9:16'));await select('#pd-duration',8)
      assert.equal(find('#pd-duration').value,'12')
      assert.equal(find('#pd-ratio [aria-pressed=true]').value,'9:16')
      assert.equal(find('#pd-resolution [aria-pressed=true]').value,'1080p')
      await select('#pd-model',2)
      assert.equal(find('#pd-duration').value,'15')
      assert.match(find('#pd-resolution').textContent,/720p/)
      assert.equal(ui.button('1080p'),undefined)
    }
  })
}

for (const language of ['en', 'zh']) {
  for (const state of ['unknown', 'upload-unknown']) {
    test(`${language} ${state} query failures hide private details and keep the original query available`, async t => {
      const currentTask = { ...task, state, images: [], submission: 'not-submitted' }
      const ui = await renderCard(t, {
        language, currentTask, metadata: { sessionId: 'session-a', operationId: 'operation-a' },
        operationError: new Error('fixture-private-path-and-token'),
      })
      const query = ui.document.querySelector('[data-action="query-image-operation"]')
      await ui.click(query)
      assert.equal(ui.document.body.textContent.includes('fixture-private-path-and-token'), false)
      assert.equal(ui.document.querySelector('[role="status"]').textContent,
        language === 'en' ? 'Could not check the original operation. Try again later.' : '原操作查询失败，请稍后重试')
      assert.equal(ui.document.querySelector('[data-action="query-image-operation"]'), query)
      assert.equal(query.disabled, false)
      assert.deepEqual(ui.queries, [['session-a', 'operation-a']])
      assert.deepEqual(ui.saves, [])
      assert.deepEqual(ui.nativeCalls.filter(action => !['onState', 'state', 'setLocale'].includes(action)), ['imageOperation'])
      assert.equal(ui.document.querySelector('[data-action="save-image"]'), null)
      assert.match(ui.document.body.textContent,
        state === 'upload-unknown'
          ? language === 'en' ? /Upload result unknown; edit not submitted/ : /上传结果待确认，尚未提交编辑/
          : language === 'en' ? /Result unknown; not resubmitted/ : /结果待确认，未重新生成/)
    })
  }
}

const partialBatch = {
  ...task, taskId: undefined, batchId: 'operation-a', state: 'partial', requestedCount: 3, count: 3, succeededCount: 1,
  recoverable: true, images: [{ assetId: 'asset-a', previewUnavailable: true }],
  children: [
    { operationId: 'child-a', state: 'succeeded', images: [{ assetId: 'asset-a' }] },
    { operationId: 'child-b', state: 'failed', images: [] },
    { operationId: 'child-c', state: 'unknown', images: [] },
  ],
}

for (const language of ['en', 'zh']) {
  test(`${language} one partial batch card retains asset-only saving and queries the original root`, async t => {
    const ui = await renderCard(t, { language, currentTask: partialBatch, metadata: partialBatch, operationResult: partialBatch })
    assert.equal(ui.document.querySelectorAll('.mah-card').length, 1)
    assert.equal(ui.document.querySelector('.mah-card').getAttribute('role'), null)
    assert.match(ui.document.body.textContent, language === 'en' ? /Partially completed/ : /部分完成/)
    assert.match(ui.document.body.textContent, language === 'en' ? /Preview unavailable; original image can be downloaded/ : /预览暂不可用，可下载原图/)
    assert.equal(ui.document.querySelectorAll('img').length, 0)
    assert.equal(ui.document.querySelectorAll('[data-action="save-image"]').length, 1)
    await ui.click(ui.button(labels[language].save))
    assert.deepEqual(ui.saves, [['session-a', 'asset-a']])
    await ui.click(ui.document.querySelector('[data-action="query-image-operation"]'))
    assert.deepEqual(ui.queries, [['session-a', 'operation-a'], ['session-a', 'operation-a']])
    await ui.emitState({ tasks: [{ ...partialBatch, state: 'running', images: [] }], brandTheme: false })
    assert.match(ui.document.body.textContent, language === 'en' ? /Partially completed/ : /部分完成/)
    assert.equal(ui.document.querySelectorAll('[data-action="save-image"]').length, 1)
  })

  test(`${language} recorded JSON batch metadata restores one card and localizes the limit notice`, async t => {
    const recorded = { ...partialBatch, notice: '单次生成最多10张图片' }
    const ui = await renderCard(t, { language, currentTask: null, metadata: null, operationResult: recorded })
    await ui.render({ block: { content: [{ type: 'text', text: JSON.stringify(recorded) }], isError: false } })
    assert.equal(ui.document.querySelectorAll('.mah-card').length, 1)
    assert.equal(ui.document.querySelectorAll('[data-action="save-image"]').length, 1)
    assert.match(ui.document.body.textContent, language === 'en' ? /Each request generates up to 10 images/ : /单次生成最多10张图片/)
    if (language === 'en') assert.equal(ui.document.body.textContent.includes('单次生成最多10张图片'), false)
    assert.deepEqual(ui.queries, [['session-a', 'operation-a']])
  })
}

test('a partial batch JSON result exposes only its successful assets on the closing reply', async t => {
  const snapshot = replySnapshot()
  const block = snapshot.nodes.get('new-tool').data.root
  delete block.meta
  block.content = [{ type: 'text', text: JSON.stringify(partialBatch) }]
  const ui = await renderCard(t, { reply: { messageId: 'new-reply', snapshot } })
  assert.equal(ui.document.querySelectorAll('[data-action="download-reply-image"]').length, 1)
  await ui.click(ui.button('Download image'))
  assert.deepEqual(ui.saves, [['session-a', 'asset-a']])
  assert.equal(ui.document.querySelector('.mah-card'), null)
})

const pendingBatch = { ...partialBatch, state: 'unknown', images: [], succeededCount: 0, children: [] }
const completedBatch = { ...partialBatch, state: 'succeeded', succeededCount: 3, recoverable: false,
  images: [image('asset-a', 'a'), image('asset-b', 'b'), image('asset-c', 'c')], children: [] }

test('a historical unknown batch restores from local receipts with no provider lookup', async t => {
  let reads = 0
  const ui = await renderCard(t, { currentTask: null, metadata: pendingBatch, localResult: () => { reads++; return completedBatch },
    operationError: new Error('a live query is not allowed') })
  assert.equal(reads, 1)
  assert.equal(ui.queries.length, 1)
  assert.equal(ui.document.querySelectorAll('img').length, 3)
  assert.equal(ui.document.querySelector('[data-action="query-image-operation"]'), null)
  await ui.click(ui.button('Save locally', 2))
  assert.deepEqual(ui.saves, [['session-a', 'asset-c']])
  await ui.render({ sessionId: 'session-b' })
  assert.equal(ui.document.querySelectorAll('[data-action="save-image"]').length, 0)
  assert.equal(ui.queries.length, 1)
})

test('a resolved query with child errors reports safe failure and never loses already available images', async t => {
  const manual = deferred()
  const ui = await renderCard(t, { currentTask: null, metadata: pendingBatch, localResult: () => partialBatch, operationResult: manual.promise })
  const query = ui.button('Check original task')
  await ui.click(query, 2)
  assert.equal(query.disabled, true)
  assert.equal(ui.queries.length, 2)
  await act(async () => { manual.resolve({ ...partialBatch, children: [{ state: 'unknown', error: 'private-fixture' }] }); await manual.promise })
  assert.equal(query.disabled, false)
  assert.match(ui.document.body.textContent, /Could not check the original operation/)
  assert.doesNotMatch(ui.document.body.textContent, /private-fixture/)
  assert.equal(ui.document.querySelectorAll('[data-action="save-image"]').length, 1)
  await ui.emitState({ tasks: [completedBatch] })
  assert.equal(ui.document.querySelectorAll('[data-action="save-image"]').length, 3)
  assert.equal(ui.document.querySelector('[data-action="query-image-operation"]'), null)
  assert.doesNotMatch(ui.document.body.textContent, /Could not check the original operation/)
})

test('a folded error reply uses its own recovered batch, never an adjacent session or stale preview', async t => {
  const snapshot = replySnapshot({ error: true })
  snapshot.nodes.get('new-tool').data.root.meta = pendingBatch
  const ui = await renderCard(t, { reply: { messageId: 'new-reply', snapshot }, currentTask: { ...completedBatch, sessionId: 'other' },
    localResult: () => partialBatch })
  assert.equal(ui.queries.length, 1)
  await ui.click(ui.button('Download image'))
  assert.deepEqual(ui.saves, [['session-a', 'asset-a']])
  await ui.emitState({ tasks: [completedBatch] })
  await ui.click(ui.button('Download image'))
  assert.equal(ui.document.querySelectorAll('[role="menuitem"]').length, 3)
  await ui.click(ui.button('Image 3'))
  assert.deepEqual(ui.saves.at(-1), ['session-a', 'asset-c'])
  await ui.render({ sessionId: 'other' })
  assert.equal(ui.button('Download image'), undefined)
  assert.equal(ui.queries.length, 1)
})

test('a manual read takes precedence over a delayed local snapshot', async t => {
  const original = deferred()
  const ui = await renderCard(t, { currentTask: null, metadata: pendingBatch, localResult: () => original.promise, operationResult: completedBatch })
  await ui.click(ui.button('Check original task'))
  await act(async () => { original.resolve(pendingBatch); await original.promise })
  assert.equal(ui.document.querySelectorAll('[data-action="save-image"]').length, 3)
  assert.equal(ui.queries.length, 2)
  assert.equal(ui.document.querySelector('[data-action="query-image-operation"]'), null)
})

test('saving disables only the selected image and deduplicates rapid clicks without generating a task', async t => {
  const result = deferred()
  const ui = await renderCard(t, { saveImage: () => result.promise })
  const first = ui.button(labels.en.save), second = ui.button(labels.en.save, 1)
  await ui.click(first, 2)
  assert.deepEqual(ui.saves, [['session-a', 'asset-a']])
  assert.equal(first.disabled, true)
  assert.equal(second.disabled, false)
  assert.equal(ui.button(labels.en.video).disabled, false)
  assert.match(first.getAttribute('aria-label'), /Saving image/)
  assert.equal(ui.document.querySelectorAll('[role="status"]').length, 0)
  await act(async () => { result.resolve({ status: 'saved' }); await result.promise })
  assert.equal(first.disabled, false)
  assert.equal(first.parentElement.parentElement.querySelector('[role="status"]').textContent, labels.en.saved)
  assert.equal(second.parentElement.parentElement.querySelector('[role="status"]'), null)
})

test('cancelled saves show local non-error feedback and can be retried', async t => {
  const ui = await renderCard(t, { language: 'zh', saveImage: async () => ({ status: 'cancelled' }) })
  await ui.click(ui.button(labels.zh.save))
  assert.equal(ui.document.querySelector('[role="status"]').textContent, labels.zh.cancelled)
  assert.equal(ui.document.querySelector('[role="alert"]'), null)
  assert.equal(ui.button(labels.zh.save).disabled, false)
  await ui.click(ui.button(labels.zh.save))
  assert.deepEqual(ui.saves, [['session-a', 'asset-a'], ['session-a', 'asset-a']])
})

test('failed saves show a localized local error without leaking native details to other images', async t => {
  const ui = await renderCard(t, { saveImage: async () => { throw new Error('fixture-private-path-and-token') } })
  await ui.click(ui.button(labels.en.save))
  const error = ui.document.querySelector('[role="alert"]')
  assert.ok(error)
  assert.equal(error.textContent, labels.en.failed)
  assert.equal(ui.document.body.textContent.includes('fixture-private-path-and-token'), false)
  assert.equal(ui.button(labels.en.save).disabled, false)
  assert.equal(ui.button(labels.en.save, 1).parentElement.parentElement.querySelector('[role="alert"]'), null)
})

test('checking an uncertain original operation restores images without a save or submission', async t => {
  const currentTask = { ...task, state: 'unknown', images: [] }
  const ui = await renderCard(t, { currentTask })
  await ui.click(ui.button('Check original task'))
  assert.equal(ui.document.querySelectorAll('img').length, 1)
  assert.ok(ui.button(labels.en.save))
  assert.deepEqual(ui.saves, [])
})

test('native dialogs follow the initial locale and later language changes without granting image approval', async t => {
  const ui = await renderCard(t, { language: 'zh' })
  assert.deepEqual(ui.nativeLocales, ['zh'])
  await ui.changeLocale('en')
  assert.deepEqual(ui.nativeLocales, ['zh', 'en'])
  assert.ok(ui.button(labels.en.save))
  await ui.changeLocale('en')
  assert.deepEqual(ui.nativeLocales, ['zh', 'en'])
  await ui.changeLocale('fr')
  assert.deepEqual(ui.nativeLocales, ['zh', 'en'])
  assert.deepEqual(ui.saves, [])
})

for (const language of ['en', 'zh']) {
  test(`${language} uncertain upload cards query the original receipt and stop before dispatching an edit`, async t => {
    const currentTask = { ...task, state: 'upload-unknown', images: [], submission: 'not-submitted' }
    const ui = await renderCard(t, {
      language, currentTask, metadata: { sessionId: 'session-a', operationId: 'operation-a' },
      operationResult: { ...currentTask, state: 'uploaded' },
    })
    assert.match(ui.document.body.textContent, language === 'en' ? /Upload result unknown; edit not submitted/ : /上传结果待确认，尚未提交编辑/)
    assert.equal(ui.document.querySelector('.mah-card').getAttribute('role'), null)
    await ui.click(ui.button(language === 'en' ? 'Check original upload' : '查询原上传'))
    assert.deepEqual(ui.queries, [['session-a', 'operation-a']])
    assert.match(ui.document.body.textContent, language === 'en' ? /Source uploaded; edit not submitted/ : /原图已上传，编辑尚未提交/)
    assert.equal(ui.document.querySelector('.mah-card').getAttribute('role'), null)
    assert.equal(ui.document.querySelector('[data-action="query-image-operation"]'), null)
    assert.deepEqual(ui.saves, [])
  })
}

test('a historical card only assigns the local preview URL on intersection', async t => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'IntersectionObserver')
  const observed = new Map()
  Object.defineProperty(globalThis, 'IntersectionObserver', { configurable: true, value: class {
    constructor(callback) { this.callback = callback }
    observe(element) { this.element = element; observed.set(element, this.callback) }
    disconnect() { observed.delete(this.element) }
  } })
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'IntersectionObserver', original)
    else delete globalThis.IntersectionObserver
  })
  const ui = await renderCard(t, {})
  const [one, two] = ui.document.querySelectorAll('img')
  assert.equal(one.hasAttribute('src'), false)
  observed.get(one)([{ isIntersecting: false }])
  assert.equal(one.hasAttribute('src'), false)
  observed.get(one)([{ isIntersecting: true }])
  assert.equal(one.src, task.images[0].url)
  assert.equal(two.hasAttribute('src'), false)
  assert.equal(observed.has(one), false)
})
