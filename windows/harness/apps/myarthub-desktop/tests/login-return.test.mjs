import { randomBytes } from 'node:crypto'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createLoginReturn } from '../src/login-return.mjs'
import { sites } from '../src/prism-site.mjs'
import { inspectProof } from './fixtures/device-proof.mjs'
import { signIn } from '../src/sign-in.mjs'

const code = () => randomBytes(32).toString('base64url')
function fakeResponse() {
  return {
    writeHead(status, headers) { assert.equal(status, 200); this.headers = headers },
    write(html) { this.start = html },
    end(html) { assert.ok(!this.endHtml); this.endHtml = html },
  }
}
function fakeWindow() {
  const events = []
  const owner = { isDestroyed: () => false, isMinimized: () => true,
    restore: () => events.push('restore'), show: () => events.push('show'), focus: () => events.push('focus') }
  return { browser: createLoginReturn(() => owner), owner, events }
}

for (const stage of ['writeHead','write','end']) {
  test('a disconnected browser at ' + stage + ' does not invalidate an accepted login', () => {
    const { browser, events } = fakeWindow()
    const res = fakeResponse()
    let dropped = 0
    res.destroy = () => { dropped++; res.destroyed = true }
    res[stage] = () => { throw new Error('closed response') }
    browser.begin(res, new AbortController().signal)
    browser.finish('success')
    browser.finish('cancelled')
    assert.equal(dropped, 1)
    assert.deepEqual(events, ['restore', 'show', 'focus'])
  })
}

// The browser must not wait for the exchange to clear its URL. Saving the
// account can finish after signIn has stopped accepting new HTTP requests.
test('loopback waits for the controller result, removes the query and never echoes grant data', { timeout: 5000 }, async t => {
  const { browser, events } = fakeWindow()
  const controller = new AbortController()
  t.after(() => controller.abort())
  const sent = Promise.withResolvers(), exchanged = Promise.withResolvers()
  const value = code(), key = `sk-${code()}`
  const job = signIn(sites[0], undefined, {
    browser, signal: controller.signal,
    openExternal(url) {
      const [port, state] = new URL(url).searchParams.get('dock').split('.')
      sent.resolve({ state, url: `http://127.0.0.1:${port}/prism-dock?state=${state}&code=${value}` })
    },
    fetch: async (_url, options) => {
      await exchanged.promise
      return Response.json({ client_id: inspectProof(options.headers.dpop).id, user_id: 7 })
    },
  })
  const { state, url } = await sent.promise
  const response = await fetch(url)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer')
  assert.match(response.headers.get('content-security-policy'), /default-src 'none'/)
  const text = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let first = ''
  while (!first.includes('data-result="waiting"')) {
    const chunk = await text.read()
    assert.equal(chunk.done, false)
    first += chunk.value
  }
  assert.match(first, /history.replaceState\(null,'','\/prism-dock'\)/)
  assert.equal((await fetch(url)).status, 400)
  exchanged.resolve()
  assert.equal((await job).userId, 7)
  assert.deepEqual(events, [])
  assert.doesNotMatch(first, /showResult\('success'\)/)
  browser.finish('success')
  browser.finish('failed')
  let html = first
  for (;;) {
    const { done, value } = await text.read()
    if (done) break
    html += value
  }
  assert.match(html, /showResult\('success'\)<\/script><\/body><\/html>$/)
  for (const secret of [state, key, value]) assert.ok(!html.includes(secret))
  assert.deepEqual(events, ['restore', 'show', 'focus'])
})

for (const [denied, status] of [[true, 'cancelled'], [false, 'failed']]) {
  test(`loopback reports ${status} once even if the controller reports failure again`, { timeout: 5000 }, async () => {
    const { browser } = fakeWindow()
    let body, exchanges = 0
    await assert.rejects(signIn(sites[0], undefined, {
      browser, signal: new AbortController().signal,
      openExternal(url) {
        const [port, state] = new URL(url).searchParams.get('dock').split('.')
        const value = denied ? 'denied' : code()
        body = fetch(`http://127.0.0.1:${port}/prism-dock?state=${state}&code=${value}`).then(r => r.text())
      },
      fetch() { exchanges++; return new Response(null, { status: 401 }) },
    }), denied ? /未授权/ : /未完成桌面授权/)
    browser.finish('failed')
    assert.equal(exchanges, denied ? 0 : 1)
    const html = await body
    assert.ok(html.endsWith(`showResult('${status}')</script></body></html>`))
    assert.doesNotMatch(html, /showResult\('success'\)/)
  })
}

test('closing the login window cancels the pending result without reopening it', () => {
  const { browser, events } = fakeWindow()
  const controller = new AbortController(), response = fakeResponse()
  browser.begin(response, controller.signal)
  controller.abort()
  browser.finish('success')
  assert.match(response.endHtml, /showResult\('cancelled'\)/)
  assert.deepEqual(events, [])
})

test('the self-contained themed receipt accepts only an allowlisted completion and a fresh nonce', () => {
  const receipts = []
  for (const result of ['success', 'not-a-result']) {
    const { browser } = fakeWindow()
    const res = fakeResponse()
    browser.begin(res, new AbortController().signal)
    browser.finish(result)
    const nonce = res.headers['Content-Security-Policy'].match(/script-src 'nonce-([^']+)'/)[1]
    receipts.push(nonce)
    assert.match(res.start, /prefers-color-scheme:dark/)
    assert.match(res.start, /prefers-reduced-motion/)
    assert.match(res.start, /role="status"/)
    assert.doesNotMatch(res.start, /https?:\/\/|<script[^>]+src=/i)
    assert.ok(res.start.includes('<style nonce="' + nonce + '">'))
    assert.ok(res.endHtml.includes('<script nonce="' + nonce + '">'))
    assert.ok(res.endHtml.includes(result === 'success' ? "showResult('success')" : "showResult('unknown')"))
    assert.ok(!res.endHtml.includes('not-a-result'))
  }
  assert.notEqual(receipts[0], receipts[1])
})

test('a disconnected tab and an already destroyed window do not interrupt the account save', () => {
  const { browser, events, owner } = fakeWindow()
  const response = fakeResponse()
  browser.begin(response, new AbortController().signal)
  response.destroyed = true
  owner.isDestroyed = () => true
  browser.finish('success')
  assert.equal(response.endHtml, undefined)
  assert.deepEqual(events, [])
})

test('a stalled controller ends in an unconfirmed state with no late override', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { browser, events } = fakeWindow()
  const response = fakeResponse()
  browser.begin(response, new AbortController().signal)
  t.mock.timers.tick(180000)
  browser.finish('success')
  assert.match(response.endHtml, /showResult\('unknown'\)/)
  assert.deepEqual(events, [])
})
