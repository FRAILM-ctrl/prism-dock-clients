/** Product-only Windows update flow. The renderer cannot supply a URL, a path or download consent. */
import { checkRelease, stableVersion } from './update-release.mjs'
import { beginCheck, saveInstaller, verifiedPath } from './update-storage.mjs'
import { productIdentity } from './product-identity.mjs'

const interval = 6 * 60 * 60_000
const channel = 'prism:software-update'

/**
 * @param {object} options Desktop launch context.
 * @returns {boolean} Whether this is a normal Windows release.
 */
export function updateEnabled({ app, runtime, explicitProfile, fixture }) {
  return app.isPackaged && app.getName() === productIdentity.name && stableVersion(app.getVersion())
    && runtime.platform === 'win32' && runtime.arch === 'x64' && runtime.type === 'browser'
    && !explicitProfile && !fixture && !runtime.defaultApp && !runtime.env.ELECTRON_RUN_AS_NODE
    && !runtime.env.NODE_TEST_CONTEXT && !runtime.env.VITEST && !runtime.env.CI
    && !['test', 'development'].includes(runtime.env.NODE_ENV) && !runtime.env.DSH_DESKTOP_DEV_APP
    && !runtime.argv.some(value => /^--(?:test|cli|headless|smoke-test|remote-debugging-port)(?:=|$)/u.test(value))
}

function summary(release) {
  const { version, notes, size } = release
  const sizeText = size < 1048576 ? size.toLocaleString('zh-CN') + ' B' : (size / 1048576).toFixed(1) + ' MiB'
  return { version, notes, sizeText }
}

/**
 * @param {object} options Window, native dialogs, private network session factory and product profile.
 * @returns {object} Stop drains the current workspace before host shutdown. A new workspace binds on read.
 */
