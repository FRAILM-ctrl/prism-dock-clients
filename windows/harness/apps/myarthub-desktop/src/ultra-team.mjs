import { isAstra } from './media-catalog.mjs'

const owner = 'myarthub/ultra'
const teamTools = ['team_task_create', 'team_task_list', 'team_task_get', 'team_task_update']
const applies = choice => choice?.provider === 'myarthub-responses'
  && choice.reasoningEffort === 'ultra' && isAstra(choice.model)

function root(agent) {
  const { origin, delegationDepth } = agent.session.header
  return (origin == null || origin === 'rewind') && (delegationDepth ?? 0) === 0
}

function failure(reason, cause) {
  // The Session Controller reports the message as session/model-unavailable.
  return /* plain-error: Host policy refusal, translated at the Session Remote. */ new Error(reason, { cause })
}

const unavailable = 'Ultra: Team tools unavailable. Check Team mode or select another effort. / 团队工具不可用，请检查团队模式或选择其他档位。'
const switchedOff = 'Ultra: Team is off. Enable Team manually or choose another effort. / 团队已关闭，请手动开启团队或选择其他档位。'
const changed = 'Ultra: Session changed. Please retry. / 会话或权限已变化，请重新选择。'

/** The same scoped delegation providers must be available at selection and dispatch. */
export function* delegationBindings(ctx, agent) {
  const runtime = ctx.get('subagents')
  if (!runtime || runtime.resolveMaxDepth() === 0) return
  for (const [name, provider] of [['subagent', 'spawn'], ['subagent_fork', 'fork']]) {
    if (runtime.getProvider(provider) && ctx.tools.getRegistration(name, agent)?.guidance?.section === 'tool:subagent') yield name
  }
}

/** Only the Prism Host links an effort to the root board. No setting or permission is written. */
export function installUltraTeam(ctx, { lifetime, mode, review, route }) {
  function transition(agent, choice) {
    if (!root(agent)) return
    const enable = applies(choice)
    const teams = ctx.get('agentTeams')
    const before = teams?.modeOf?.(agent)
    if (!enable && !(before?.enabled && before.managedBy === owner)) return
    const original = agent.model.current()
    // A manual off lasts for this Ultra selection, including reloads and retries.
    const manualOff = before?.enabled === false && !before.managedBy && applies(original)
    let staged, sandbox

    function assertCurrent() {
      if (lifetime.aborted || ctx.get('agents')?.get(agent.id) !== agent
          || route(agent.model.current()) !== route(original)
          || (enable && mode(ctx, agent.session) !== sandbox)) throw failure(changed)
    }

    function validate({ allowManualOff = false } = {}) {
      assertCurrent()
      const live = ctx.get('agentTeams')
      const current = live?.modeOf?.(agent)
      if (!current) throw failure(unavailable)
      if (!enable) {
        if (current.enabled && current.managedBy === owner) throw failure(changed)
        return
      }
      if (current.failure) throw failure(unavailable)
      // An existing conversation can continue solo. Never acknowledge a picker
      // request as successful after a manual off, even during review or flush.
      if (!current.enabled && (manualOff || current.revision !== before.revision)) {
        if (allowManualOff) return
        throw failure(switchedOff)
      }
      if (!current.enabled || !live.isEnabled(agent) || delegationBindings(ctx, agent).next().done
          || !teamTools.every(name => ctx.tools.getRegistration(name, agent))) throw failure(unavailable)
    }

    return {
      needsActivation: enable && !manualOff && !before?.enabled,
      async prepare(signal) {
        signal.throwIfAborted()
        if (!before || (enable && before.failure)) throw failure(unavailable)
        if (enable) sandbox = mode(ctx, agent.session)
        if (manualOff || (before.enabled === true) === enable) return
        assertCurrent()
        // Before activation, only the unscoped registry advertises board tools.
        if (enable && (delegationBindings(ctx, agent).next().done
            || !teamTools.every(name => ctx.tools.getRegistration(name)))) throw failure(unavailable)
        try {
          staged = teams.stageMode(agent, before.revision, owner, enable)
          await staged?.flush()
        } catch (cause) {
          throw failure('Ultra: Team change failed. Retry the selection. / 团队模式切换失败，请重试。', cause)
        }
      },
      validate,
      async rollback() {
        try {
          await staged?.rollback()
        } catch (cause) {
          throw failure('Ultra: Team recovery not confirmed. Reopen and check Team mode. / 团队状态恢复未确认，请重新打开会话并核对团队开关。', cause)
        }
      },
    }
  }

  ctx.on('session/model-transition', transition)

  // New and still-blank Sessions can inherit a default without any model/selection event.
  async function inherit(agent, signal = lifetime) {
    const choice = agent.model.current()
    const linked = transition(agent, choice)
    if (!linked) return
    if (linked.needsActivation) {
      await ctx.llm.resolveCallConfig(choice, signal)
      signal.throwIfAborted()
      if (route(agent.model.current()) !== route(choice)) throw failure(changed)
    }
    const check = applies(choice) ? review(agent, choice, mode(ctx, agent.session)) : undefined
    if (check) {
      await check.confirm(signal)
      signal.throwIfAborted()
      check.validate()
    }
    try {
      await linked.prepare(signal)
      signal.throwIfAborted()
      check?.validate()
      linked.validate({ allowManualOff: true })
      check?.committed()
    } catch (error) {
      await linked.rollback()
      throw error
    }
  }

  ctx.on('agent/created', async ({ agent, source, signal }) => {
    // Resumed boards have unknown ownership. Never release them on restore;
    // defer any fresh full-access approval until actual input.
    if (source !== 'startup' || !root(agent)) return
    await inherit(agent, signal)
  })
  ctx.on('session/model-admission', agent => {
    if (root(agent)) return signal => inherit(agent, signal)
  })
}
