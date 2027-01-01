/** Seven sequential paid image outputs through the native batch workflow. */
import { app, safeStorage } from 'electron'
import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { mkdirSync, copyFileSync, writeFileSync, appendFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { fetch, Agent } from 'undici'
import { AccountVault } from '../src/vault.mjs'
import { validateRelease } from '../src/config.mjs'
import { ImageReceipts } from '../src/image-receipts.mjs'
import { ImageBatches } from '../src/image-batches.mjs'
import { ImageLedger } from '../src/image-ledger.mjs'
import { imageCostUnits } from '../src/image-grants.mjs'
import { observeImageTask } from '../src/image-observation.mjs'
import { runImageOperation } from '../src/image-workflow.mjs'

const sessionId = 'paid-seven-20261031'
const cap = imageCostUnits('5')
const plan = [
  { id: '01-text-fish', operation: 'generate', intent: '生成一张蓝色大肥鱼干饭的卡通图片。',
    prompt: '圆滚滚的蓝色大肥鱼抱着大饭碗吃饭，可爱卡通，正方形构图，不要文字。', refs: [] },
  { id: '02-text-lantern', operation: 'generate', intent: '生成一张红色灯笼夜市的卡通图片。',
    prompt: '一条热闹的红色灯笼夜市街道，可爱卡通，正方形构图，不要文字。', refs: [] },
  { id: '03-edit-fish', operation: 'edit', intent: '编辑这张图片，把背景改成明亮的厨房。',
    prompt: '保留蓝色大肥鱼和饭碗，把背景改成明亮整洁的厨房，可爱卡通，不要文字。', refs: [{ index: 0, purpose: '要编辑的原图' }] },
  { id: '04-edit-lantern', operation: 'edit', intent: '修改这张图片，把背景改成雪夜。',
    prompt: '保留红色灯笼夜市的主体，把天气改成安静的雪夜，可爱卡通，不要文字。', refs: [{ index: 1, purpose: '要编辑的原图' }] },
  { id: '05-edit-two', operation: 'edit', intent: '编辑图片，把第一张图的主体放进第二张图的场景。',
    prompt: '按参考顺序：第一张是主体，第二张是场景。把蓝色大肥鱼放进灯笼夜市场景，可爱卡通，不要文字。', refs: [{ index: 0, purpose: '主体身份' }, { index: 1, purpose: '场景构图' }] },
  { id: '06-edit-results', operation: 'edit', intent: '修改图片，把参考图合成一张新的卡通海报。',
    prompt: '按参考顺序合成一张卡通海报：保留第一张的主体，吸收第二张的配色，不要文字。', refs: [{ index: 2, purpose: '主体与配色' }, { index: 3, purpose: '第二套配色' }] },
  { id: '07-generate-refs', operation: 'generate', intent: '用参考图生成一张新的卡通图片。',
    prompt: '参考图按顺序使用：第一张提供主体身份，第二张提供场景构图。生成一张新的可爱卡通图片，不要文字。', refs: [{ index: 4, purpose: '主体身份' }, { index: 5, purpose: '场景构图' }] },
]

function money(units) {
  const whole = units / 100_000_000n
  const fraction = (units % 100_000_000n).toString().padStart(8, '0').replace(/0+$/, '')
  return fraction ? `${whole}.${fraction}` : `${whole}`
}
function extensionFor(bytes, mediaType) {
  const data = Buffer.from(bytes)
  if (data.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'png'
  if (data.length >= 3 && data[0] === 255 && data[1] === 216 && data[2] === 255) return 'jpg'
  if (data.length >= 12 && data.subarray(0, 4).toString() === 'RIFF' && data.subarray(8, 12).toString() === 'WEBP') return 'webp'
  return { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' }[mediaType?.split(';')[0]]
}

async function qualify() {
  const args = process.argv.slice(2).filter(arg => arg !== '--')
  assert.ok(args.includes('--paid'), 'Paid acceptance requires explicit --paid authorization')
  const output = resolve(args.find(arg => !arg.startsWith('--')) ?? '')
  assert.notEqual(output, resolve('.'), 'An explicit acceptance output directory is required')
  app.setName('MyArtHub')
  const profile = join(output, 'protected-test-profile')
  mkdirSync(profile, { recursive: true })
  copyFileSync(join(app.getPath('appData'), 'MyArtHub', 'Local State'), join(profile, 'Local State'))
  app.setPath('userData', profile)
  await mkdir(output, { recursive: true })
  await app.whenReady()
  const account = await new AccountVault(join(app.getPath('appData'), 'MyArtHub', 'account.enc'), safeStorage).load()
  assert.ok(account?.credential && account.account?.id, 'An existing protected desktop login is required')
  const dispatcher = new Agent({ headersTimeout: 600000, bodyTimeout: 600000 })
  let prior = { scenarios: [] }
  try { prior = JSON.parse(await readFile(join(output, 'proof.json'), 'utf8')) } catch (error) { if (error.code !== 'ENOENT') throw error }
  const proof = { startedAt: prior.startedAt ?? new Date().toISOString(), resumedAt: new Date().toISOString(), sessionId,
    estimateCnyPerImage: '0.10', cumulativeCapCny: '5', historicalSpend: 'not separately verified; live quotes are enforced before submission',
    textCalls: 0, imageSubmissions: prior.imageSubmissions ?? 0, scenarios: Array.isArray(prior.scenarios) ? prior.scenarios : [], success: false }
  let spent = imageCostUnits('0')
  for (const quote of proof.quotes ?? []) spent += imageCostUnits(quote.cost)
  proof.cumulativeCny = money(spent)
  let active = 'setup'
  let lastQuote
  const saved = new Map()
  const log = message => appendFileSync(join(output, 'acceptance.log'), JSON.stringify({ at: new Date().toISOString(), ...message }) + '\n')
  const persist = async () => { await writeFile(join(output, 'proof.json'), JSON.stringify(proof, null, 2) + '\n') }
  const request = async (path, options = {}) => {
    const posting = path === '/api/desktop/tasks' && options.method === 'POST'
    if (posting && proof.imageSubmissions >= plan.length) throw new Error('拒绝超过七次付费提交')
    const response = await fetch(new URL(path, 'https://myarthub.top'), { ...options, dispatcher, redirect: 'error',
      signal: options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(600000)]) : AbortSignal.timeout(600000),
      headers: { ...(options.body ? { 'content-type': 'application/json' } : {}), ...options.headers, authorization: 'Bearer ' + account.credential } })
    if (!response.ok) {
      let detail = 'request failed'
      try { detail = (await response.json()).error?.message ?? detail } catch (_malformed) { /* Keep the status when the body is not JSON. */ }
      throw new Error(path + ': HTTP ' + response.status + ' ' + detail)
    }
    if (path === '/api/desktop/quotes' && options.method === 'POST') {
      const quote = (await response.clone().json()).quote
      const cost = quote?.maximumCny ?? quote?.exactCny
      if (typeof cost !== 'string') throw new Error('报价缺少有效金额，未派发')
      const units = imageCostUnits(cost)
      if (spent + units >= cap) throw new Error(`累计报价将达到 ${money(spent + units)} 元，未派发`)
      spent += units
      proof.cumulativeCny = money(spent)
      lastQuote = { scenario: active, quoteId: quote.id, cost, cumulativeCny: proof.cumulativeCny, expiresAt: quote.expiresAt }
      proof.quotes = [...(proof.quotes ?? []), lastQuote]
      log({ stage: 'quote', scenario: active, cost, cumulativeCny: proof.cumulativeCny, quoteId: quote.id })
      await persist()
    }
    if (posting) {
      proof.imageSubmissions++
      log({ stage: 'submit', scenario: active, submissions: proof.imageSubmissions })
      await persist()
    }
    return response
  }
  try {
    await request('/api/desktop/session')
    const release = validateRelease((await (await request('/api/desktop/model-config?clientVersion=0.1.10&schemaVersion=1')).json()).release, '0.1.10')
    proof.configVersion = release.version
    const model = release.content.models.find(item => item.kind === 'image' && item.publicId === release.content.defaults.image)
      ?? release.content.models.find(item => item.kind === 'image' && item.adapter?.imageEdit === true)
    assert.ok(model?.adapter?.imageEdit === true, 'Official image model must support references and editing')
    proof.imageModel = model.publicId
    const receipts = new ImageReceipts(join(output, 'operations'), account.account.id)
    await receipts.load()
    const batches = new ImageBatches(join(output, 'image-batches-v1'), account.account.id)
    await batches.load()
    const ledger = new ImageLedger(join(output, 'image-quota-v1.json'), account.account.id, { records: () => [...receipts.records.values()].map(entry => entry.record) })
    await ledger.load()
    assert.equal(receipts.warnings.length + batches.warnings.length, 0, 'Local image records are invalid; dispatch is stopped')
    const deps = { receipts, batches, ledger, accountId: account.account.id, content: release.content,
      preferences: { imageBudgetCny: '4.99' }, assertCurrent() {},
      confirm: async () => { throw Object.assign(new Error('拒绝追加每日图片额度'), { code: 'IMAGE_APPROVAL_DECLINED' }) },
      request, publish(result) { log({ stage: result.state, scenario: active, operationId: result.operationId }) },
      preview(assetId, bytes, mediaType) {
        const extension = extensionFor(bytes, mediaType)
        assert.ok(extension && bytes.byteLength > 1000, 'Generated image content is missing')
        const file = join(output, active + '.' + extension)
        writeFileSync(file, Buffer.from(bytes))
        saved.set(assetId, { file, bytes: bytes.byteLength, mime: mediaType?.split(';')[0] ?? 'image/' + extension, sha256: createHash('sha256').update(Buffer.from(bytes)).digest('hex') })
        return 'acceptance://' + assetId
      },
    }
    deps.observe = (wire, record, signal = undefined, publish = deps.publish) => observeImageTask(wire, record, { ...deps, signal, publish,
      assertCurrent() { deps.assertCurrent(); signal?.throwIfAborted() },
      request: (path, options = {}) => deps.request(path, { ...options, signal: options.signal ?? signal }) })
    const assets = []
    for (const scenario of plan) {
      active = scenario.id
      const existing = proof.scenarios.find(item => item.id === scenario.id && item.state === 'succeeded' && item.assetId)
      if (existing) { assets.push(existing.assetId); continue }
      const references = scenario.refs.map(ref => ({ kind: 'asset', assetId: assets[ref.index], purpose: ref.purpose }))
      assert.ok(references.every(ref => typeof ref.assetId === 'string' && ref.assetId), 'Required owned asset is missing')
      const human = { id: 'paid-seven-' + scenario.id, seq: 1, content: scenario.intent }
      const startedPosts = proof.imageSubmissions
      const result = await runImageOperation({ sessionId, callId: scenario.id, operation: scenario.operation, prompt: scenario.prompt, references, model: model.publicId, size: '1024x1024' }, human, deps)
      const child = result.children?.[0]
      const record = child ? receipts.records.get(child.operationId)?.record : undefined
      const assetId = result.images?.[0]?.assetId
      const file = assetId ? saved.get(assetId) : undefined
      const entry = { id: scenario.id, operation: scenario.operation, state: result.state, requestedCount: result.requestedCount,
        operationId: child?.operationId, taskId: child?.taskId ?? record?.taskId, assetId, quoteId: record?.quoteId,
        quoteCny: lastQuote?.scenario === scenario.id ? lastQuote.cost : undefined, n: record?.parameters?.n,
        referenceAssetIds: references.map(ref => ref.assetId), submittedNow: proof.imageSubmissions > startedPosts,
        file: file?.file, bytes: file?.bytes, sha256: file?.sha256 }
      proof.scenarios = [...proof.scenarios.filter(item => item.id !== scenario.id), entry]
      await persist()
      assert.equal(result.state, 'succeeded', scenario.id + ' ' + (result.error ?? result.state))
      assert.equal(result.succeededCount, 1)
      assert.equal(result.images?.length, 1)
      assert.equal(record?.parameters?.n, 1)
      assert.equal(record?.state, 'succeeded')
      assert.equal(record?.assetIds?.length, 1)
      assert.equal(references.map(ref => ref.assetId).join(), (record.references ?? []).map(ref => ref.assetId).join())
      assert.ok(file, 'Generated image was not saved')
      assets.push(assetId)
      log({ stage: 'scenario-succeeded', id: entry.id, assetId: entry.assetId, cumulativeCny: proof.cumulativeCny })
    }
    assert.equal(proof.scenarios.filter(scenario => scenario.state === 'succeeded').length, plan.length)
    assert.ok(proof.imageSubmissions >= 1 && proof.imageSubmissions <= plan.length)
    assert.ok(spent < cap)
    proof.cumulativeCny = money(spent)
    proof.success = true
  } catch (error) {
    proof.success = false
    proof.error = error.message
    proof.failedScenario = active
    throw error
  } finally {
    proof.completedAt = new Date().toISOString()
    await persist()
    await dispatcher.close()
    log({ stage: 'finished', success: proof.success, submissions: proof.imageSubmissions, cumulativeCny: proof.cumulativeCny, error: proof.error })
  }
}
void qualify().then(() => app.exit(0), error => { console.error(error.stack ?? error.message); app.exit(1) })
