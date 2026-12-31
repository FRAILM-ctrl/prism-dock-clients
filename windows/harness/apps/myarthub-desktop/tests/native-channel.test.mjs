import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { ProductHostChannel } from '../src/native-channel.mjs'

test('native initialization responds before Host readiness and rejects unsupported actions', async () => {
  const calls = [], replies = []
  const channel = new ProductHostChannel(async action => { calls.push(action); return { ready: true } })
  channel.open()
  assert.equal(channel.handle({ type: 'ready' }, reply => replies.push(reply)), false)
  assert.equal(channel.handle({ type: 'myarthub-request', requestId: 2, action: 'initialize' }, reply => replies.push(reply)), false)
  assert.equal(channel.handle({ type: 'myarthub-request', requestId: 'a', action: 'initialize', value: {} }, reply => replies.push(reply)), true)
  await channel.idle()
  assert.deepEqual(replies, [{ type: 'myarthub-reply', requestId: 'a', value: { ready: true } }])
  channel.handle({ type: 'myarthub-request', requestId: 'b', action: 'arbitrary-http' }, reply => replies.push(reply))
  await channel.idle()
  assert.deepEqual(calls, ['initialize'])
  assert.match(replies[1].error, /不受支持/)
})

test('stopping a native generation cancels in-flight requests once and drops their late results', async () => {
  let finish
  const replies = []
  const channel = new ProductHostChannel(() => new Promise(resolve => { finish = resolve }))
  channel.open()
  channel.handle({ type: 'myarthub-request', requestId: 'a', action: 'generate-image' }, reply => replies.push(reply))
  await Promise.resolve()
  channel.close()
  channel.close()
  assert.equal(replies.length, 1)
  assert.equal(replies[0].requestId, 'a')
  assert.match(replies[0].error, /停止|取消/)
  finish({ taskId: 'original-task' })
  await channel.idle()
  channel.send({ type: 'myarthub-config' })
  assert.equal(replies.length, 1)
  channel.open()
  channel.handle({ type: 'myarthub-request', requestId: 'b', action: 'initialize' }, reply => replies.push(reply))
  await Promise.resolve()
  finish({ access: 'local-only' })
  await channel.idle()
  assert.equal(replies.length, 2)
  assert.equal(replies[1].requestId, 'b')
  assert.deepEqual(replies[1].value, { access: 'local-only' })
})

test('a stopped channel rejects new valid requests without executing another native operation', async () => {
  const calls = [], replies = []
  const channel = new ProductHostChannel(action => { calls.push(action); return {} })
  channel.open()
  channel.close()
  assert.equal(channel.handle({ type: 'myarthub-request', requestId: 'late', action: 'generate-image', value: {} }, reply => replies.push(reply)), true)
  await channel.idle()
  assert.deepEqual(calls, [])
  assert.equal(replies.length, 1)
  assert.equal(replies[0].requestId, 'late')
  assert.match(replies[0].error, /停止.*未执行/)
})

test('each generation sends cancellation to its original Host and reused request ids stay isolated', async () => {
  const completions = [], firstReplies = [], nextReplies = []
  const channel = new ProductHostChannel(() => new Promise(resolve => { completions.push(resolve) }))
  channel.open()
  channel.handle({ type: 'myarthub-request', requestId: 'same-id', action: 'generate-image' }, reply => firstReplies.push(reply))
  channel.close()
  channel.open()
  channel.handle({ type: 'myarthub-request', requestId: 'same-id', action: 'initialize' }, reply => nextReplies.push(reply))
  completions[0]({ taskId: 'original-paid-operation' })
  completions[1]({ access: 'next-host-only' })
  await channel.idle()
  assert.equal(firstReplies.length, 1)
  assert.match(firstReplies[0].error, /停止|取消/)
  assert.deepEqual(nextReplies, [{ type: 'myarthub-reply', requestId: 'same-id', value: { access: 'next-host-only' } }])
})

test('duplicate pending request ids do not execute or settle the native operation twice', async () => {
  let finish, calls = 0
  const replies = []
  const channel = new ProductHostChannel(() => { calls++; return new Promise(resolve => { finish = resolve }) })
  const send = reply => replies.push(reply)
  channel.open()
  const message = { type: 'myarthub-request', requestId: 'pending', action: 'generate-image' }
  channel.handle(message, send)
  channel.handle(message, send)
  assert.equal(calls, 1)
  channel.close()
  finish({ taskId: 'original' })
  await channel.idle()
  assert.equal(replies.length, 1)
  assert.match(replies[0].error, /停止|取消/)
})

test('real Host nativeRequest timers are cleared after in-flight cancellation and a stopped-channel rejection', { timeout: 10000 }, async () => {
  let finish
  const calls = [], replies = [], results = []
  const channel = new ProductHostChannel(action => {
    calls.push(action)
    return new Promise(resolve => { finish = resolve })
  })
  channel.open()
  const child = fork(fileURLToPath(new URL('./fixtures/native-channel-host.mjs', import.meta.url)), [], {
    execArgv: [], windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  })
  let output = '', timedOut = false
  child.stdout.on('data', chunk => { output += chunk })
  child.stderr.on('data', chunk => { output += chunk })
  child.on('message', message => {
    if (message.type === 'fixture-settled') { results.push(message); return }
    if (message.type !== 'myarthub-request') return
    channel.handle(message, reply => {
      replies.push(reply)
      if (child.connected) child.send(reply)
    })
    if (message.action === 'generate-image') channel.close()
  })
  const deadline = setTimeout(() => { timedOut = true; child.kill() }, 5000)
  try {
    const code = await new Promise((resolve, reject) => {
      child.once('error', reject)
      child.once('close', resolve)
    })
    assert.equal(timedOut, false, 'Host still owns a pending nativeRequest timer: ' + output)
    assert.equal(code, 0, output)
    assert.deepEqual(calls, ['generate-image'])
    assert.equal(replies.length, 2)
    assert.equal(new Set(replies.map(reply => reply.requestId)).size, 2)
    assert.equal(results.length, 1)
    assert.equal(results[0].cancelled.length, 2)
    assert.match(results[0].cancelled[0], /停止|取消/)
    assert.match(results[0].cancelled[1], /停止.*未执行/)
  } finally {
    clearTimeout(deadline)
    if (child.exitCode === null && child.signalCode === null) {
      child.kill()
      await new Promise(resolve => child.once('close', resolve))
    }
    finish?.({ taskId: 'late-result-must-not-resend' })
    await channel.idle()
  }
})
