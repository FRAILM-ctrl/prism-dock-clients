import { app, session } from 'electron'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { uploadImage } from '../../src/image-upload.mjs'

async function run() {
app.disableHardwareAcceleration()
app.setPath('userData', await mkdtemp(join(tmpdir(), 'myarthub-upload-electron-')))
await app.whenReady()
let mode = 'valid', posts = 0, receipts = 0, unsafe = 0, canvas = 0
const jars = []
const server = createServer(async (request, response) => {
  assert.equal(request.headers.authorization, undefined)
  const path = new URL(request.url, 'http://localhost').pathname
  if (path === '/api/desktop/browser-entry') {
    const location = mode === 'valid' ? '/canvas'
      : mode === 'external' ? origin.replace('127.0.0.1', 'localhost') + '/forbidden'
      : mode === 'query' ? '/canvas?private=1'
      : mode === 'fragment' ? '/canvas#private'
      : mode === 'status' ? '/canvas'
      : mode === 'chain' ? '/canvas' : '/forbidden'
    response.writeHead(mode === 'status' ? 307 : 302, { location, 'set-cookie': 'upload_session=isolated; Path=/; HttpOnly; SameSite=Lax' })
    response.end()
  } else if (path === '/canvas') {
    canvas++
    assert.match(request.headers.cookie ?? '', /upload_session=isolated/)
    response.writeHead(mode === 'chain' ? 302 : 200, mode === 'chain' ? { location: '/forbidden' } : {})
    response.end('canvas')
  } else if (path === '/api/assets' || path === '/api/asset-uploads/original') {
    assert.match(request.headers.cookie ?? '', /upload_session=isolated/)
    if (request.method === 'POST') { posts++; for await (const _chunk of request) {} }
    else receipts++
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end('{"asset":{"id":"uploaded"}}')
  } else {
    unsafe++
    response.writeHead(500); response.end()
  }
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const origin = 'http://127.0.0.1:' + server.address().port
const data = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')
const record = { uploadKey: 'original', reference: { mediaType: 'image/png' }, data }
const deps = {
  origin, assertCurrent() {},
  request: async () => Response.json({ ticket: 't'.repeat(43) }),
  createSession: () => {
    const jar = session.fromPartition('myarthub-upload-test-' + randomUUID(), { cache: false })
    jars.push(jar)
    return jar
  },
}
try {
  assert.deepEqual(await uploadImage(record, deps), { assetId: 'uploaded' })
  assert.equal(posts, 1)
  assert.equal(canvas, 1)
  assert.deepEqual(await uploadImage(record, deps, true), { assetId: 'uploaded' })
  assert.equal(receipts, 1)
  assert.equal(posts, 1)
  for (mode of ['external', 'query', 'fragment', 'status', 'wrong-path', 'chain']) {
    await assert.rejects(uploadImage(record, deps))
    assert.equal(posts, 1)
    assert.equal(unsafe, 0)
  }
  for (const jar of jars) assert.deepEqual(await jar.cookies.get({}), [])
  assert.deepEqual(await session.defaultSession.cookies.get({ url: origin }), [])
  console.log('image-upload-electron: passed')
} catch (error) {
  console.error(error)
  process.exitCode = 1
} finally {
  await new Promise(resolve => server.close(resolve))
  app.exit(process.exitCode ?? 0)
}
}
void run().catch(error => { console.error(error); app.exit(1) })
