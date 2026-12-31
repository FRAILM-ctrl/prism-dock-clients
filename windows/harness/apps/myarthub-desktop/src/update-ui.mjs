/** Settings and non-modal status for the desktop product's signed release channel. */
import { createElement as h, useSyncExternalStore } from 'react'

const words = {
  zh: {
    current: '当前版本', check: '检查更新', loading: '正在读取版本…', checking: '正在检查更新…',
    disabled: '仅 Windows x64 正式版支持检查更新', latest: '当前已是最新版本',
    checkFailed: '无法检查更新，请检查网络后重试', available: '发现新版本', review: '查看并下载',
    later: '稍后', hint: '稍后可在“通用设置 → 版本与更新”中检查更新',
    downloading: '正在下载', cancel: '取消下载', cancelled: '已取消下载',
    manifestFailed: '无法验证新版信息，未下载安装包。请稍后再检查更新',
    integrityFailed: '安装包未通过校验，请勿运行，请重新检查更新',
    downloadFailed: '下载失败，请检查网络和可用空间后重新检查更新',
    verifying: '正在校验安装包…', ready: '安装包已校验', reveal: '安装选项',
    unsigned: '安装包未做 Windows 数字签名，需手动安装', close: '关闭',
  },
  en: {
    current: 'Current version', check: 'Check for updates', loading: 'Reading version…', checking: 'Checking for updates…',
    disabled: 'Updates are available in Windows x64 releases only', latest: 'Prism Dock is up to date',
    checkFailed: 'Could not check for updates. Check your connection and try again.', available: 'New version', review: 'Review download',
    later: 'Later', hint: 'Check again in General → Version and updates',
    downloading: 'Downloading', cancel: 'Cancel download', cancelled: 'Download cancelled',
    manifestFailed: 'Could not verify the release. No installer was downloaded. Check again later.',
    integrityFailed: 'Installer verification failed. Do not run this file. Check for updates again.',
    downloadFailed: 'Download failed. Check your connection and free space, then check for updates again.',
    verifying: 'Verifying installer…', ready: 'Installer verified', reveal: 'Installation options',
    unsigned: 'This Windows installer is unsigned. Install it manually.', close: 'Close',
  },
}

function UpdateContent({ state, source, t, settings }) {
  const { phase, current, version, sizeText, notes, percent } = state
  const locked = ['checking', 'downloading', 'verifying', 'disabled', 'loading'].includes(phase)
  const button = (action, label, disabled = false) => h('button', {
    className: 'mah-button', type: 'button', disabled, onClick: () => source.request(action),
  }, t(label))
  const downloading = phase === 'downloading'
  const failed = phase.endsWith('Failed')
  const closeOnly = failed || phase === 'latest'
  return h('div', { className: 'mah-update' },
    settings && h('div', { className: 'mah-update-row' },
      h('strong', null, 'Prism Dock · ', t('current'), ' ', current ?? '—'), button('check', 'check', locked)),
    phase !== 'idle' && h('div', { role: failed ? 'alert' : 'status' },
      t(phase), version && ' ' + version + ' · ' + sizeText, downloading && ' · ' + percent + '%'),
    downloading && h('progress', { max: 100, value: percent, 'aria-label': t('downloading') }),
    phase === 'available' && h('div', { className: 'mah-update-notes' }, notes),
    phase === 'available' && !settings && h('small', null, t('hint')),
    phase === 'ready' && h('small', null, t('unsigned')),
    (['available', 'ready', 'downloading'].includes(phase) || (!settings && closeOnly)) && h('div', { className: 'mah-actions' },
      !settings && !downloading && button('later', closeOnly ? 'close' : 'later'),
      downloading && button('cancel', 'cancel'),
      phase === 'available' && button('review', 'review'),
      phase === 'ready' && button('reveal', 'reveal'),
      !settings && failed && button('check', 'check')))
}

function Settings({ source, t }) {
  const state = useSyncExternalStore(source.subscribe, source.read)
  return h(UpdateContent, { state, source, t, settings: true })
}

function editing() {
  if (document.hidden || !document.hasFocus()) return true
  const element = document.activeElement
  if (element?.matches('input, textarea')) return true
  return Boolean(element?.isContentEditable && element.textContent.trim())
}

function observeFocus(refresh) {
  const events = ['focus', 'blur', 'input', 'visibilitychange', 'compositionend']
  for (const event of events) window.addEventListener(event, refresh, true)
  return () => { for (const event of events) window.removeEventListener(event, refresh, true) }
}

function Notice({ source, state, t }) {
  const busy = useSyncExternalStore(source.observeSessions, source.running)
  const typing = useSyncExternalStore(observeFocus, editing)
  if (busy || typing) return null
  return h('aside', { className: 'mah-card mah-update-notice', 'aria-label': 'Prism Dock' },
    h(UpdateContent, { source, state, t, settings: false }))
}

function Overlay({ source, t }) {
  const state = useSyncExternalStore(source.subscribe, source.read)
  return state.show && h(Notice, { source, state, t })
}

/**
 * @param {object} ctx Product plugin scope.
 * @param {object} api Workspace-only update operations.
 */
export function installSoftwareUpdate(ctx, api) {
  if (!api) return
  const locale = 'prismSoftwareUpdate'
  ctx.effect(() => ctx.locale.register(locale, words), 'Prism Dock: software update labels')
  const listeners = new Set()
  let state = { phase: 'loading' }
  const publish = next => {
    state = next
    for (const listener of listeners) listener()
  }
  const failed = () => publish({ current: state.current, phase: 'checkFailed' })
  const source = {
    read: () => state,
    subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener) },
    observeSessions: listener => ctx.sessions.list.subscribe(listener),
    running: () => Object.values(ctx.sessions.list.getSnapshot().byId).some(row => row.running),
    request: action => { void api[action]().catch(failed) },
  }
  ctx.effect(() => {
    const initial = state
    let active = true
    const off = api.subscribe(publish)
    void api.read().then(value => {
      if (active && state === initial) publish(value ?? { phase: 'disabled' })
    }, () => { if (active && state === initial) failed() })
    return () => { active = false; off(); listeners.clear() }
  }, 'Prism Dock: software update status')
  for (const [name, component] of [['settings.general.group.updates.item', Settings], ['shell.overlay', Overlay]]) {
    ctx.slots.inject(name, () => ctx.slots.register({
      name, id: 'prism-software-update', order: 91, locale, inject: () => ({ source }),
    }, component))
  }
}
