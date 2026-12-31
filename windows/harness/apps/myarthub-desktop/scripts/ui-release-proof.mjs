/** Isolated Electron integration qualification. All remote endpoints and billing are local fixtures. */
import { app, BrowserWindow, webContents, safeStorage, dialog, Menu, shell } from 'electron'
import { createServer } from 'node:http'
import { readFile, writeFile, mkdir, mkdtemp, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, dirname, extname } from 'node:path'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { AccountVault } from '../src/vault.mjs'
import { createImageWireFixture } from './image-wire-fixture.mjs'
import { assertImageCardLayout, classifyUploadedEdit } from './image-proof-assertions.mjs'
async function qualify() {
assert.ok((await readFile(new URL('../lib/main.mjs', import.meta.url), 'utf8')).includes('http://127.0.0.1:43995'), 'Build the fixture variant before isolated UI qualification')
const output = resolve(process.argv[2] ?? '../desktop-review-20261007/ui-proof')
await mkdir(output, { recursive: true })
const isolated = await mkdtemp(join(tmpdir(), 'myarthub-ui-release-'))
app.setPath('appData', isolated)
const fixture = { credential: 'mahd_' + 'f'.repeat(43), account: { id: 'fixture-account', name: '验收账号', email: 'fixture@desktop.test.invalid' }, expiresAt: '2099-01-01T00:00:00.000Z' }
const release = JSON.parse(await readFile(new URL('../resources/official-models.json', import.meta.url), 'utf8'))
const browserErrors = [], nativeDialogs = [], toolCalls = [], layouts = [], browserEntries = []
let proofStep = 'startup'
let modelCalls = 0, confirmations = 0, nextToolArguments = { prompt: 'A local fixture image' }
const png = await readFile(new URL('../resources/icon.png', import.meta.url))
const sseEvent = (type, data) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`
const wire = createImageWireFixture({ credential: fixture.credential, png, release, account: fixture.account,
  variantId: release.content.defaults.image, origin: 'http://127.0.0.1:43995',
  lostResult: process.argv.includes('--lost-result'), lostUpload: process.argv.includes('--lost-upload'), lostEditResult: process.argv.includes('--lost-edit-result') })
const requests = wire.requests
shell.openExternal = async value => {
  const url = new URL(value)
  assert.equal(url.origin, wire.origin)
  assert.equal(url.pathname, '/api/desktop/browser-entry')
  assert.equal(url.searchParams.get('ticket'), 't'.repeat(43))
  const response = await fetch(url, { headers: { origin: wire.origin } })
  assert.equal(response.status, 200)
  const destination = new URL(response.url)
  assert.equal(destination.origin, wire.origin)
  browserEntries.push({ path: destination.pathname, ticket: requests.findLast(request => request.path === '/api/desktop/page-ticket')?.body })
}
const mock = createServer(async (request, response) => {
  const chunks = []; for await (const chunk of request) chunks.push(chunk)
  const path = new URL(request.url, 'http://127.0.0.1').pathname
  response.setHeader('content-type', 'application/json')
  if (path === '/api/desktop/v1/responses') {
    assert.equal(request.headers.authorization, 'Bearer ' + fixture.credential)
    requests.push({ method: request.method, path })
    modelCalls++
    const isTool = modelCalls % 2 === 1
    const tool = { type: 'function_call', id: 'fc_fixture_' + modelCalls, call_id: 'call_fixture_image_' + modelCalls, name: 'myarthub_generate_image', arguments: JSON.stringify(nextToolArguments) }
    if (isTool) toolCalls.push({ callId: `${tool.call_id}|${tool.id}`, wireCallId: tool.call_id, arguments: structuredClone(nextToolArguments) })
    const message = { type: 'message', id: 'msg_fixture_' + modelCalls, role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'Fixture completed.', annotations: [] }] }
    const item = isTool ? tool : message
    const complete = { id: 'resp_fixture_' + modelCalls, status: 'completed', output: [item], usage: { input_tokens: 10, output_tokens: 10, total_tokens: 20, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } }
    response.setHeader('content-type', 'text/event-stream')
    response.end(sseEvent('response.created', { response: { ...complete, status: 'in_progress', output: [] } })
      + sseEvent('response.output_item.added', { output_index: 0, item: isTool ? { ...tool, arguments: '' } : { ...message, content: [] } })
      + (isTool ? sseEvent('response.function_call_arguments.delta', { item_id: tool.id, output_index: 0, delta: tool.arguments }) : sseEvent('response.output_text.delta', { item_id: message.id, output_index: 0, content_index: 0, delta: 'Fixture completed.' }))
      + sseEvent('response.output_item.done', { output_index: 0, item }) + sseEvent('response.completed', { response: complete }))
  }
  else if (path === '/videos' || path.startsWith('/canvas')) { response.setHeader('content-type', 'text/html'); response.end('<!doctype html><title>Local creative fixture</title><body style="background:#f5f2e9;font:20px system-ui;padding:24px">MyArtHub · ' + path + '</body>') }
  else await wire.handleNode(request, response, Buffer.concat(chunks))
})
await new Promise(resolve => mock.listen(43995, '127.0.0.1', resolve))
await app.whenReady()
const data = join(isolated, 'MyArtHub-Desktop-Proof')
await mkdir(data, { recursive: true })
await new AccountVault(join(data, 'account.enc'), safeStorage).save(fixture)
const home = join(data, 'accounts', createHash('sha256').update(fixture.account.id).digest('hex'), 'dsh-home')
const documents = join(isolated, 'documents')
await mkdir(home, { recursive: true }); await mkdir(documents, { recursive: true })
await writeFile(join(home, 'cordis.patch.yml'), JSON.stringify([{ id: 'workspace-controller', config: { documentsDirectory: documents } }]))
app.on('will-quit', event => { event.preventDefault(); mock.close(() => app.exit(process.exitCode ?? 0)) })
app.on('web-contents-created', (_event, contents) => {
  contents.on('console-message', (...args) => {
    const message = typeof args[1] === 'object' ? args[1]?.message : args[2]
    if (typeof message === 'string' && /error|failed|not found|not registered|cannot|invalid|missing/i.test(message)) browserErrors.push(message.slice(0, 350))
  })
})
const wait = async (predicate, label, milliseconds = 120000) => {
  const started = Date.now()
  while (Date.now() - started < milliseconds) { const result = await predicate(); if (result) return result; await new Promise(resolve => setTimeout(resolve, 150)) }
  throw new Error('Qualification timed out: ' + label)
}
const screenshotRetries = []
const capture = async (contents, name) => {
  proofStep = 'screenshot ' + name
  const image = await wait(async () => {
    try {
      const frame = await contents.capturePage(undefined, { stayAwake: true })
      if (!frame.isEmpty()) return frame
      screenshotRetries.push({ name, reason: 'empty frame' })
    } catch (error) {
      if (!/^(UnknownVizError|VizSentEmptyBitmap|Frame Gone)$/.test(error.message)) throw error
      screenshotRetries.push({ name, reason: error.message })
    }
    return false
  }, 'nonempty screenshot ' + name, 10000)
  await writeFile(join(output, name + '.png'), image.toPNG())
}
dialog.showErrorBox = (title, message) => { browserErrors.push(title + ': ' + message) }
dialog.showMessageBox = async (_window, options) => {
  if (typeof options?.checkboxLabel === 'string' && options.checkboxLabel.includes('10')) {
    assert.equal(options.checkboxChecked, false)
    assert.equal(options.defaultId, 1)
    assert.equal(options.cancelId, 1)
    confirmations++
    nativeDialogs.push({ title: options.title, message: options.message, checkboxLabel: options.checkboxLabel, checkboxChecked: options.checkboxChecked })
    return { response: 0, checkboxChecked: confirmations === 1 }
  }
  return { response: 1, checkboxChecked: false }
}
let saveMode = 'cancel', saveRelease, saveOptions, saveDialogCalls = 0
const savedPath = join(output, 'saved-original-' + createHash('sha256').update(isolated).digest('hex').slice(0, 12) + '.png')
await assert.rejects(readFile(savedPath), { code: 'ENOENT' })
dialog.showSaveDialog = async (_window, options) => {
  saveDialogCalls++
  saveOptions = options
  assert.equal(dirname(options.defaultPath), app.getPath('downloads'))
  assert.equal(extname(options.defaultPath), '.png')
  if (saveMode === 'cancel') return { canceled: true }
  if (saveMode === 'failure') throw new Error('Local fixture save failure')
  return new Promise(resolve => { saveRelease = () => resolve({ canceled: false, filePath: savedPath }) })
}
const deadline = setTimeout(() => { console.error('UI qualification deadline'); app.exit(1) }, 420000)
try {
  await import('../lib/main.mjs')
  const window = await wait(() => BrowserWindow.getAllWindows()[0], 'main window')
  const workspace = await wait(() => webContents.getAllWebContents().find(contents => {
    try { const url = new URL(contents.getURL()); return url.hostname === '127.0.0.1' && url.port !== '43995' && url.port !== '43996' } catch (error) { return false }
  }), 'original DSH workspace')
  await wait(() => workspace.executeJavaScript(`Boolean(document.querySelector('.mah-account'))`), 'MyArtHub sidebar contribution')
  await wait(() => window.webContents.executeJavaScript(`window.myarthub.state().then(s=>s.startup?.stage==='ready')`), 'visible workspace startup')
  proofStep = 'workspace projection'
  window.show(); window.focus(); workspace.focus()
  assert.equal(window.isMenuBarVisible(), false)
  const workspaceView = window.contentView.children.find(view => view.webContents === workspace)
  assert.ok(workspaceView.getVisible()); assert.ok(workspaceView.getBounds().width > 0 && workspaceView.getBounds().height > 0)
  const projection = await workspace.executeJavaScript(`({ buttons:[...document.querySelectorAll('button')].map(b=>b.getAttribute('aria-label')||b.textContent), background:getComputedStyle(document.body).getPropertyValue('--dsw-alias-bg-base'), nativeApi:typeof window.myarthub?.imageTask })`)
  assert.ok(projection.buttons.includes('视频'))
  assert.ok(projection.buttons.includes('画布'))
  assert.equal(projection.nativeApi, 'function')
  assert.match(projection.background, /f5f2e9|171716/)
  assert.ok(!Menu.getApplicationMenu() || Menu.getApplicationMenu().items.every(item => item.visible === false))
  await wait(() => workspace.executeJavaScript(`document.querySelector('[data-composer-input]')?.getAttribute('contenteditable')==='true'`), 'initial workspace')
  proofStep = 'initial preview notice'
  await wait(() => workspace.executeJavaScript(`(()=>{if(!document.body.innerText.includes('预览版说明'))return true;const intro=[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='继续');if(intro&&!intro.disabled)intro.click();return false})()`), 'initial preview notice dismissed')
  await writeFile(join(output, 'initial-window.json'), JSON.stringify({
    bounds: window.getBounds(), contentSize: window.getContentSize(), visible: window.isVisible(),
    zoom: workspace.getZoomFactor(), renderer: await workspace.executeJavaScript(`({width:innerWidth,height:innerHeight,devicePixelRatio,visibility:document.visibilityState})`),
  }, null, 2))
  await capture(workspace, 'workspace')
  proofStep = 'account menu and browser entry'
  await workspace.executeJavaScript(`document.querySelector('.mah-account').click()`)
  await wait(() => workspace.executeJavaScript(`document.body.textContent.includes('更新模型配置') && document.body.textContent.includes('恢复官方推荐') && document.body.textContent.includes('退出登录')`), 'account menu')
  await capture(workspace, 'account-menu')
  await workspace.executeJavaScript(`document.querySelector('.mah-account').click(); [...document.querySelectorAll('button')].find(b=>b.getAttribute('aria-label')==='视频').click()`)
  const workspaceUrl = workspace.getURL()
  await wait(() => browserEntries.length === 1, 'default browser video entry')
  assert.equal(browserEntries[0].path, '/videos')
  assert.deepEqual(browserEntries[0].ticket, { path: '/videos' })
  assert.equal(workspace.getURL(), workspaceUrl)
  assert.ok(!webContents.getAllWebContents().some(contents => contents.getURL().startsWith(wire.origin)))
  assert.ok(window.contentView.children.some(view => view.webContents === workspace && view.getVisible()))
  await workspace.executeJavaScript(`[...document.querySelectorAll('button')].find(b=>b.getAttribute('aria-label')==='设置'||b.textContent.trim()==='设置').click()`)
  await wait(() => workspace.executeJavaScript(`Boolean([...document.querySelectorAll('button[aria-haspopup="menu"]')].find(b=>/^(中文|English)$/.test(b.textContent.trim())))`), 'original settings after browser entry')
  await workspace.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' }); await workspace.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' })
  await capture(workspace, 'video-sidebar')
  await workspace.executeJavaScript(`const intro=[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='继续'); if(intro && document.body.innerText.includes('预览版说明')) intro.click()`)
  await wait(() => workspace.executeJavaScript(`!document.body.innerText.includes('预览版说明')`), 'original DSH preview notice')
  await wait(() => workspace.executeJavaScript(`document.querySelector('[data-composer-input]')?.getAttribute('contenteditable')==='true'`), 'workspace selection')
  proofStep = 'image workflow'
  const nativeState = () => window.webContents.executeJavaScript(`window.myarthub.state()`)
  const send = async (text, args) => {
    nextToolArguments = args
    const before = modelCalls
    const firstTool = toolCalls.length
    await wait(() => workspace.executeJavaScript(`document.querySelector('[data-composer-input]')?.getAttribute('contenteditable')==='true'`), 'editable original composer')
    await workspace.executeJavaScript(`document.querySelector('[data-composer-input]').focus()`, true)
    await workspace.insertText(text)
    await wait(() => workspace.executeJavaScript(`Boolean([...document.querySelectorAll('button')].find(b=>/^(发送消息|Send message)$/.test(b.getAttribute('aria-label'))&&!b.disabled))`), 'composer input', 10000)
    await workspace.executeJavaScript(`[...document.querySelectorAll('button')].find(b=>/^(发送消息|Send message)$/.test(b.getAttribute('aria-label'))).click()`)
    await wait(() => modelCalls >= before + 2, 'original tool round completed', 60000)
    await wait(() => workspace.executeJavaScript(`!document.querySelector('button[aria-label="停止生成"],button[aria-label="Stop generating"]') && Boolean([...document.querySelectorAll('button')].find(b=>/^(发送消息|Send message)$/.test(b.getAttribute('aria-label'))))`), 'original round settled', 30000)
    return toolCalls[firstTool]
  }
  const cardExpression = callId => `[...document.querySelectorAll('[data-chat-call-id]')].find(node=>node.getAttribute('data-chat-call-id')===${JSON.stringify(callId)})?.querySelector('.mah-card')`
  const replyExpression = callId => `(()=>{const turn=(${cardExpression(callId)})?.closest('[data-chat-turn]')?.getAttribute('data-chat-turn');return document.querySelector('[data-turn-tail="'+turn+'"] [data-action="download-reply-image"]')})()`
  const replyLayouts = []
  const captureReply = async (name, callId) => {
    proofStep = name
    await wait(() => workspace.executeJavaScript(`Boolean(${replyExpression(callId)})`), 'final reply image download')
    await workspace.executeJavaScript(`(()=>{
      const card=${cardExpression(callId)},turn=card.closest('[data-chat-turn]').getAttribute('data-chat-turn');
      const process=[...document.querySelectorAll('button[data-turn-process]')].find(button=>button.getAttribute('data-turn-process')===turn);
      if(process?.getAttribute('aria-expanded')==='true')process.click();
      const button=${replyExpression(callId)};button.focus();button.scrollIntoView({block:'center'});
    })()`)
    await wait(() => workspace.executeJavaScript(`(()=>{
      const button=${replyExpression(callId)};button.scrollIntoView({block:'center',behavior:'instant'});
      const rect=button.getBoundingClientRect(),hit=document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2);
      return Boolean(hit&&button.contains(hit));
    })()`), 'reply download scroll settled', 10000)
    await workspace.executeJavaScript(`new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))`)
    const layout = await workspace.executeJavaScript(`(()=>{
      const button=${replyExpression(callId)},tail=button.closest('[data-turn-tail]'),card=${cardExpression(callId)},rect=button.getBoundingClientRect();
      const hit=document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2);
      return {name:${JSON.stringify(name)},callId:${JSON.stringify(callId)},viewport:{width:innerWidth,height:innerHeight},
        label:button.getAttribute('aria-label'),folded:Boolean(card.closest('[hidden]')),visibleAtCenter:Boolean(hit&&button.contains(hit)),
        controls:[...tail.querySelectorAll('button,.mah-reply-save-feedback')].map(node=>{const r=node.getBoundingClientRect();return {label:node.getAttribute('aria-label')||node.textContent,x:r.x,y:r.y,width:r.width,height:r.height,
          inViewport:r.left>=-1&&r.right<=innerWidth+1&&r.top>=-1&&r.bottom<=innerHeight+1,textFits:node.scrollWidth<=node.clientWidth+1}})};
    })()`)
    assert.equal(layout.folded, true, 'reply download does not require expanded tools')
    assert.equal(layout.visibleAtCenter, true, 'reply download is visible and unobstructed')
    assert.ok(layout.controls.every(control => control.inViewport && control.textFits), 'reply controls fit the viewport')
    replyLayouts.push(layout)
    await capture(workspace, name)
  }
  const revealCard = async callId => {
    await wait(() => workspace.executeJavaScript(`(()=>{
      const card=${cardExpression(callId)};if(!card)return false;
      const turn=card.closest('[data-chat-turn]')?.getAttribute('data-chat-turn');
      const outer=[...document.querySelectorAll('button[data-turn-process]')].find(button=>button.getAttribute('data-turn-process')===turn);
      if(outer?.getAttribute('aria-expanded')==='false'&&!outer.disabled){outer.click();return false}
      const group=card.closest('[data-step-process]'),body=group?.querySelector('[data-step-process-body]');
      if(body?.hasAttribute('hidden')){const inner=group.querySelector('button[data-process-activity]');if(inner?.getAttribute('aria-expanded')==='false')inner.click();return false}
      return !card.closest('[hidden]')&&[...card.querySelectorAll('img')].every(image=>image.complete&&image.naturalWidth>0)
    })()`), 'visible original image call')
    let visibleSamples = 0
    await wait(async () => {
      const visible = await workspace.executeJavaScript(`(async()=>{
        const card=${cardExpression(callId)},actions=card.querySelector('.mah-actions')||card;
        actions.scrollIntoView({block:'center',behavior:'instant'});
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
        return [...actions.querySelectorAll('button,.mah-save-feedback')].every(node=>{
          const rect=node.getBoundingClientRect(),hit=document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2);
          return Boolean(hit&&node.contains(hit));
        });
      })()`)
      visibleSamples = visible ? visibleSamples + 1 : 0
      return visibleSamples >= 4
    }, 'image controls visible after original process scrolling', 10000)
  }
  const clickCard = async label => {
    const callId = await workspace.executeJavaScript(`(()=>{const cards=[...document.querySelectorAll('.mah-card')];const button=cards.reverse().flatMap(card=>[...card.querySelectorAll('button')]).find(b=>${label}.test(b.getAttribute('aria-label')||b.title||b.textContent));if(!button)throw new Error('Image card action absent');return button.closest('[data-chat-call-id]').getAttribute('data-chat-call-id')})()`)
    await revealCard(callId)
    return workspace.executeJavaScript(`(()=>{const button=[...(${cardExpression(callId)}).querySelectorAll('button')].find(b=>${label}.test(b.getAttribute('aria-label')||b.title||b.textContent));button.click()})()`)
  }
  const clickAction = async (callId, action) => {
    await revealCard(callId)
    return workspace.executeJavaScript(`(()=>{const card=${cardExpression(callId)},button=card?.querySelector('[data-action="${action}"]');if(!button)throw new Error('Target card action absent');button.click()})()`)
  }
  const captureLayout = async (name, expected) => {
    const view = (await nativeState()).tasks.find(task => task.callId === expected.callId)
    assert.ok(view?.images.some(image => image.assetId === expected.assetId), 'layout must target the specified owned image')
    await wait(() => workspace.executeJavaScript(`Boolean(${cardExpression(expected.callId)}?.querySelector('[data-action="save-image"]'))`), 'specified image card')
    await revealCard(expected.callId)
    const bounds = await workspace.executeJavaScript(`(()=>{const card=${cardExpression(expected.callId)},box=card.getBoundingClientRect(),save=card.querySelector('[data-action="save-image"]');return {name:${JSON.stringify(name)},callId:card.closest('[data-chat-call-id]').getAttribute('data-chat-call-id'),assetId:${JSON.stringify(expected.assetId)},locale:document.documentElement.lang,saveLabel:save.getAttribute('aria-label'),saveTitle:save.title,viewport:{width:innerWidth,height:innerHeight},card:{x:box.x,y:box.y,width:box.width,height:box.height},controls:[...card.querySelectorAll('button,.mah-save-feedback,[role="status"],[role="alert"]')].map(node=>{const rect=node.getBoundingClientRect(),hit=document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2);return {label:node.getAttribute('aria-label')||node.textContent,role:node.getAttribute('role'),feedback:node.matches('.mah-save-feedback'),x:rect.x,y:rect.y,width:rect.width,height:rect.height,within:rect.left>=box.left-1&&rect.right<=box.right+1&&rect.top>=box.top-1&&rect.bottom<=box.bottom+1,inViewport:rect.left>=-1&&rect.right<=innerWidth+1&&rect.top>=-1&&rect.bottom<=innerHeight+1,textFits:node.scrollWidth<=node.clientWidth+1,visibleAtCenter:Boolean(hit&&node.contains(hit))}})}})()`)
    assert.equal(bounds.callId, expected.callId)
    assertImageCardLayout(bounds, expected)
    bounds.feedbackState = expected.feedback
    layouts.push(bounds)
    await capture(workspace, name)
  }
  const switchLocale = async locale => {
    await workspace.executeJavaScript(`[...document.querySelectorAll('button')].find(b=>/^(设置|Settings)$/.test(b.getAttribute('aria-label')||b.textContent.trim())).click()`)
    await wait(() => workspace.executeJavaScript(`Boolean([...document.querySelectorAll('button[aria-haspopup="menu"]')].find(b=>/^(中文|English)$/.test(b.textContent.trim())))`), 'original DSH language row')
    await workspace.executeJavaScript(`[...document.querySelectorAll('button[aria-haspopup="menu"]')].find(b=>/^(中文|English)$/.test(b.textContent.trim())).click()`)
    await wait(() => workspace.executeJavaScript(`Boolean([...document.querySelectorAll('[role="menuitem"]')].find(b=>b.textContent.trim()===${JSON.stringify(locale === 'en' ? 'English' : '中文')}))`), 'original DSH language option')
    await workspace.executeJavaScript(`[...document.querySelectorAll('[role="menuitem"]')].find(b=>b.textContent.trim()===${JSON.stringify(locale === 'en' ? 'English' : '中文')}).click()`)
    await workspace.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' }); await workspace.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' })
    await wait(() => workspace.executeJavaScript(`document.documentElement.lang.startsWith(${JSON.stringify(locale)})`), 'DSH locale selected')
  }
  await send('请生成一张本地测试图片', { prompt: 'A local fixture image' })
  if (process.argv.includes('--lost-result')) {
    await wait(async () => (await nativeState()).tasks.some(task => task.state === 'succeeded') ||
      workspace.executeJavaScript(`[...document.querySelectorAll('.mah-card button')].some(b=>b.textContent==='查询原任务')`), 'unknown result recovery')
    if (!(await nativeState()).tasks.some(task => task.state === 'succeeded')) await clickCard('/查询原任务|Check original task/')
    await wait(() => requests.some(request => request.method === 'GET' && request.path.startsWith('/api/desktop/tasks/by-operation/')), 'query of original lost operation')
  }
  await wait(() => workspace.executeJavaScript(`Boolean(document.querySelector('.mah-card img')) && [...document.querySelectorAll('.mah-card button')].some(b=>b.textContent==='带入画布')`), 'image card result', 60000)
  assert.equal(confirmations, 1)
  assert.equal(requests.filter(request => request.method === 'POST' && request.path === '/api/desktop/tasks').length, 1)
  const generated = (await nativeState()).tasks.find(task => task.state === 'succeeded')
  assert.equal(generated.callId, toolCalls[0].callId, 'the locked Responses adapter retains both call and item identifiers')
  const generatedCard = { callId: generated.callId, assetId: generated.images[0].assetId, locale: 'zh', feedback: null }
  if (!process.argv.includes('--lost-result')) {
    await captureReply('reply-download-folded-zh', generated.callId)
    await workspace.executeJavaScript(`(${replyExpression(generated.callId)}).click()`)
    await wait(() => workspace.executeJavaScript(`(${replyExpression(generated.callId)})?.parentElement.textContent.includes('已取消保存')`), 'folded reply save cancellation')
    assert.ok(saveOptions.defaultPath.includes(generated.images[0].assetId), 'reply saves its own original asset')
    const fullSize = window.getSize()
    window.setMinimumSize(480, 480); window.setSize(620, 840)
    await captureReply('reply-download-narrow-zh', generated.callId)
    window.setSize(...fullSize)
  }
  const replySavesBeforeCards = saveDialogCalls
  await captureLayout('image-card', generatedCard)
  assert.equal(generated.operation, 'generate')
  assert.equal(generated.reference, undefined)
  await clickAction(generated.callId, 'save-image')
  await wait(() => workspace.executeJavaScript(`(${cardExpression(generated.callId)})?.textContent.match(/已取消|取消保存|cancelled|canceled/i)`), 'cancelled save feedback')
  await captureLayout('save-cancelled', { ...generatedCard, feedback: 'cancelled' })
  saveMode = 'failure'
  await clickAction(generated.callId, 'save-image')
  await wait(() => workspace.executeJavaScript(`Boolean((${cardExpression(generated.callId)})?.querySelector('.mah-save-feedback[role="alert"]'))`), 'localized failed save feedback')
  await captureLayout('save-failed', { ...generatedCard, feedback: 'failed' })
  const originalSize = window.getSize()
  window.setMinimumSize(480, 480)
  window.setSize(620, 840)
  await captureLayout('save-failed-narrow-zh', { ...generatedCard, feedback: 'failed' })
  window.setSize(...originalSize)
  saveMode = 'pending'
  await clickAction(generated.callId, 'save-image')
  await wait(() => typeof saveRelease === 'function', 'native Save As pending')
  assert.ok(await workspace.executeJavaScript(`(${cardExpression(generated.callId)}).querySelector('[data-action="save-image"]').disabled`), 'pending save disables duplicate saving')
  await clickAction(generated.callId, 'save-image')
  assert.equal(saveDialogCalls, replySavesBeforeCards + 3, 'pending save cannot open a duplicate native dialog')
  await capture(workspace, 'save-pending')
  saveRelease()
  await wait(() => workspace.executeJavaScript(`(${cardExpression(generated.callId)})?.textContent.match(/已保存|saved/i)`), 'saved feedback')
  assert.deepEqual(await readFile(savedPath), png)
  assert.equal(saveDialogCalls, replySavesBeforeCards + 3, 'completed first save sequence has no duplicate native dialog')
  await captureLayout('save-succeeded', { ...generatedCard, feedback: 'saved' })
  await workspace.executeJavaScript(`[...document.querySelectorAll('.mah-card button')].find(b=>b.textContent==='带入画布').click()`)
  await wait(() => browserEntries.length === 2, 'historical asset canvas browser handoff')
  assert.equal(browserEntries[1].path, '/canvas/fixture-board')
  assert.deepEqual(requests.findLast(request => request.path === '/api/desktop/canvas-handoff')?.body, { assetId: generated.images[0].assetId })
  await clickCard('/带入视频|Use in video/')
  await wait(() => browserEntries.length === 3, 'image video browser handoff')
  assert.equal(browserEntries[2].path, '/videos')
  assert.deepEqual(browserEntries[2].ticket, { path: '/videos', assetId: generated.images[0].assetId })
  assert.equal(workspace.getURL(), workspaceUrl)
  assert.ok(!webContents.getAllWebContents().some(contents => contents.getURL().startsWith(wire.origin)))

  // Exercise the unchanged DSH clipboard intake. The Host creates the attachment identity.
  await wait(() => workspace.executeJavaScript(`document.querySelector('[data-composer-input]')?.getAttribute('contenteditable')==='true'`), 'attachment composer')
  await workspace.executeJavaScript(`(()=>{const transfer=new DataTransfer();transfer.items.add(new File([new Uint8Array(${JSON.stringify([...png])})],'proof-source.png',{type:'image/png'}));document.querySelector('[data-composer-input]').dispatchEvent(new ClipboardEvent('paste',{clipboardData:transfer,bubbles:true,cancelable:true}))})()`)
  await wait(() => workspace.executeJavaScript(`Boolean(document.querySelector('img[alt="proof-source.png"]'))`), 'original DSH image preview', 20000)
  await capture(workspace, 'real-attachment')
  const postsBeforeEdit = requests.filter(request => request.method === 'POST' && request.path === '/api/desktop/tasks').length
  const attachmentCall = await send('请编辑我上传的这张图片，把背景变成绿色', { operation: 'edit', prompt: 'Change the uploaded image background to green' })
  const attachmentCallId = attachmentCall.callId
  await wait(async () => (await nativeState()).tasks.some(task => task.callId === attachmentCallId), 'attachment edit projection')
  let uploadedEdit = (await nativeState()).tasks.find(task => task.callId === attachmentCallId)
  assert.equal(uploadedEdit.operation, 'edit')
  assert.equal(uploadedEdit.reference.kind, 'attachment')
  assert.match(uploadedEdit.reference.attachmentId, /^sha256:[a-f0-9]{64}$/)
  assert.equal(uploadedEdit.reference.imageIndex, 1)
  assert.equal(uploadedEdit.reference.data, undefined)
  const uploadRequests = requests.filter(request => request.path === '/api/assets')
  assert.equal(uploadRequests.length, 1)
  assert.equal(uploadRequests[0].file.sha256, uploadedEdit.reference.sha256)
  assert.equal(uploadedEdit.reference.attachmentId, 'sha256:' + uploadRequests[0].file.sha256)
  if (process.argv.includes('--lost-upload') || process.argv.includes('--lost-edit-result')) {
    const lostState = process.argv.includes('--lost-upload') ? 'upload-unknown' : 'unknown'
    const recoveredState = lostState === 'upload-unknown' ? 'uploaded' : 'succeeded'
    assert.ok([lostState, recoveredState].includes(uploadedEdit.state))
    const recoveryLabel = lostState === 'upload-unknown' ? '查询原上传' : '查询原任务'
    if (uploadedEdit.state !== recoveredState) {
      await wait(() => workspace.executeJavaScript(`(${cardExpression(attachmentCallId)})?.querySelector('[data-action="query-image-operation"]')?.textContent===${JSON.stringify(recoveryLabel)}`), 'correct original upload/task recovery action')
      await clickAction(attachmentCallId, 'query-image-operation')
    }
    await wait(async () => (await nativeState()).tasks.find(task => task.callId === attachmentCallId)?.state === recoveredState, 'original edit/upload recovery')
    uploadedEdit = (await nativeState()).tasks.find(task => task.callId === attachmentCallId)
    assert.equal(requests.filter(request => request.path === '/api/assets').length, 1)
    assert.equal(requests.filter(request => request.method === 'POST' && request.path === '/api/desktop/tasks').length, postsBeforeEdit + (lostState === 'upload-unknown' ? 0 : 1))
    await capture(workspace, 'recovered-edit')
  } else {
    assert.equal(uploadedEdit.state, 'succeeded')
    await captureLayout('uploaded-edit', { callId: attachmentCallId, assetId: uploadedEdit.images[0].assetId, locale: 'zh', feedback: null })
  }
  const uploadedEditEvidence = {
    taskPosts: requests.filter(request => request.method === 'POST' && request.path === '/api/desktop/tasks').length - postsBeforeEdit,
    uploadQueries: requests.filter(request => request.method === 'GET' && request.path.startsWith('/api/asset-uploads/')).length,
  }
  const uploadedEditProof = classifyUploadedEdit(uploadedEdit, uploadedEditEvidence)
  assert.equal(uploadedEditProof.uploadedImageEdit, !process.argv.includes('--lost-upload'))
  assert.equal(uploadedEditProof.receiptRecoveredWithoutDispatch, process.argv.includes('--lost-upload'))

  const generatedEditCall = await send('请编辑原先生成的图片，把天空变成绿色', { operation: 'edit', assetId: generated.images[0].assetId, prompt: 'Change the generated image sky to green' })
  const generatedEditCallId = generatedEditCall.callId
  await wait(async () => (await nativeState()).tasks.some(task => task.callId === generatedEditCallId && task.state === 'succeeded'), 'generated asset edit')
  const generatedEdit = (await nativeState()).tasks.find(task => task.callId === generatedEditCallId)
  assert.deepEqual(generatedEdit.reference, { kind: 'asset', assetId: generated.images[0].assetId })
  assert.equal(requests.filter(request => request.path === '/api/assets').length, 1)
  if (!process.argv.includes('--lost-result')) {
    saveMode = 'cancel'
    await captureReply('reply-download-historical-zh', generated.callId)
    await workspace.executeJavaScript(`(${replyExpression(generated.callId)}).click()`)
    await wait(() => saveDialogCalls === replySavesBeforeCards + 4, 'historical reply native save')
    assert.ok(saveOptions.defaultPath.includes(generated.images[0].assetId), 'historical reply never selects the later edit asset')
  }
  const savesBeforeEnglish = saveDialogCalls
  const lostMode = process.argv.some(arg => ['--lost-result', '--lost-upload', '--lost-edit-result'].includes(arg))
  if (!lostMode) {
    for (let index = 0; index < 8; index++) await send('请再生成一张本地测试图片 ' + (index + 1), { prompt: 'Future allowance image ' + (index + 1) })
    assert.equal(wire.tasks.size, 11, 'current image plus exactly ten future generation/edit images')
    assert.equal(confirmations, 1, 'future shared allowance requires no additional native confirmation')
  }
  const desktopSize = window.getSize()
  const layoutView = (await nativeState()).tasks.find(task => task.callId === toolCalls.at(-1).callId)
  const layoutCard = { callId: layoutView.callId, assetId: layoutView.images[0].assetId, locale: 'zh', feedback: null }
  window.setMinimumSize(480, 480)
  window.setSize(620, 840)
  await captureLayout('image-card-narrow-zh', layoutCard)
  window.setSize(...desktopSize)
  await captureLayout('image-card-desktop-zh', layoutCard)
  await switchLocale('en')
  saveMode = 'failure'
  await clickAction(layoutView.callId, 'save-image')
  await wait(() => workspace.executeJavaScript(`(${cardExpression(layoutView.callId)})?.querySelector('.mah-save-feedback[role="alert"]')?.textContent==='Could not save image'`), 'actual English failed-save feedback')
  const englishFeedbackCard = { ...layoutCard, locale: 'en', feedback: 'failed' }
  await captureLayout('image-card-desktop-en', englishFeedbackCard)
  window.setSize(620, 840)
  await captureLayout('save-failed-narrow-en', englishFeedbackCard)
  window.setSize(...desktopSize)
  if (!lostMode) {
    await send('Generate one image after the ten future approvals have been exhausted', { prompt: 'Image requiring fresh confirmation after allowance exhaustion' })
    assert.equal(wire.tasks.size, 12)
    assert.equal(confirmations, 2)
    assert.match(nativeDialogs[0].checkboxLabel, /本对话.*10.*默认同意.*无需手动确认/)
    assert.match(nativeDialogs[1].checkboxLabel, /10/)
    assert.match(nativeDialogs[1].title, /image/i)
  }
  const postsBeforeReload = requests.filter(request => request.method === 'POST' && request.path === '/api/desktop/tasks').length
  const uploadsBeforeReload = requests.filter(request => request.path === '/api/assets').length
  const confirmationsBeforeReload = confirmations
  workspace.reload()
  await wait(() => workspace.executeJavaScript(`Boolean(document.querySelector('.mah-card img')) && Boolean(document.querySelector('.mah-account'))`), 'original persisted conversation cards after renderer reload')
  const restoredView = (await nativeState()).tasks.find(task => task.callId === toolCalls.at(-1).callId)
  await wait(() => workspace.executeJavaScript(`(${cardExpression(restoredView.callId)})?.querySelector('[data-action="save-image"]')?.getAttribute('aria-label')==='Save locally'`), 'restored localized image controls')
  await captureLayout('restored-image-card-en', { callId: restoredView.callId, assetId: restoredView.images[0].assetId, locale: 'en', feedback: null })
  assert.equal(requests.filter(request => request.method === 'POST' && request.path === '/api/desktop/tasks').length, postsBeforeReload)
  assert.equal(requests.filter(request => request.path === '/api/assets').length, uploadsBeforeReload)
  assert.equal(confirmations, confirmationsBeforeReload)
  assert.equal(saveDialogCalls, savesBeforeEnglish + 1, 'one English feedback probe; no duplicate native dialogs')
  if (!lostMode) {
    saveMode = 'cancel'
    await captureReply('reply-download-restored-en', restoredView.callId)
    await workspace.executeJavaScript(`(${replyExpression(restoredView.callId)}).click()`)
    await wait(() => saveDialogCalls === savesBeforeEnglish + 2, 'restored reply native save')
    assert.ok(saveOptions.defaultPath.includes(restoredView.images[0].assetId), 'reloaded reply saves its own asset')
    assert.equal(requests.filter(request => request.method === 'POST' && request.path === '/api/desktop/tasks').length, postsBeforeReload)
    assert.equal(confirmations, confirmationsBeforeReload, 'reply downloads consume no fee approval')
  }
  const receiptDirectory = join(data, 'accounts', createHash('sha256').update(fixture.account.id).digest('hex'), 'operations')
  const persisted = []
  for (const filename of await readdir(receiptDirectory)) {
    if (/^[a-f0-9]{64}\.json$/.test(filename)) persisted.push(JSON.parse(await readFile(join(receiptDirectory, filename), 'utf8')))
  }
  const attachmentRecord = persisted.find(record => record.callId === attachmentCallId)
  assert.deepEqual(attachmentRecord.reference, uploadedEdit.reference)
  assert.equal(attachmentRecord.operation, 'edit')
  assert.equal(attachmentRecord.data, undefined)
  assert.equal(wire.rejections.length, 0, 'real Host accepted by the strict service wire')
  const originalUrl = workspace.getURL()
  window.close(); assert.equal(window.isVisible(), false)
  assert.equal(workspace.isDestroyed(), false)
  app.emit('activate', {}, false)
  assert.equal(window.isVisible(), true)
  assert.equal(workspace.getURL(), originalUrl)
  const proof = { paidCalls: 0, originalDshHost: true, sidebarControls: true, accountMenu: true, defaultBrowserVideoEntry: true, sidebarRetained: true,
    originalSettingsAfterBrowserEntry: true, browserEntries, realBrowserOpened: false, imageCard: true, imageCanvasHandoff: true, imageVideoHandoff: true,
    originalDshAttachmentIntake: true, ...uploadedEditProof, uploadedEditEvidence, generatedAssetEdit: true, originalBytesSaved: true,
    saveCancellation: true, saveFailure: true, savePendingDisabledRepeatAction: true, defaultDownloadsSave: Boolean(saveOptions),
    queryOnlyRendererRestore: true, replyLayouts, futureApprovalExhaustion: !lostMode, nativeDialogs, toolCalls, persisted,
    uploadedEdit, generatedEdit, savedPath, saveDialogCalls, imageConfirmationCount: confirmations, closeHides: true, reopenSameDocument: true, projection, layouts, screenshotRetries, requests, browserErrors }
  await writeFile(join(output, 'proof.json'), JSON.stringify(proof, null, 2))
  await writeFile(join(output, 'failure.json'), JSON.stringify({ resolved: true, currentProof: 'proof.json' }))
  console.log(JSON.stringify(proof))
} catch (error) {
  const target = webContents.getAllWebContents().find(contents => contents.getURL().startsWith('http://127.0.0.1:') && !contents.getURL().includes(':43995'))
  if (target && !target.isDestroyed()) {
    const failureStep = proofStep
    try { await capture(target, 'failure-workspace') } catch (captureError) { screenshotRetries.push({ name: 'failure-workspace', reason: captureError.message }) }
    proofStep = failureStep
    await writeFile(join(output, 'failure-text.json'), JSON.stringify(await target.executeJavaScript(`({text:document.body.innerText.slice(-4000),composer:document.querySelector('[data-composer-input]')?.outerHTML})`), null, 2))
  }
  const windows = BrowserWindow.getAllWindows().map(value => ({ bounds: value.getBounds(), visible: value.isVisible(),
    views: value.contentView.children.map(view => ({ bounds: view.getBounds(), visible: view.getVisible(), url: view.webContents?.getURL() })) }))
  await writeFile(join(output, 'failure.json'), JSON.stringify({ step: proofStep, message: error.message, windows, screenshotRetries, browserErrors, requests }, null, 2))
  console.error('UI qualification failed at ' + proofStep)
  console.error(error.stack)
  process.exitCode = 1
} finally {
  clearTimeout(deadline)
  setTimeout(() => app.exit(process.exitCode ?? 0), 15000).unref()
  app.quit()
}
}
void qualify().catch(error => { console.error(error.stack); app.exit(1) })
