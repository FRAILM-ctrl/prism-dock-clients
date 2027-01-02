/** Render the product settings row with the actual Switch, without starting Electron. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire, registerHooks } from 'node:module'
import { readFileSync } from 'node:fs'
import { JSDOM } from 'jsdom'
import ts from 'typescript'

const ui = new URL('../../../packages/client/ui-primitives/', import.meta.url)
const requireUI = createRequire(new URL('package.json', ui))
const { act, createElement } = requireUI('react')
const { createRoot } = requireUI('react-dom/client')
const control = new URL('src/client/Switch.tsx', ui)
const hooks = registerHooks({
  resolve(name, context, next) {
    if (name === '@deepseek-ai/dsh-client-ui-primitives') return { shortCircuit: true, url: control.href }
    if (name === 'react' && context.parentURL?.endsWith('/pet-settings.mjs')) {
      return next(name, { ...context, parentURL: control.href })
    }
    if (context.parentURL === control.href && name.endsWith('.css')) {
      return { shortCircuit: true, url: 'data:text/javascript,export default {switch:"switch",thumb:"thumb"}' }
    }
    return next(name, context)
  },
  load(url, context, next) {
    if (url !== control.href) return next(url, context)
    const { outputText } = ts.transpileModule(readFileSync(control, 'utf8'), {
      fileName: 'Switch.tsx', compilerOptions: { module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX },
    })
    return { shortCircuit: true, format: 'module', source: outputText }
  },
})
const { PetSettings, petCopy } = await import('../src/pet-settings.mjs').finally(() => hooks.deregister())

test('settings offers a switch before setup, locks during activation and keeps errors beside the retry', async t => {
  const { window } = new JSDOM('<main></main>')
  const { document } = window
  const globals = { window, document, IS_REACT_ACT_ENVIRONMENT: true }
  const previous = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]))
  Object.assign(globalThis, globals)
  const root = createRoot(document.querySelector('main'))
  t.after(async () => {
    await act(async () => root.unmount())
    window.close()
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete globalThis[key]
    }
  })
  const calls = [], request = Promise.withResolvers()
  const apply = (...args) => {
    calls.push(args)
    if (calls.length === 1) return request.promise
  }
  const render = (pet, lang = 'zh') => act(async () => {
    root.render(createElement(PetSettings, { pet, t: key => petCopy[lang][key], apply }))
  })
  await render({ installed: false, enabled: false })
  const toggle = document.querySelector('[role=switch]')
  assert.equal(toggle.getAttribute('aria-label'), '桌面宠物')
  assert.equal(toggle.getAttribute('aria-checked'), 'false')
  assert.equal(document.querySelectorAll('button').length, 1)
  assert.doesNotMatch(document.body.textContent, /导入|下载|ZIP/)
  await act(async () => toggle.click())
  assert.equal(toggle.disabled, true)
  await act(async () => { toggle.click(); request.reject(new Error('private path')) })
  assert.deepEqual(calls, [['enabled', true]])
  assert.equal(toggle.disabled, false)
  await render({ enabled: false, warning: '内置桌宠资源缺失' })
  assert.equal(document.querySelector('[role=alert]').textContent, '内置桌宠资源缺失')
  assert.doesNotMatch(document.body.textContent, /导入|private/)
  await act(async () => toggle.click())
  assert.deepEqual(calls[1], ['enabled', true])
  await render({ installed: false, enabled: true }, 'en')
  assert.equal(toggle.getAttribute('aria-checked'), 'true')
  assert.equal(document.querySelector('[role=alert]'), null)
  assert.match(document.body.textContent, /Locate/)
  assert.doesNotMatch(document.body.textContent, /Import|Download/)
  await act(async () => document.querySelector('button:not([role=switch])').click())
  assert.deepEqual(calls.at(-1), ['recall', undefined])
  await render({ enabled: true, mode: 'composer' }, 'en')
  assert.doesNotMatch(document.body.textContent, /Locate/)
  await act(async () => toggle.click())
  assert.deepEqual(calls.at(-1), ['enabled', false])
})
