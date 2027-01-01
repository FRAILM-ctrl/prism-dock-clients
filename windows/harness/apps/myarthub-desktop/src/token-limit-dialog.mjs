import { createElement as h, useSyncExternalStore } from 'react'
import { IconChevronRightOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { contextRoute, installContextCommand } from './context-command.mjs'
import { effectiveLimits, parseTokenCount } from './token-limits.mjs'
import styles from './token-limit-dialog.css'

const dialogId = 'mah-token-limits'
const fields = ['contextWindow', 'maxInputTokens', 'maxOutputTokens']
const copy = {
  zh: {
    title: '上下文与输出', contextWindow: '上下文长度', maxInputTokens: '最大输入', maxOutputTokens: '最大输出',
    inherited: n => '新对话默认上下文为 ' + n + ' Token，留空时按线路上限取较小值。发送 /context 最大 可取消此默认值。',
    useDefault: '恢复默认', resetDefault: '保存后将清除此线路的自定义值，沿用新对话默认长度。',
    used: n => '本会话上下文估计已用 ' + n + ' Token',
    catalog: '线路声明', profile: '内置参考', fallback: '客户端保护值', context: '按窗口推算',
    cap: '上限', effective: '生效', scope: '设置仅保存在本机，按当前账号和模型线路分别生效。',
    maximum: '最大', custom: '自定义',
    hint: '留空时默认使用当前线路的最大值，随线路更新。输入和输出共用上下文：客户端估算本次输入后，剩余空间可用于思考和回答。1K = 1000 Token。',
    restore: '恢复最大', cancel: '取消', save: '保存', saving: '正在保存…', loading: '正在读取设置…', retry: '重试',
    invalid: '请输入正整数，例如 8000 或 8k，或留空。', over: '不能超过上限',
    budget: '输入和输出之和不能超过上下文长度。', reserve: '请为输入和输出各保留至少 1 个 Token。',
    reset: '保存后将恢复当前线路的最大值。', readError: '无法读取设置', saveError: '保存失败，修改已保留',
  },
  en: {
    title: 'Context and output', contextWindow: 'Context window', maxInputTokens: 'Max input', maxOutputTokens: 'Max output',
    inherited: n => 'New chats default to ' + n + ' tokens, capped by this route. Leave the context field blank to inherit it. Send /context max to clear this default.',
    useDefault: 'Reset to defaults', resetDefault: 'Save to clear this route’s overrides and use the new-chat default.',
    used: n => 'Estimated context used in this session: ' + n + ' tokens',
    catalog: 'Route declaration', profile: 'Built-in reference', fallback: 'Client safeguard', context: 'Based on window',
    cap: 'Limit', effective: 'Effective', scope: 'Saved on this device for the current account and model route.',
    maximum: 'Maximum', custom: 'Custom',
    hint: 'Each field defaults to the route maximum. Leave it blank to follow updates. Input is estimated locally. Output, including reasoning where applicable, must fit the remaining context window. 1K = 1000 tokens.',
    restore: 'Reset to maximum', cancel: 'Cancel', save: 'Save', saving: 'Saving…', loading: 'Loading settings…', retry: 'Retry',
    invalid: 'Enter a positive integer such as 8000 or 8k, or leave blank.', over: 'Cannot exceed',
    budget: 'Input and output together cannot exceed the context window.', reserve: 'Reserve at least one token each for input and output.',
    reset: 'Save to restore the route maximums.', readError: 'Could not load settings', saveError: 'Could not save. Your edits are still here',
  },
}

function element(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

// Use the same local session projection as the composer meter. This is an
// estimate of the history, not a billable count or a limit for the next call.
function usageOf(binding) {
  const pressure = binding?.session?.projections?.faceOf('contextPressure')?.getSnapshot()
  const used = pressure?.projectedTokens ?? pressure?.pressureTokens
  return Number.isSafeInteger(used) && used >= 0 ? used : undefined
}

/** Keep the menu editor separate from the inline /context command. */
export function installTokenMenu(ctx, api, useNative) {
  if (typeof api?.modelConfig !== 'function') return
  const language = ctx.locale
  ctx.effect(() => {
    const sheet = element('style', 'mah-token-styles', styles)
    document.head.append(sheet)
    return () => {
      document.getElementById(dialogId)?.close()
      sheet.remove()
    }
  }, 'Prism Dock: token limit styles')

  installContextCommand(ctx, api)

  function TokenMenu({ sessionId, directory, locked, dismiss, reportFailure }) {
    const state = useSyncExternalStore(fn => directory?.subscribe(fn), () => directory?.getSnapshot())
    const locale = useSyncExternalStore(fn => language.subscribe(fn), () => language.getSnapshot().active)
    const { mediaModels } = useNative()
    const current = contextRoute(state)
    if (!current) return null
    const labels = copy[locale] ?? copy.en
    const route = mediaModels?.find(m => m.id === current.model && m.provider === current.provider)
    const status = route && (route.customLimits ? labels.custom : labels.maximum)
    return h('button', {
      type: 'button', role: 'menuitem', className: 'mah-token-menu', disabled: locked, 'aria-haspopup': 'dialog',
      'aria-description': status,
      onClick: () => {
        const used = usageOf(ctx.get('sessions')?.binding(sessionId))
        dismiss()
        void showTokenLimits(api, current, locale, used).catch(() => reportFailure(labels.readError))
      },
    }, h('span', null, labels.title), h('small', { 'aria-hidden': true }, status),
    h(IconChevronRightOutlineRegular, { size: 12, 'aria-hidden': true }))
  }

  const name = 'conversation.input.model.options'
  ctx.slots.inject(name, () => ctx.slots.register({
    name, id: 'myarthub-token-limits',
    inject: sessionId => ({ sessionId, directory: ctx.get('modelDirectories')?.directoryFor(sessionId)?.store }),
  }, TokenMenu))
}

function makeField(key, labels) {
  const row = element('div', 'mah-limit-row')
  const input = element('input')
  input.name = key
  input.id = dialogId + '-' + key
  input.autocomplete = 'off'
  input.spellcheck = false
  const label = element('label', '', labels[key])
  label.htmlFor = input.id
  const cap = element('small')
  const preview = element('output')
  const error = element('small', 'mah-limit-error')
  error.setAttribute('aria-live', 'polite')
  cap.id = input.id + '-cap'
  preview.id = input.id + '-effective'
  error.id = input.id + '-error'
  input.setAttribute('aria-describedby', [cap.id, preview.id, error.id].join(' '))
  row.append(label, input, cap, preview, error)
  return { row, input, cap, preview, error }
}

/** Resolve on mount, before a slow settings read or any user interaction. */
export async function showTokenLimits(api, { provider, model }, locale = 'zh', used) {
  if (document.getElementById(dialogId)) return
  const labels = copy[locale] ?? copy.en
  const format = new Intl.NumberFormat(locale).format
  const opener = document.activeElement
  const dialog = element('dialog')
  dialog.id = dialogId
  dialog.setAttribute('aria-labelledby', dialogId + '-title')
  if (!document.querySelector('.mah-token-styles')) dialog.append(element('style', '', styles))
  const form = element('form')
  const main = element('div', 'mah-limit-body scrollable')
  const heading = element('h2', '', labels.title)
  heading.id = dialogId + '-title'
  const group = element('fieldset')
  const controls = Object.fromEntries(fields.map(key => [key, makeField(key, labels)]))
  for (const key of fields) group.append(controls[key].row)
  const message = element('p', 'mah-limit-message')
  message.setAttribute('aria-live', 'polite')
  main.append(heading, element('p', 'mah-limit-model', model))
  if (used !== undefined) main.append(element('p', '', labels.used(format(used))))
  const hint = element('p', '', labels.hint)
  main.append(group, hint, element('p', '', labels.scope), message)
  const footer = element('footer')
  const button = action => {
    const node = element('button', '', labels[action])
    node.type = action === 'save' ? 'submit' : 'button'
    node.dataset.do = action
    footer.append(node)
    return node
  }
  const restore = button('restore'), cancel = button('cancel'), save = button('save')
  form.append(main, footer)
  dialog.append(form)
  let config, saving = false

  function validate() {
    const { caps } = config
    const preferred = {}
    const errors = {}
    for (const key of fields) {
      const raw = controls[key].input.value.trim()
      if (!raw) continue
      const value = parseTokenCount(raw)
      if (!Number.isSafeInteger(value) || value < 1) {
        errors[key] = labels.invalid
        continue
      }
      // A route refresh can lower the caps. Preview the same clamped values as
      // the request, but require correction before saving an oversized override.
      preferred[key] = value
      if (value > caps[key]) errors[key] = labels.over + ' ' + format(caps[key])
    }
    const limits = effectiveLimits(caps, preferred)
    const windowSize = limits.contextWindow
    if (windowSize < 2) errors.contextWindow = labels.reserve
    else if (preferred.maxOutputTokens >= windowSize) errors.maxOutputTokens ??= labels.reserve
    else if (preferred.maxInputTokens > windowSize - limits.maxOutputTokens) {
      errors.maxInputTokens ??= labels.budget
    }
    for (const key of fields) {
      const { input, preview, error } = controls[key]
      input.placeholder = String(limits[key])
      preview.textContent = labels.effective + ' ' + format(limits[key])
      error.textContent = errors[key] ?? ''
      error.hidden = !errors[key]
      input.setAttribute('aria-invalid', String(Boolean(errors[key])))
    }
    save.disabled = saving || Object.keys(errors).length > 0
    return save.disabled ? null : preferred
  }

  function notice(text = '', failed = false) {
    message.textContent = text
    message.classList.toggle('mah-limit-error', failed)
  }

  function failure(label, error) {
    const reason = error?.message?.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
    notice([label, reason].filter(Boolean).join(' · '), true)
  }

  async function load() {
    save.disabled = true
    notice(labels.loading)
    try {
      const data = await api.modelConfig('limits-read', { provider, model })
      if (!dialog.open) return
      for (const key of fields) {
        const { cap, input } = controls[key]
        cap.textContent = labels.cap + ' ' + format(data.caps[key]) + ' · ' + labels[data.caps.source[key]]
        input.value = data.preferred?.[key] ?? ''
      }
      config = data
      const defaultWindow = data.caps.defaultContextWindow
      hint.textContent = defaultWindow ? labels.inherited(format(defaultWindow)) : labels.hint
      restore.textContent = defaultWindow ? labels.useDefault : labels.restore
      validate()
      notice()
      group.disabled = restore.disabled = false
      save.textContent = labels.save
      controls.contextWindow.input.focus()
    } catch (error) {
      if (!dialog.open) return
      config = undefined
      failure(labels.readError, error)
      save.textContent = labels.retry
      save.disabled = false
      save.focus()
    }
  }

  form.oninput = () => {
    if (!config || saving) return
    notice()
    validate()
  }
  restore.onclick = () => {
    for (const key of fields) controls[key].input.value = ''
    validate()
    notice(config.caps.defaultContextWindow ? labels.resetDefault : labels.reset)
  }
  form.onsubmit = async event => {
    event.preventDefault()
    if (saving || save.disabled) return
    if (!config) return load()
    const preferred = validate()
    if (!preferred) return
    saving = group.disabled = restore.disabled = cancel.disabled = save.disabled = true
    save.textContent = labels.saving
    notice()
    try {
      await api.modelConfig('limits-save', { provider, model, preferred }, config.version)
      dialog.close()
    } catch (error) {
      saving = group.disabled = restore.disabled = cancel.disabled = save.disabled = false
      save.textContent = labels.save
      failure(labels.saveError, error)
      save.focus()
    }
  }
  cancel.onclick = () => { if (!saving) dialog.close() }
  dialog.oncancel = event => { if (saving) event.preventDefault() }
  dialog.onclose = () => {
    dialog.remove()
    if (opener?.isConnected && document.activeElement === document.body) opener.focus()
  }
  group.disabled = restore.disabled = save.disabled = true
  document.body.append(dialog)
  try { dialog.showModal() } catch (error) {
    dialog.remove()
    throw error
  }
  void load()
}
