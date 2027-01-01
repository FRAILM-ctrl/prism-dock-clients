// @vitest-environment jsdom
/** Exercise the desktop plugin with the real sidebar, General settings and slot renderer. */
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { SlotTestRuntime, themeSnapshot } from '@deepseek-ai/dsh-client-test-runtime'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { en } from '../../../packages/client/locale/src/locales/en.ts'
import { zh } from '../../../packages/client/locale/src/locales/zh.ts'
import * as primitives from '@deepseek-ai/dsh-client-ui-primitives/client'
import * as sidebar from '@deepseek-ai/dsh-client-ui-sidebar/client'
import * as settings from '@deepseek-ai/dsh-client-ui-settings-general/client'
import { act, fireEvent, screen, within } from '@testing-library/react'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'

// The product imports stylesheets as strings and shares the shell's React and primitives.
const React: typeof import('react') = createRequire(resolve(import.meta.dirname, '../../../packages/client/ui-primitives/package.json'))('react')
const h = React.createElement
// esbuild expects the Node TextEncoder and Uint8Array to share a realm.
vi.stubGlobal('Uint8Array', new TextEncoder().encode('').constructor)
const { buildSync }: typeof import('esbuild') = createRequire(import.meta.url)('esbuild')
const client = buildSync({
  absWorkingDir: import.meta.dirname, entryPoints: ['../src/client-ui.mjs'],
  bundle: true, write: false, platform: 'browser', format: 'cjs', loader: { '.css': 'text' },
  external: ['react', '@deepseek-ai/dsh-client-ui-primitives'],
})
vi.unstubAllGlobals()
const plugin = { exports: { inject: [] as string[], apply: (_ctx: Context) => {} } }
new Function('require', 'module', 'exports', client.outputFiles[0]!.text)(
  (name: string) => name === 'react' ? React : primitives, plugin, plugin.exports)

const scroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView')
afterEach(() => {
  if (scroll) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', scroll)
  else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
  vi.unstubAllGlobals()
})

async function workspace(language: 'zh' | 'en') {
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() })
  const runtime = await SlotTestRuntime.create()
  onTestFinished(() => runtime.dispose())
  const { ctx } = runtime
  const locale = new LocaleRuntime(ctx)
  locale.register('common', { zh, en })
  locale.setLocale(language)
  ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  runtime.remote.$host.isLoopback = false
  runtime.remote.provideNamespaces({ settings: {} })
  ctx.provide('connection', { state: createSnapshotStore('connected') } as never)
  ctx.provide('modules', {} as never)
  ctx.provide('configForms', { developerTools: { enabled: createSnapshotStore(false) } } as never)
  ctx.provide('shortcuts', { catalog: createSnapshotStore([]), register: () => () => {} } as never)
  ctx.provide('layout', { toggleSidebar: vi.fn() })
  ctx.provide('uiWorkspace', { startSession: vi.fn() } as never)
  const setTheme = vi.fn()
  ctx.provide('theme', { overrideTokens: () => () => {}, setTheme } as never)
  const state = { account: { id: 'sample', name: 'Test user' }, configVersion: 'fixture' }
  let publish: (value: object) => void
  const api = {
    state: async () => state, setLocale: vi.fn(),
    onState(callback: typeof publish) { publish = callback; return () => {} },
    openNetworkSettings: vi.fn(), logout: vi.fn(), restoreOfficial: vi.fn(), updateModels: vi.fn(),
  }
  vi.stubGlobal('myarthub', api)
  await runtime.declare({ sidebar: { kind: 'single', scope: 'root' } })
  await runtime.mount({ inject: sidebar.inject, apply: sidebar.apply })
  await runtime.mount({ inject: settings.inject, apply: settings.apply })
  return { runtime, api, setTheme, update: (value: object) => act(() => publish(value)) }
}

function remotePlugin() {
  const pair = vi.fn(), update = vi.fn()
  function Remote({ wide }: { wide: boolean }) {
    return h(React.Fragment, null, h('button', { onClick: pair }, wide ? 'Pair device' : 'Pair'),
      h('button', { onClick: update }, 'Remote ↑0.7.0'))
  }
  return {
    pair, update,
    apply(ctx: Context) {
      Object.assign(ctx.fiber, { entry: { options: { name: 'ds-harness-remote/client' } } })
      ctx.slots.inject('sidebar.footer.action', () =>
        ctx.slots.register({ name: 'sidebar.footer.action', id: 'arbitrary-action-id' }, Remote))
    },
  }
}

