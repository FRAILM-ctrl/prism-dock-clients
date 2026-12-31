import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import worker from '../download-site/worker.mjs'

const origin = 'https://download.myarthub.top'
const makeFeed = (version = '0.1.11', url = `${origin}/releases/${version}/abcdef12/MyArtHub-${version}-windows-x64-unsigned.exe`) => `version: "${version}"\nfiles:\n  - url: "${url}"\n    sha512: ${'A'.repeat(86)}==\n    size: 346809326\nreleaseDate: "2026-11-01T16:59:31.630Z"\n`
const makeMobileFeed = (version = '0.1.0-beta.2', build = 10002) => JSON.stringify({
  schema: 1, version: `${version}+${build}`, publishedAt: '2026-11-16T16:49:11.924Z',
  assets: { arm64: { name: `MyArtHub-Mobile-${version}-arm64.apk`,
    url: `${origin}/releases/mobile/${version}/abcdef12/MyArtHub-Mobile-${version}-arm64.apk`,
    size: 230303703, sha256: 'a'.repeat(64) } },
})
const env = (text, mobile = null) => ({ DOWNLOADS: { get: async key => {
  assert.ok(['updates/win-x64/latest.yml', 'preview/android-arm64/update.json'].includes(key))
  const value = key === 'updates/win-x64/latest.yml' ? text : mobile
  return value === null ? null : { text: async () => value }
} } })
const request = (path = '/', method = 'GET') => new Request(origin + path, { method })

test('homepage shows the current stable version, size and exact R2 installer link', async () => {
  const response = await worker.fetch(request(), env(makeFeed()))
  const html = await response.text()
  assert.equal(response.status, 200)
  assert.match(response.headers.get('content-type'), /text\/html/u)
  assert.match(response.headers.get('cache-control'), /no-store/u)
  assert.match(html, /lang="zh-CN"/u)
  assert.match(html, /0\.1\.11/u)
  assert.match(html, /331 MiB/u)
  assert.match(html, /href="https:\/\/download\.myarthub\.top\/releases\/0\.1\.11\/abcdef12\/MyArtHub-0\.1\.11-windows-x64-unsigned\.exe"/u)
  assert.match(html, /下载 Windows 版/u)
  assert.match(html, /未签名/u)
})

test('promoting the stable feed changes the displayed version and download without a rebuild', async () => {
  const html = await (await worker.fetch(request(), env(makeFeed('0.1.12')))).text()
  assert.match(html, /MyArtHub-0\.1\.12-windows-x64-unsigned\.exe/u)
  assert.doesNotMatch(html, /0\.1\.11/u)
})

test('homepage offers Windows and the current Android beta together with separate channels', async () => {
  const response = await worker.fetch(request(), env(makeFeed('0.2.1'), makeMobileFeed()))
  const html = await response.text()
  assert.equal(response.status, 200)
  assert.match(html, /Windows 桌面版/u)
  assert.match(html, /Android 手机版/u)
  assert.match(html, /最新稳定版/u)
  assert.match(html, /Beta 测试版/u)
  assert.match(html, /下载 Windows 版/u)
  assert.match(html, /下载 Android 测试版/u)
  assert.match(html, /0\.1\.0-beta\.2/u)
  assert.match(html, /构建 10002/u)
  assert.match(html, /220 MiB/u)
  assert.ok(html.includes(`href="${origin}/releases/mobile/0.1.0-beta.2/abcdef12/MyArtHub-Mobile-0.1.0-beta.2-arm64.apk"`))
  assert.ok(html.includes(`href="${origin}/preview/android-arm64/index.html"`))
  assert.match(html, /真机覆盖升级与双端互通尚未完成验收/u)
})

test('a new mobile beta follows its feed without changing the Windows download', async () => {
  const html = await (await worker.fetch(request(), env(makeFeed('0.2.1'), makeMobileFeed('0.1.0-beta.3', 10003)))).text()
  assert.match(html, /MyArtHub-Mobile-0\.1\.0-beta\.3-arm64\.apk/u)
  assert.match(html, /构建 10003/u)
  assert.match(html, /MyArtHub-0\.2\.1-windows-x64-unsigned\.exe/u)
  assert.doesNotMatch(html, /beta\.2/u)
})

test('homepage accepts the mobile update path allowed by already shipped beta clients', async () => {
  const data = JSON.parse(makeMobileFeed())
  data.assets.arm64.url = `${origin}/preview/android-arm64/${data.assets.arm64.name}`
  const html = await (await worker.fetch(request(), env(makeFeed('0.2.1'), JSON.stringify(data)))).text()
  assert.ok(html.includes(`href="${data.assets.arm64.url}"`))
  assert.match(html, /下载 Android 测试版/u)
  assert.match(html, /MyArtHub-0\.2\.1-windows-x64-unsigned\.exe/u)
})

test('homepage shows the Android stable APK beside Windows', async () => {
  const data = JSON.parse(makeMobileFeed('0.1.0', 10003))
  data.assets.arm64.url = `${origin}/preview/android-arm64/${data.assets.arm64.name}`
  const html = await (await worker.fetch(request(), env(makeFeed('0.2.3'), JSON.stringify(data)))).text()
  assert.ok(html.includes(`href="${data.assets.arm64.url}"`))
  assert.match(html, /下载 Android 正式版/u)
  assert.match(html, /构建 10003/u)
  assert.match(html, /MyArtHub-0\.2\.3-windows-x64-unsigned\.exe/u)
  assert.doesNotMatch(html, /Beta 测试版/u)
})

