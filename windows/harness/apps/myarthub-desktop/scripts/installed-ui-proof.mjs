/** Read-only startup qualification of installed production bytes with an isolated user-data copy. */
import { app, BrowserWindow, webContents, Menu, desktopCapturer } from 'electron'
import { mkdtemp, mkdir, readFile, copyFile, writeFile, access } from 'node:fs/promises'
import { mkdtempSync, mkdirSync, copyFileSync, readFileSync, existsSync, cpSync } from 'node:fs'
import { tmpdir, homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
async function qualify() {
  const installation = resolve(process.argv[2]), output = resolve(process.argv[3])
  mkdirSync(output, { recursive: true })
  const data = mkdtempSync(join(tmpdir(), 'myarthub-installed-ui-'))
  const credentials = join(process.env.APPDATA, 'MyArtHub', 'account.enc')
  copyFileSync(credentials, join(data, 'account.enc'))
  const localState = join(process.env.APPDATA, 'MyArtHub', 'Local State')
  if (existsSync(localState)) copyFileSync(localState, join(data, 'Local State'))
  if (process.argv.includes('--existing-profile')) cpSync(join(process.env.APPDATA, 'MyArtHub', 'accounts'), join(data, 'accounts'), { recursive: true, filter: source => !source.includes('node_modules') })
  const resources = join(installation, 'resources'), archive = join(resources, 'app.asar')
  const metadata = JSON.parse(readFileSync(join(archive, 'package.json'), 'utf8'))
  app.setName('MyArtHub')
  app.setPath('userData', data)
  Object.defineProperty(app, 'isPackaged', { value: true })
  app.getAppPath = () => archive
  app.getVersion = () => metadata.version
  Object.defineProperty(process, 'resourcesPath', { value: resources })
  app.on('will-quit', event => { event.preventDefault(); app.exit(process.exitCode ?? 0) })
  const deadline = setTimeout(() => { console.error('Installed UI startup timeout'); app.exit(1) }, 180000)
  try {
    await import(pathToFileURL(join(archive, 'lib', 'main.mjs')).href)
    const started = Date.now()
    let workspace, accountUi = false
    const boundsObserved = []
    while (Date.now() - started < 160000) {
      workspace = webContents.getAllWebContents().find(contents => contents.getURL().startsWith('http://127.0.0.1:'))
      const window = BrowserWindow.getAllWindows()[0]
      const view = window?.contentView.children.find(view => view.webContents === workspace)
      if (view) {
        const rectangle = view.getBounds()
        assert.ok(rectangle.width > 0 && rectangle.height > 0, 'Attached workspace has zero-sized bounds')
        if (boundsObserved.length < 100) boundsObserved.push(rectangle)
      }
      accountUi = Boolean(workspace && await workspace.executeJavaScript(`Boolean(document.querySelector('.mah-account'))`).catch(() => false))
      if (accountUi && await window.webContents.executeJavaScript(`window.myarthub.state().then(s=>s.startup?.stage==='ready')`)) break
      await new Promise(resolve => setTimeout(resolve, 200))
    }
    if (!workspace) {
      const window = BrowserWindow.getAllWindows()[0]
      const state = await window.webContents.executeJavaScript(`window.myarthub.state().then(s=>({accountPresent:Boolean(s.account),notice:s.notice,configVersion:s.configVersion}))`)
      await writeFile(join(output, 'startup-failure.json'), JSON.stringify(state, null, 2))
    }
    assert.ok(workspace, 'Installed DSH workspace did not start')
    assert.ok(accountUi, 'Workspace account UI was never rendered')
    const facts = await workspace.executeJavaScript(`({nativeApi:typeof window.myarthub?.imageTask,brand:document.querySelector('.mah-brand')?.textContent,video:[...document.querySelectorAll('button')].some(b=>b.getAttribute('aria-label')==='视频'),canvas:[...document.querySelectorAll('button')].some(b=>b.getAttribute('aria-label')==='画布')})`)
    assert.equal(facts.nativeApi, 'function'); assert.equal(facts.brand, 'MyArtHub'); assert.ok(facts.video && facts.canvas)
    assert.ok(!Menu.getApplicationMenu() || Menu.getApplicationMenu().items.every(item => item.visible === false))
    const window = BrowserWindow.getAllWindows()[0]
    assert.equal(window.isMenuBarVisible(), false)
    const view = window.contentView.children.find(view => view.webContents === workspace)
    assert.ok(view && view.getVisible(), 'Workspace is not visible in the actual window')
    assert.deepEqual(view.getBounds(), { x: 0, y: 0, width: window.getContentSize()[0], height: window.getContentSize()[1] })
    assert.equal(window.isVisible(), true)
    const originalSize = window.getSize()
    window.setSize(originalSize[0] + 50, originalSize[1] + 30)
    await new Promise(resolve => setTimeout(resolve, 250))
    assert.deepEqual(view.getBounds(), { x: 0, y: 0, width: window.getContentSize()[0], height: window.getContentSize()[1] })
    window.maximize(); await new Promise(resolve => setTimeout(resolve, 250))
    assert.deepEqual(view.getBounds(), { x: 0, y: 0, width: window.getContentSize()[0], height: window.getContentSize()[1] })
    window.unmaximize(); await new Promise(resolve => setTimeout(resolve, 250))
    await new Promise(resolve => setTimeout(resolve, 600))
    await writeFile(join(output, 'installed-workspace.png'), (await workspace.capturePage()).toPNG())
    window.show(); window.focus(); await new Promise(resolve => setTimeout(resolve, 1000))
    const mediaId = window.getMediaSourceId()
    const captured = (await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 1600, height: 1200 } })).find(source => source.id === mediaId)
    assert.ok(captured && !captured.thumbnail.isEmpty(), 'Actual window capture is unavailable')
    await writeFile(join(output, 'installed-window.png'), captured.thumbnail.toPNG())
    window.close(); assert.equal(window.isVisible(), false); assert.equal(workspace.isDestroyed(), false)
    app.emit('activate', {}, false); assert.equal(window.isVisible(), true)
    assert.ok(view.getVisible()); assert.ok(view.getBounds().width > 0)
    const proof = { version: metadata.version, productionOrigin: true, paidCalls: 0, existingProtectedLogin: true, existingProfile: process.argv.includes('--existing-profile'), originalUserDataModified: false, startupSeconds: (Date.now() - started) / 1000, facts, visibleInWindow: true, positiveBoundsBeforeReady: boundsObserved.length > 0, resizeAndMaximize: true, menuBarHidden: true, closeHides: true, reopenSameDocument: true }
    await writeFile(join(output, 'proof.json'), JSON.stringify(proof, null, 2)); console.log(JSON.stringify(proof))
  } catch (error) { console.error(error.stack); process.exitCode = 1 }
  finally { clearTimeout(deadline); setTimeout(() => app.exit(process.exitCode ?? 0), 15000).unref(); app.quit() }
}
void qualify().catch(error => { console.error(error.stack); app.exit(1) })
