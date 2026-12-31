import { test } from 'node:test'
import assert from 'node:assert/strict'
import { openBrowserEntry } from '../src/browser-entry.mjs'
import { sites } from '../src/prism-site.mjs'

function fixture() {
  const opened = []
  const deps = {
    origin: sites[0], assertCurrent() {},
    request: assert.fail,
    async openExternal(url) { opened.push(url) },
  }
  return { deps, opened }
}

for (const [path, page] of [['/images','/site/image'], ['/videos','/site/video'], ['/canvas','/site/library'], ['/wallet','/wallet']]) {
  test('opens only the fixed Prism page for ' + path + ' without a ticket request', async () => {
    const {deps,opened} = fixture()
    await openBrowserEntry({path},deps)
    assert.deepEqual(opened,[deps.origin + page])
  })
}

test('no desktop asset or session reference crosses the browser boundary', async () => {
  const {deps,opened} = fixture()
  for (const path of ['/videos','/canvas']) {
    await assert.rejects(openBrowserEntry({path,assetId:'private',sessionId:'private'},deps),/选择参考图/)
    await openBrowserEntry({path,sessionId:'private'},deps)
  }
  assert.deepEqual(opened,[deps.origin + '/site/video', deps.origin + '/site/library'])
})

test('unknown paths, origins and stale accounts cannot launch a page', async () => {
  const {deps,opened} = fixture()
  for (const path of ['//outside.invalid','/videos?secret=bad','/canvas#bad']) await assert.rejects(openBrowserEntry({path},deps))
  await assert.rejects(openBrowserEntry({path:'/videos'},{...deps,origin:'https://outside.invalid'}))
  deps.assertCurrent=()=>{throw new Error('account changed')}
  await assert.rejects(openBrowserEntry({path:'/videos'},deps),/account changed/)
  assert.deepEqual(opened,[])
})

test('operating system launch failures propagate to the card', async () => {
  const {deps} = fixture()
  deps.openExternal=async()=>{throw new Error('launch failed')}
  await assert.rejects(openBrowserEntry({path:'/canvas'},deps),/launch failed/)
})