test('unavailable mobile metadata leaves Windows downloadable, and vice versa', async () => {
  for (const mobile of [null, '{', '{}']) {
    const response = await worker.fetch(request(), env(makeFeed(), mobile))
    assert.equal(response.status, 200)
    const html = await response.text()
    assert.match(html, /下载 Windows 版/u)
    assert.doesNotMatch(html, /下载 Android 测试版/u)
  }
  const response = await worker.fetch(request(), env(null, makeMobileFeed()))
  assert.equal(response.status, 200)
  const html = await response.text()
  assert.match(html, /下载 Android 测试版/u)
  assert.doesNotMatch(html, /下载 Windows 版/u)
  const partial = await worker.fetch(request(), { DOWNLOADS: { get: async key => {
    if (key === 'preview/android-arm64/update.json') throw new Error('private mobile storage error')
    return { text: async () => makeFeed() }
  } } })
  assert.equal(partial.status, 200)
  assert.doesNotMatch(await partial.text(), /private mobile storage error/u)
})

test('invalid or mismatched mobile APK metadata never becomes a download link', async () => {
  const mutations = [
    data => { data.schema = 2 },
    data => { data.version = '0.1.0-beta.3+10003' },
    data => { data.assets.arm64.name = 'other.apk' },
    data => { data.assets.arm64.size = -1 },
    data => { data.assets.arm64.sha256 = 'invalid' },
    data => { data.assets.arm64.url = data.assets.arm64.url.replace(origin, 'https://example.com') },
    data => { data.assets.arm64.url = data.assets.arm64.url.replace('https://', 'https://user@') },
    data => { data.assets.arm64.url += '?redirect=1' },
    data => { data.assets.arm64.url = `${origin}/preview/android-arm64/other.apk` },
    data => { data.assets.arm64.url = `${origin}/preview/android-arm64/MyArtHub-Mobile-0.1.0-beta.1-arm64.apk` },
  ]
  for (const mutate of mutations) {
    const data = JSON.parse(makeMobileFeed())
    mutate(data)
    const response = await worker.fetch(request(), env(makeFeed(), JSON.stringify(data)))
    assert.equal(response.status, 200)
    const html = await response.text()
    assert.match(html, /下载 Windows 版/u)
    assert.doesNotMatch(html, /下载 Android 测试版/u)
  }
})

test('missing or malformed stable metadata shows a retry page without a download', async () => {
  for (const feed of [null, 'version: [', 'version: "0.1.11"', makeFeed().replace('346809326', '-1')]) {
    const response = await worker.fetch(request(), env(feed))
    assert.equal(response.status, 503)
    assert.match(response.headers.get('cache-control'), /no-store/u)
    assert.equal(response.headers.get('retry-after'), '60')
    const html = await response.text()
    assert.match(html, /稍后重试/u)
    assert.doesNotMatch(html, /href="https:.*\.exe/u)
  }
})

test('foreign, mismatched, credentialed and injected installer addresses are not displayed', async () => {
  for (const url of [
    'https://example.com/releases/0.1.11/abcdef12/a.exe',
    `${origin}/releases/0.1.10/abcdef12/a.exe`,
    'https://user@download.myarthub.top/releases/0.1.11/abcdef12/a.exe',
    `${origin}/releases/0.1.11/abcdef12/a.exe?bad=1`,
    `${origin}/releases/0.1.11/abcdef12/%22%3E%3Cscript%3E.exe`,
  ]) assert.equal((await worker.fetch(request(), env(makeFeed('0.1.11', url)))).status, 503)
})

test('R2 read failure returns a public retry message without leaking internal errors', async () => {
  const response = await worker.fetch(request(), { DOWNLOADS: { get: async () => { throw new Error('private service details') } } })
  assert.equal(response.status, 503)
  assert.doesNotMatch(await response.text(), /private service details/u)
})

test('HEAD and index work; other methods and paths do not consume R2', async () => {
  const head = await worker.fetch(request('/', 'HEAD'), env(makeFeed()))
  assert.equal(head.status, 200)
  assert.equal(await head.text(), '')
  const index = await worker.fetch(request('/index.html'), env(makeFeed()))
  assert.equal(index.status, 200)
  const unused = { DOWNLOADS: { get: () => assert.fail('Unexpected R2 read') } }
  const post = await worker.fetch(request('/', 'POST'), unused)
  assert.equal(post.status, 405)
  assert.equal(post.headers.get('allow'), 'GET, HEAD')
  assert.equal((await worker.fetch(request('/updates/win-x64/latest.yml'), unused)).status, 404)
})

test('root and index pages with shared-link query parameters retain the current download', async () => {
  for (const path of ['/?utm_source=friend', '/index.html?from=share']) {
    const response = await worker.fetch(request(path), env(makeFeed()))
    assert.equal(response.status, 200)
    assert.match(await response.text(), /下载 Windows 版/u)
  }
})

test('deployment covers shared-link queries and excludes R2 release and update paths', async () => {
  const config = JSON.parse(await readFile(new URL('../download-site/wrangler.jsonc', import.meta.url), 'utf8'))
  assert.deepEqual(config.routes.map(route => route.pattern), ['download.myarthub.top/*'])
  const exclusions = JSON.parse(await readFile(new URL('../download-site/r2-route-exclusions.json', import.meta.url), 'utf8'))
  assert.deepEqual(exclusions, [
    { pattern: 'download.myarthub.top/releases/*', script: null },
    { pattern: 'download.myarthub.top/updates/*', script: null },
    { pattern: 'download.myarthub.top/preview/android-arm64/*', script: null },
  ])
  assert.equal(config.r2_buckets[0].bucket_name, 'myarthub-downloads')
})