export function attachSoftwareUpdate({ window, dialog, shell, powerMonitor, openSession, root, current, enabled, key }) {
  const contents = window.webContents
  const ipc = contents.ipc
  let state = { phase: enabled ? 'idle' : 'disabled' }
  let release, saved, lifetime, download, session, pending, checking, timer, stopping
  let delayElapsed = false

  const trusted = frame => !window.isDestroyed() && !contents.isDestroyed() && frame && frame === contents.mainFrame
    && /^dsh-app:\/\/app\/(?:[?#].*)?$/u.test(frame.url)
  const foreground = () => !window.isDestroyed() && window.isVisible() && !window.isMinimized() && window.isFocused()
  const snapshot = () => ({ current, ...state })
  const publish = next => {
    if (!lifetime || lifetime.signal.aborted) return
    state = next
    if (!contents.isDestroyed() && trusted(contents.mainFrame)) contents.send(channel, snapshot())
  }
  const offer = (show = true) => publish({ phase: 'available', ...summary(release), show })
  const ready = (show = true) => publish({ phase: 'ready', ...summary(saved.release), show })

  async function ask(message, detail, action) {
    const frame = contents.mainFrame
    if (!foreground() || !trusted(frame)) return false
    const signal = lifetime.signal
    const result = await dialog.showMessageBox(window, {
      title: 'Prism Dock · 软件更新', type: 'info', message, detail,
      buttons: ['稍后', action], defaultId: 0, cancelId: 0, signal,
    })
    return !signal.aborted && result.response === 1 && foreground() && trusted(frame)
  }

  async function confirmDownload() {
    const { version, sizeText, notes } = summary(release)
    if (!await ask('发现新版本 Prism Dock ' + version + '（' + sizeText + '）',
      notes + '\n\n下载后不会自动安装或退出。稍后可在“通用设置 → 版本与更新”中检查更新。', '确认下载')) {
      offer(false)
      return
    }
    download = new AbortController()
    const signal = AbortSignal.any([lifetime.signal, download.signal, AbortSignal.timeout(60 * 60_000)])
    const progress = percent => {
      if (state.phase === 'downloading' && state.percent === percent) return
      publish({ phase: 'downloading', ...summary(release), percent, show: true })
      if (!window.isDestroyed()) window.setProgressBar(percent / 100)
    }
    try {
      progress(0)
      saved = await saveInstaller({ root, session, release, signal, progress })
      ready()
    } catch (error) {
      if (download.signal.aborted && error.name === 'AbortError') publish({ phase: 'cancelled' })
      else if (error.name === 'DataError') publish({ phase: 'integrityFailed', show: true })
      else publish({ phase: 'downloadFailed', show: true })
    } finally {
      download = undefined
      if (!window.isDestroyed()) window.setProgressBar(-1)
    }
  }

  async function reveal() {
    if (!await ask('Prism Dock ' + saved.release.version + ' 已通过完整性校验',
      '此安装包未做 Windows 数字签名（Authenticode）。请保存工作，从托盘退出 Prism Dock，再自行双击安装包。请勿绕过 Windows 安全提示。', '在文件夹中显示')) {
      ready(false)
      return
    }
    publish({ phase: 'verifying', show: true })
    const path = await verifiedPath(saved, lifetime.signal)
    if (foreground() && trusted(contents.mainFrame)) shell.showItemInFolder(path)
    ready(false)
  }

  function schedule(delay) {
    clearTimeout(timer)
    timer = setTimeout(() => {
      delayElapsed = true
      resume()
    }, delay)
    timer.unref()
  }

  async function check(manual) {
    const attempt = { manual, show: state.show === true && state.phase.endsWith('Failed') }
    checking = attempt
    const signal = lifetime.signal
    if (manual) publish({ phase: 'checking' })
    let delay = interval
    try {
      let remaining = await beginCheck(root, manual ? 0 : interval)
      if (remaining && attempt.manual) remaining = await beginCheck(root, 0)
      if (remaining) {
        delay = remaining
        return
      }
      signal.throwIfAborted()
      session ??= await openSession()
      const result = await checkRelease(session, current, signal, key)
      signal.throwIfAborted()
      checking = undefined
      release = result
      if (!release) {
        publish({ phase: attempt.manual ? 'latest' : 'idle', show: attempt.manual && attempt.show })
      } else if (saved && saved.release.sha256 === release.sha256 && saved.release.version === release.version
        && saved.release.size === release.size) {
        ready(attempt.manual)
      } else if (attempt.manual && foreground()) {
        await confirmDownload()
      } else {
        offer(attempt.dismissedVersion !== release.version)
      }
    } catch (error) {
      if (attempt.manual) {
        const invalid = error.name === 'DataError' || error instanceof SyntaxError || error.code === 'ERR_ENCODING_INVALID_ENCODED_DATA'
        publish({ phase: invalid ? 'manifestFailed' : 'checkFailed', show: attempt.show })
      }
    } finally {
      checking = undefined
      if (!signal.aborted) schedule(delay)
    }
  }

  function run(action) {
    if (pending) return pending
    pending = action().catch(() => {
      saved = undefined
      publish({ phase: action === reveal ? 'integrityFailed' : 'downloadFailed', show: true })
    }).finally(() => { pending = undefined })
    return pending
  }

  function resume() {
    if (!lifetime || lifetime.signal.aborted || !delayElapsed || !foreground() || !trusted(contents.mainFrame)) return
    void run(() => check(false))
  }

  async function stop() {
    if (stopping) return stopping
    if (!lifetime) return
    lifetime.abort()
    clearTimeout(timer)
    delayElapsed = false
    stopping = Promise.resolve(pending).finally(() => {
      lifetime = release = saved = stopping = undefined
      state = { phase: 'idle' }
    })
    return stopping
  }

  ipc.handle(channel, async (event, action, ...extra) => {
    if (event.sender !== contents || !trusted(event.senderFrame) || extra.length) return
    if (action === 'read') {
      if (stopping) {
        await stopping
        if (!trusted(event.senderFrame)) return
      }
      if (enabled && !lifetime) {
        lifetime = new AbortController()
        schedule(6_000)
      }
      return snapshot()
    }
    if (!lifetime || lifetime.signal.aborted || !foreground()) return
    if (action === 'cancel') {
      download?.abort()
      return
    }
    if (action === 'later' && state.show && state.phase !== 'downloading') {
      if (checking && state.phase === 'available') checking.dismissedVersion = state.version
      publish({ ...state, show: false })
      return
    }
    if (pending) {
      // Join an automatic GET instead of dropping a click or making a second request.
      if (action === 'check' && checking && !checking.manual) {
        checking.manual = true
        publish({ phase: 'checking' })
      }
      return pending
    }
    if (action === 'check') return run(() => check(true))
    if (action === 'review' && state.phase === 'available') return run(confirmDownload)
    if (action === 'reveal' && state.phase === 'ready') return run(reveal)
  })
  if (enabled) {
    for (const event of ['focus', 'show', 'restore']) window.on(event, resume)
    powerMonitor.on('resume', resume)
    contents.on('did-navigate', stop)
    window.once('closed', () => {
      powerMonitor.off('resume', resume)
      for (const event of ['focus', 'show', 'restore']) window.off(event, resume)
      contents.off('did-navigate', stop)
      void stop()
    })
  }
  return { stop }
}
