import { IconGaugeOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { parseTokenCount } from './token-limits.mjs'

const strings = {
  zh: {
    label: '上下文长度', description: '设置当前和新对话的默认上下文长度',
    hint: '输入长度，如 128k、128000，或输入“最大”',
    invalid: '请输入至少 2 个 Token 的整数，如 128000、128k、1M；输入“最大”恢复模型上限。',
    unavailable: '当前模型线路不可用或已切换，请重新选择上下文长度指令。',
    over: n => '当前线路的上下文上限为 ' + n + ' Token，请调小后重新发送。',
    saved: n => '上下文长度已设为 ' + n + ' Token，新对话默认使用此值。',
    reset: '已恢复最大上下文长度，新对话将跟随各模型上限。',
    failed: '无法保存默认上下文长度，请检查当前线路后重试。',
  },
  en: {
    label: 'Context window', description: 'Set the default context window for this and new chats',
    hint: 'Enter a size such as 128k, 128000, or max',
    invalid: 'Enter at least 2 whole tokens, e.g. 128000, 128k or 1M. Use max to follow the model limit.',
    unavailable: 'The route changed or is unavailable. Select the context command again.',
    over: n => 'This route allows up to ' + n + ' tokens. Enter a smaller window.',
    saved: n => 'Context set to ' + n + ' tokens. New chats will use this default.',
    reset: 'Context reset. New chats will follow each model’s maximum.',
    failed: 'Could not save the default context window. Check the route and try again.',
  },
}

const error = text => ({ kind: 'error', text })

/** Only the local desktop routes have account preferences. */
export function contextRoute(state) {
  const current = state?.current
  if (state?.routable && current?.model && current.provider?.startsWith('myarthub-')) return current
}

/**
 * Register one command chip for both the + launcher and the slash menu.
 * The normal composer owns insertion, Enter, Send, draft recovery and notices.
 * The argument never goes to the model or a remote command handler.
 */
export function installContextCommand(ctx, api) {
  ctx.inject(['commandUi', 'modelDirectories', 'sessions'], scope => {
    const commands = scope.get('commandUi')
    const directories = scope.get('modelDirectories')
    const sessions = scope.get('sessions')
    const language = () => ctx.locale.getSnapshot().active === 'zh' ? 'zh' : 'en'
    const selection = id => {
      if (!sessions.binding(id)) return
      const address = sessions.subagentAddress(id)
      if (address && address.mode !== 'continuable') return
      const state = directories.directoryFor(id).store.getSnapshot()
      if (!state.pending && state.status !== 'selecting') return contextRoute(state)
    }

    function claim({ sessionId }, token) {
      const binding = sessions.binding(sessionId)
      const initial = selection(sessionId)
      return {
        name: 'context', token: token + ' ', hint: strings[language()].hint,
        async submit(args) {
          const locale = language()
          const t = strings[locale]
          const raw = args.trim()
          const contextWindow = /^(?:最大|默认|max|auto)$/i.test(raw) ? null : parseTokenCount(raw)
          if (contextWindow !== null && !(contextWindow >= 2)) return error(t.invalid)
          const current = selection(sessionId)
          if (!current || (initial && (initial.provider !== current.provider || initial.model !== current.model))) {
            return error(t.unavailable)
          }
          const { provider, model } = current
          const format = new Intl.NumberFormat(locale).format
          try {
            const settings = await api.modelConfig('limits-read', { provider, model })
            const latest = selection(sessionId)
            if (sessions.binding(sessionId) !== binding || latest?.model !== model || latest.provider !== provider) {
              return error(t.unavailable)
            }
            if (contextWindow !== null && contextWindow > settings.caps.contextWindow) {
              return error(t.over(format(settings.caps.contextWindow)))
            }
            await api.modelConfig('context-default', { provider, model, contextWindow }, settings.version)
            return { kind: 'success', text: contextWindow === null ? t.reset : t.saved(format(contextWindow)) }
          } catch {
            return error(t.failed)
          }
        },
      }
    }

    scope.effect(() => commands.register({
      name: 'context',
      label: () => strings[language()].label,
      description: () => strings[language()].description,
      icon: IconGaugeOutlineRegular,
      available: session => !!selection(session.sessionId),
      ui: { kind: 'localInput', alias: strings.zh.label, claim },
    }), 'Prism Dock: /context')
  })
}
