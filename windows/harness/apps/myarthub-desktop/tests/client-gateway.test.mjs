import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { createDevice, deviceId, gatewayFetch, downloadAsset } from '../src/client-gateway.mjs'
import { sites, siteIdentity } from '../src/prism-site.mjs'
import { inspectProof } from './fixtures/device-proof.mjs'

test('all native model and upload paths carry a unique signed device proof, not a site key', async () => {
  const device = createDevice(), id = deviceId(device)
  const proofs = new Set()
  for (const origin of sites) {
    const account = siteIdentity(origin, id, 7, Date.now() + 60000, device)
    assert.deepEqual(Object.keys(account.account).sort(), ['email','id','name'])
    for (const path of ['/v1/models', '/v1/files', '/v1/messages?beta=true', '/v1/responses', '/v1/chat/completions',
      '/v1beta/models/gemini-test@quick:streamGenerateContent?alt=sse', '/v1/images/generations',
      '/v1/videos', '/v1/videos/t1', '/v1/videos/t1/content']) {
      const method = path === '/v1/models' || path.includes('/videos/t1') ? 'GET' : 'POST'
      let calls = 0
      const send = gatewayFetch(account, async (url, options) => {
        calls++
        assert.equal(url, origin + '/client-gateway/windows' + path)
        assert.equal(options.redirect, 'error')
        const h = options.headers
        assert.equal(h.authorization, 'DPoP ' + id)
        const proof = inspectProof(h.dpop)
        assert.equal(proof.htm, method)
        assert.equal(proof.htu, url.split('?')[0])
        assert.equal(proof.ath, createHash('sha256').update(id).digest('base64url'))
        assert.equal(proof.id, id)
        assert.ok(!proofs.has(proof.jti))
        proofs.add(proof.jti)
        assert.equal(h.cookie, undefined)
        assert.ok(!JSON.stringify(options).includes(device))
        return new Response(null, { status:503 })
      })
      const result = await send(origin+path, { method, headers:{ authorization:'Bearer '+id, cookie:'not-for-provider' } })
      assert.equal(result.status,503)
      assert.equal(calls,1)
    }
    await assert.rejects(gatewayFetch(account, assert.fail)('https://other.invalid/v1/models'), /授权不一致/)
    assert.throws(() => siteIdentity(origin,id,7,100,createDevice()),/不匹配/)
  }
})

test('manual website keys stay on the dedicated ingress even during network errors', async () => {
  const origin = sites[0], key = 'sk-ordinary-test-only'
  let requests = 0
  const send = gatewayFetch(siteIdentity(origin,key), async (url, options) => {
    requests++
    assert.equal(url, origin + '/client-gateway/windows/v1/models')
    assert.equal(options.headers.authorization,'Bearer '+key)
    assert.equal(options.headers.dpop,undefined)
    throw Error('offline')
  })
  await assert.rejects(send(origin+'/v1/models',{headers:{authorization:'Bearer '+key}}),/offline/)
  assert.equal(requests,1)
})

test('signed media is restricted to the dedicated ingress without login headers', async () => {
  const origin=sites[0], path='/m/'+'a'.repeat(32)+'/mp4/12345/'+'b'.repeat(64)
  await downloadAsset(origin,async (url, options) => {
    assert.equal(url,origin+'/client-gateway/windows/assets/video'+path)
    assert.equal(options.headers,undefined)
    assert.equal(options.credentials,'omit')
  }, 'https://video.shenqivip.com'+path, {})
  assert.throws(() => downloadAsset(origin,assert.fail,'https://untrusted.invalid'+path,{}),/下载地址/)
})
