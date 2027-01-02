/** Synthetic headers and main-process doubles. No client, account or shipped data. */
import assert from 'node:assert/strict'
import test from 'node:test'
import { createHash } from 'node:crypto'
import { EventEmitter, once } from 'node:events'
import { registerHooks } from 'node:module'
import { mkdir, mkdtemp, readFile, readdir, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { zipSync } from 'fflate'
import { createDesktopPet } from '../src/desktop-pet.mjs'
import { petPage } from '../src/pet-preview.mjs'
import { petStore } from '../src/pet-store.mjs'

const png = Buffer.alloc(33)
Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').copy(png)
png.writeUInt32BE(2, 16)
png.writeUInt32BE(1, 20)
const data = zipSync({ 'assets/pet/idle_0/1.png': png, 'assets/pet/wave_0/1.png': png })
const pins = { 'dsh-dafeiyu': { zipSha256: createHash('sha256').update(data).digest('hex') } }

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'pet28-runtime-'))
  const resourcesPath = join(root, 'resources')
  const folder = join(resourcesPath, 'pet-packs')
  await mkdir(folder, { recursive: true })
  const path = join(folder, 'dsh-dafeiyu.zip')
  const library = join(root, 'desktop-pet-v1.grid')
  const store = petStore(root)
  const events = new EventEmitter(), windows = [], selections = []
  const screen = new EventEmitter()
  screen.getDisplayMatching = () => ({ workArea: { x: 0, y: 0, width: 900, height: 700 } })
  const owner = { isDestroyed: () => false, getBounds: () => ({}) }
  const dialog = { async showOpenDialog() {
    assert.ok(selections.length, 'only a character-menu action may open a picker')
    return { filePaths: [selections.shift()] }
  } }
  class Window extends EventEmitter {
    constructor(options) {
      super()
      windows.push(this)
      this.webContents = Object.assign(new EventEmitter(), {
        ipc: new EventEmitter(), mainFrame: {}, setWindowOpenHandler() {}, isDestroyed: () => this.isDestroyed(),
        getURL: () => pathToFileURL(petPage()).href,
        send: (event, value) => {
          if (event !== 'pet:grid') return
          this.pack = value
          if (options.modal) {
            this.gesture('ready')
            this.gesture('accept')
          }
        },
      })
    }
    gesture(kind) { this.webContents.ipc.emit('pet:gesture', { senderFrame: this.webContents.mainFrame }, kind) }
    select(command) {
      this.gesture('menu')
      this.webContents.ipc.emit('pet:select', { senderFrame: this.webContents.mainFrame }, command)
    }
    show() {}
    focus() {}
    setFocusable() {}
    showInactive() { this.visible = true }
    isVisible() { return !!this.visible }
    isDestroyed() { return !!this.destroyed }
    destroy() { this.destroyed = true; this.emit('closed') }
    setBounds(value) { this.bounds = value }
    getBounds() { return this.bounds }
    async loadFile() {}
  }
  const hook = registerHooks({ resolve(id, context, next) {
    if (id === './pet-bundle.mjs' && context.parentURL.endsWith('/desktop-pet.mjs')) {
      return { shortCircuit: true, url: 'data:text/javascript,export const trustedPetPacks=' + encodeURIComponent(JSON.stringify(pins)) }
    }
    return next(id, context)
  } })
  const pet = createDesktopPet({ electron: { BrowserWindow: Window, screen, dialog, nativeTheme: { shouldUseDarkColors: false } }, store, resourcesPath,
    locale: () => 'zh', notify: () => events.emit('update') })
  const changed = async fn => {
    const update = once(events, 'update')
    fn()
    await update
  }
  const start = () => changed(() => pet.start(owner))
  const enable = value => pet.action({ command: 'enabled', value })
  t.after(async () => {
    hook.deregister()
    await pet.stop()
    await rm(root, { recursive: true, force: true })
  })
  return { root, path, library, store, pet, windows, selections, changed, start, enable }
}

