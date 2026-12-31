import { test } from 'node:test'
import assert from 'node:assert/strict'
import { signIn } from '../src/sign-in.mjs'

test('sign in exchanges website cookies once without exposing the password to bootstrap', async () => {
  const requests = []
  const account = { credential: 'mahd_' + 'a'.repeat(43), account: { id: 'account-a' }, expiresAt: '2099-01-01T00:00:00Z' }
  const actual = await signIn('https://myarthub.top', 'user@example.com', 'private', async (url, options) => {
    requests.push({ url: String(url), ...options })
    return requests.length === 1 ? new Response('{}', { headers: { 'set-cookie': 'session=web-only; HttpOnly' } }) : Response.json(account)
  })
  assert.deepEqual(actual, account)
  assert.equal(requests.length, 2)
  assert.equal(requests[0].url, 'https://myarthub.top/api/auth/sign-in/email')
  assert.equal(requests[1].url, 'https://myarthub.top/api/desktop/bootstrap')
  assert.equal(requests[1].headers.cookie, 'session=web-only')
  assert.equal(requests[1].body, '{}')
  assert.equal(requests[0].redirect, 'error')
  assert.equal(requests[1].redirect, 'error')
})

test('failed login never exchanges credentials and fixture accepts synthetic email addresses only', async () => {
  let calls = 0
  const transport = async () => { calls++; return new Response('{}', { status: 401 }) }
  await assert.rejects(signIn('https://myarthub.top', 'user@example.com', 'private', transport), /登录失败/)
  assert.equal(calls, 1)
  await assert.rejects(signIn('http://127.0.0.1:43995', 'user@example.com', 'private', transport), /模拟账号/)
  assert.equal(calls, 1)
})