it('keeps unrelated footer actions, moves the original Remote controls, and restores defaults on unload', async () => {
  const { runtime } = await workspace('en')
  const remote = remotePlugin()
  const other = vi.fn()
  await runtime.mount({ inject: ['slots'], apply(ctx: Context) {
    ctx.slots.register({ name: 'sidebar.footer.action', id: 'other' }, () => h('button', { onClick: other }, 'Other'))
  } })
  const product = await runtime.mount(plugin.exports)
  const view = runtime.renderSlot('sidebar', { collapsed: true, width: 56, drawer: false, animating: false })
  const rail = within(view.container)
  fireEvent.click(rail.getByRole('button', { name: 'Other' }))
  expect(other).toHaveBeenCalledOnce()
  fireEvent.click(rail.getByRole('button', { name: 'Settings' }))
  const group = within(screen.getByRole('region', { name: 'Prism Dock' }))
  expect(group.queryByText('Other')).toBeNull()
  expect(group.getByText('Test user')).toBeTruthy()
  const entry = await runtime.mount({ inject: ['slots'], apply: remote.apply })
  expect(screen.getAllByText('Test user')).toHaveLength(1)
  expect(screen.getAllByText('Remote ↑0.7.0')).toHaveLength(1)
  fireEvent.click(group.getByText('Pair device'))
  fireEvent.click(group.getByText('Remote ↑0.7.0'))
  expect(remote.pair).toHaveBeenCalledOnce()
  expect(remote.update).toHaveBeenCalledOnce()
  await entry.dispose()
  expect(group.queryByText('Remote ↑0.7.0')).toBeNull()
  await runtime.mount({ inject: ['slots'], apply: remote.apply })
  fireEvent.click(screen.getByRole('button', { name: 'Close' }))
  expect(rail.queryByText('Test user')).toBeNull()
  expect(screen.queryByText('Remote ↑0.7.0')).toBeNull()
  await product.dispose()
  expect(rail.getByText('Pair')).toBeTruthy()
  expect(rail.getByText('Remote ↑0.7.0')).toBeTruthy()
})

it.each(['zh', 'en'] as const)('keeps account commands and localized feedback in Settings (%s)', async language => {
  const { runtime, api, setTheme, update } = await workspace(language)
  const chinese = language === 'zh'
  const remote = remotePlugin()
  await runtime.mount({ inject: ['slots'], apply: remote.apply })
  await runtime.mount(plugin.exports)
  runtime.renderSlot('sidebar', { collapsed: false, width: 300, drawer: false, animating: false })
  expect(screen.queryByText('Test user')).toBeNull()
  expect(screen.queryByText('Remote ↑0.7.0')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: chinese ? '设置' : 'Settings' }))
  const dialog = screen.getByRole('dialog')
  const account = within(dialog).getByRole('button', { name: chinese ? 'Prism Dock 账号' : 'Prism Dock account' })
  expect(within(dialog).getByText('Pair device')).toBeTruthy()
  fireEvent.click(account)
  expect(dialog.contains(screen.getByRole('menu'))).toBe(false)
  expect(screen.getByText(chinese ? '官方模型配置 fixture' : 'Official model configuration fixture')).toBeTruthy()
  expect(screen.getByText(chinese ? '模型配置' : 'Model configuration')).toBeTruthy()
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
  expect(account.getAttribute('aria-expanded')).toBe('false')
  expect(screen.getByRole('dialog')).toBe(dialog)
  const select = async (name: string) => {
    fireEvent.click(account)
    await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name })) })
  }
  await select(chinese ? '网络设置' : 'Network settings')
  expect(api.openNetworkSettings).toHaveBeenCalledOnce()
  await select(chinese ? '更新模型配置' : 'Update model configuration')
  expect(api.updateModels).toHaveBeenCalledOnce()
  await select(chinese ? '恢复官方推荐' : 'Restore official defaults')
  expect(api.restoreOfficial).toHaveBeenCalledOnce()
  await select(chinese ? '切换为黑色' : 'Switch to black')
  expect(setTheme).toHaveBeenCalledWith('dark')
  act(() => { runtime.theme.set(themeSnapshot({ colorScheme: 'dark' })) })
  await select(chinese ? '切换为米白色' : 'Switch to warm ivory')
  expect(setTheme).toHaveBeenLastCalledWith('light')
  expect(api.logout).not.toHaveBeenCalled()
  api.logout.mockRejectedValueOnce(new Error('Sign-out cancelled'))
  await select(chinese ? '退出登录' : 'Sign out')
  expect(api.logout).toHaveBeenCalledOnce()
  expect(within(dialog).getByText('Sign-out cancelled')).toBeTruthy()
  update({ account: null })
  expect(within(dialog).getByText(chinese ? '未登录' : 'Signed out')).toBeTruthy()
  expect(within(dialog).getByText(chinese ? /登录窗口/ : /Sign in from/)).toBeTruthy()
  fireEvent.click(account)
  expect(screen.queryByRole('menuitem', { name: chinese ? '退出登录' : 'Sign out' })).toBeNull()
})
