/** Loopback-only mock service for native startup, UI and streaming proof; no real accounts or providers. */
import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { checksum } from '../src/config.mjs'
const content = JSON.parse(await readFile(new URL('../../../../myarthub-desktop-server/docs/desktop-official-v1.json', import.meta.url), 'utf8'))
const credential = 'mahd_' + 'f'.repeat(43)
const account = { id: 'desktop-proof', name: '模拟验收账号', email: 'proof@desktop.test.invalid' }
const tickets = new Map()
let calls = 0
let imageDispatches = 0
const tasks = new Map()
const imageBytes = await readFile(new URL('../tests/proof-image.png', import.meta.url))
const server = createServer(async (request, response) => {
  const chunks = []; for await (const chunk of request) chunks.push(chunk)
  let body = {}; try { body = JSON.parse(Buffer.concat(chunks).toString() || '{}') } catch (error) { /* Mock syntax rejection below. */ }
  const json = (value, status = 200) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(value)) }
  const path = request.url.split('?')[0]
  if (path === '/api/auth/sign-in/email') {
    if (body.email !== account.email) return json({ error: { message: 'Mock account required' } }, 401)
    response.setHeader('set-cookie', 'fixture=desktop-proof; Path=/; HttpOnly'); return json({ user: account })
  }
  if (path === '/api/desktop/bootstrap') return json({ credential, account, expiresAt: '2099-01-01T00:00:00.000Z' })
  if (path === '/api/desktop/browser-entry') {
    const ticket = new URL(request.url, 'http://127.0.0.1:43995').searchParams.get('ticket')
    const page = tickets.get(ticket); tickets.delete(ticket)
    if (!page) return json({}, 401)
    response.writeHead(302, { 'set-cookie': 'fixture=desktop-proof; Path=/; HttpOnly', location: page, 'cache-control': 'no-store' }); response.end(); return
  }
  if (['/images', '/videos', '/canvas'].includes(path)) {
    response.writeHead(200, { 'content-type': 'text/html' }); response.end('<h1>MyArtHub 模拟创作页面</h1><p>同一会话，无二次登录</p>'); return
  }
  if (request.headers.authorization !== 'Bearer ' + credential) return json({ error: { message: 'Mock desktop credential required' } }, 401)
  if (path === '/api/desktop/refresh' || path === '/api/desktop/session') return json({ account, expiresAt: '2099-01-01T00:00:00.000Z' })
  if (path === '/api/desktop/model-config') return json({ release: { version: 1, schemaVersion: 1, minimumClientVersion: '0.1.0', checksum: checksum(content), content, note: 'Mock native proof only' } })
  if (path === '/api/desktop/logout') return json({ loggedOut: true })
  if (path === '/api/desktop/page-ticket') { const ticket = randomBytes(32).toString('base64url'); tickets.set(ticket, body.path); return json({ ticket }) }
  if (path === '/api/desktop/quotes') return json({ quote: { id: 'quote-proof', parameters: body.parameters, maximumCny: '0.00', exactCny: '0.00' } })
  if (path === '/api/desktop/tasks') {
    const key = request.headers['idempotency-key']
    if (!tasks.has(key)) { imageDispatches++; tasks.set(key, { id: 'task-proof', state: 'succeeded', assets: [{ id: 'asset-proof' }] }); console.log('Mock image dispatches:', imageDispatches) }
    return json({ task: tasks.get(key) }, 202)
  }
  if (path.startsWith('/api/desktop/tasks/by-operation/')) { const task = tasks.get(decodeURIComponent(path.slice('/api/desktop/tasks/by-operation/'.length))); return task ? json({ task }) : json({},404) }
  if (path === '/api/desktop/tasks/task-proof') return json({ task: { id: 'task-proof', state: 'succeeded', assets: [{ id: 'asset-proof' }] } })
  if (path === '/api/desktop/assets/asset-proof/content') { response.writeHead(200, { 'content-type': 'image/png' }); response.end(imageBytes); return }
  if (path === '/api/desktop/v1/responses') {
    calls++
    const messages = Array.isArray(body.input) ? body.input : []
    const lastUser = messages.findLast(message => message.role === 'user')
    const userText = typeof lastUser?.content === 'string' ? lastUser.content : JSON.stringify(lastUser?.content ?? '')
    const hasTool = messages.some(item => item.type === 'function_call_output')
    const imageCall = /生成.*图片/.test(userText) && !hasTool
    console.log('Mock request input:', Array.isArray(body.input), messages.map(item=>({type:item.type,role:item.role})), 'imageIntent:', imageCall, 'lastUser:', userText.slice(-180))
    const message = imageCall ? { type: 'function_call', id: 'function-proof', call_id: 'call-image-proof', name: 'myarthub_generate_image',
      arguments: JSON.stringify({ prompt: 'Synthetic cyan square', size: '1024x1024', quality: 'low' }), status: 'completed' } :
      { type: 'message', id: 'msg-proof-' + calls, role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'MyArtHub 模拟连接通过。', annotations: [] }] }
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    const emit = event => response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
    emit({ type: 'response.created', response: { id: 'response-proof-' + calls, status: 'in_progress', model: content.defaults.text, output: [] } })
    emit({ type: 'response.output_item.added', output_index: 0, item: imageCall ? { ...message, status: 'in_progress', arguments: '' } : { ...message, status: 'in_progress', content: [] } })
    if (imageCall) emit({ type: 'response.function_call_arguments.delta', output_index: 0, item_id: message.id, delta: message.arguments })
    else {
      emit({ type: 'response.content_part.added', output_index: 0, content_index: 0, item_id: message.id, part: { type: 'output_text', text: '', annotations: [] } })
      emit({ type: 'response.output_text.delta', output_index: 0, content_index: 0, item_id: message.id, delta: message.content[0].text })
    }
    emit({ type: 'response.output_item.done', output_index: 0, item: message })
    emit({ type: 'response.completed', response: { id: 'response-proof-' + calls, status: 'completed', model: content.defaults.text,
      output: [message], usage: { input_tokens: 10, output_tokens: 8, total_tokens: 18, output_tokens_details: { reasoning_tokens: 0 } } } })
    response.end(); console.log('Mock inference attempts:', calls); return
  }
  return json({ error: { message: 'Mock route not implemented' } }, 404)
})
server.listen(43995, '127.0.0.1', () => console.log('Loopback-only desktop fixture ready'))