test('first launch is off, a single switch enables the local pack, and restart respects both choices', async t => {
  const { root, path, pet, store, windows, start, enable } = await fixture(t)
  await start()
  assert.equal(pet.snapshot().enabled, false)
  assert.equal(pet.snapshot().warning, undefined)
  assert.deepEqual(await readdir(root), ['resources'])
  await assert.rejects(pet.action({ command: 'import' }))
  await writeFile(path, data)
  await enable(true)
  assert.equal(windows.length, 1)
  assert.ok(windows[0].visible)
  assert.deepEqual(Object.keys(windows[0].pack.clips), ['idle', 'waving'])
  assert.equal((await store.load()).enabled, true)
  assert.equal((await store.load()).installed, false)
  assert.deepEqual((await readdir(root)).sort(), ['desktop-pet-v1.json', 'resources'])
  await pet.stop()
  await start()
  assert.equal(pet.snapshot().enabled, true)
  await enable(false)
  await pet.stop()
  await start()
  assert.equal(pet.snapshot().enabled, false)
  assert.equal(windows.length, 2)
})

test('missing or mismatched data leaves the switch off, with a safe message and a working retry', async t => {
  const { path, pet, store, windows, start, enable } = await fixture(t)
  await start()
  for (const replacement of [undefined, Buffer.from('invalid')]) {
    if (replacement) await writeFile(path, replacement)
    await assert.rejects(enable(true), /内置桌宠资源/)
    assert.doesNotMatch(pet.snapshot().warning, /导入|\.zip|pet28|ENOENT/)
    assert.equal((await store.load()).enabled, false)
    assert.equal(windows.length, 0)
  }
  await writeFile(path, data)
  await enable(true)
  assert.equal(pet.snapshot().warning, undefined)
  assert.equal(pet.snapshot().enabled, true)
})

test('saved data takes priority, and a damaged cache falls back without deleting or replacing it', async t => {
  const { root, path, library, pet, store, windows, start, enable } = await fixture(t)
  const file = join(root, 'sample.png')
  await writeFile(file, png)
  await store.install(await store.prepare(file))
  await store.save({ installed: true, enabled: true, appearance: 'png' })
  await start()
  assert.equal(windows[0].pack.appearance, 'png')
  await enable(false)
  await writeFile(path, data)
  await writeFile(library, 'broken')
  await enable(true)
  assert.ok(windows[1].pack.clips.idle)
  assert.match(pet.snapshot().warning, /内置桌宠/)
  assert.equal(await readFile(library, 'utf8'), 'broken')
  assert.equal((await store.load()).appearance, 'png')
})

test('decoder failure retries a saved character with built-in data only once', async t => {
  const { root, path, library, pet, store, windows, start, changed } = await fixture(t)
  const file = join(root, 'sample.png')
  await writeFile(file, png)
  await store.install(await store.prepare(file))
  const saved = await readFile(library)
  await store.save({ installed: true, enabled: true, appearance: 'png' })
  await writeFile(path, data)
  await start()
  await changed(() => windows[0].gesture('error'))
  assert.ok(windows[1].pack.clips.idle)
  await changed(() => windows[1].gesture('error'))
  assert.equal(windows.length, 2)
  assert.equal(pet.snapshot().enabled, false)
  assert.match(pet.snapshot().warning, /缺失或损坏/)
  assert.equal((await store.load()).enabled, false)
  assert.deepEqual(await readFile(library), saved)
})

test('the pet menu can merge into the bundled actions and then replace the character after preview', async t => {
  const { root, path, store, windows, selections, start, enable, changed } = await fixture(t)
  await writeFile(path, data)
  await start()
  await enable(true)
  const extra = join(root, 'extra.zip')
  await writeFile(extra, zipSync({ 'assets/pet/eat_0/1.png': png }))
  selections.push(extra)
  await changed(() => windows[0].select('append'))
  assert.deepEqual([...(await store.read()).actions.keys()], ['idle', 'waving', 'eat'])
  assert.ok(windows[1].destroyed)
  await unlink(path)
  const portrait = join(root, 'sample.png')
  await writeFile(portrait, png)
  selections.push(portrait)
  await changed(() => windows[0].select('import'))
  assert.equal(windows[0].pack.appearance, 'png')
  assert.equal((await store.read()).appearance, 'png')
  assert.ok(windows[2].destroyed)
})
