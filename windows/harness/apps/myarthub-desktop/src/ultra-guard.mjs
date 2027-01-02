import { installUltraTeam } from './ultra-team.mjs'

/** Only an explicit product effort counts. Route suffixes are billing groups. */
const full = 'danger-full-access'
const ultra = choice => choice?.provider?.startsWith('myarthub-') && choice.reasoningEffort === 'ultra'
const route = choice => JSON.stringify([choice?.provider, choice?.model, choice?.reasoningEffort])

function refused() {
  return new Error('Ultra + Full access: confirmation cancelled / 未确认，操作已取消')
}

function unavailable() {
  return new Error('Cannot verify the model and access mode. Reopen the session and try again. / 暂无法核验模型与权限，请重新打开会话后重试。')
}

/** Without an Agent, only the exact live Session's complete projection can establish a recorded choice. */
function recordedChoice(ctx, session) {
  if (ctx.get('sessions')?.get(session.id) !== session) return
  const snapshot = ctx.get('sessionProjections')?.getProjections(session, ['modelSelection'])
  const meta = snapshot?.meta?.modelSelection
  if (meta?.registered !== true || meta.error !== false || 'error' in snapshot
      || meta.seq !== snapshot.asOfSeq || snapshot.asOfSeq !== session.seq - 1) return
  // next includes pending changes. A blank Session follows dynamic defaults only its Agent can resolve.
  return snapshot.values?.modelSelection?.next
}

function knownChoice(choice) {
  const present = value => typeof value === 'string' && value.trim().length > 0
  return present(choice?.provider) && present(choice.model)
    && (choice.reasoningEffort === undefined || present(choice.reasoningEffort))
}

/** The standing sandbox includes delegated and independently modified modes, not one-off tool approvals. */
function mode(ctx, session) {
  const policy = ctx.get('sandboxPolicy')
  const effective = policy && (policy.overrideOf(session) ?? policy.defaultMode)
  if (effective) return effective
  const presets = ctx.get('permissionPresets')
  const name = presets?.current(session)
  if (name && name !== 'custom') {
    const sandbox = presets.resolve(name).sandbox
    if (sandbox) return sandbox
  }
  throw unavailable()
}

/** Install on the Windows Host only. Review never selects a model, changes permissions or writes preferences. */
export function installUltraGuard(ctx, nativeRequest) {
  const lifetime = new AbortController()
  const states = new WeakMap()
  ctx.effect(() => () => lifetime.abort(), 'Prism Dock: Ultra review lifetime')

  // Never reuse an answer after leaving and re-entering a combination, even with identical final values.
  ctx.on('agent/disposed', ({ agent }) => { states.delete(agent.session) })
  ctx.on('session/event', (session, event) => {
    switch (event.type) {
      case 'model/selection':
      case 'permission/preset':
      case 'sandbox/mode':
      case 'approval/policy':
        states.delete(session)
    }
  })

  function review(agent, choice, targetMode, inherit = false) {
    if (!ultra(choice) || targetMode !== full) return
    const { session } = agent
    const key = route(choice)
    const state = states.get(session) ?? {}
    const original = route(agent.model.current())
    const originalMode = mode(ctx, session)
    if (state.granted === key && original === key && originalMode === full) return
    states.set(session, state)
    const current = () => !lifetime.signal.aborted && ctx.get('agents')?.get(agent.id) === agent
      && states.get(session) === state && route(agent.model.current()) === original
      && mode(ctx, session) === originalMode

    // A delegated step can only share its live parent's approval for the exact same route.
    const { origin, parentSession } = session.header
    if (inherit && original === key && origin === 'subagent' && parentSession) {
      const parent = ctx.get('agents')?.get(parentSession)
      if (parent && states.get(parent.session)?.granted === key
          && route(parent.model.current()) === key && mode(ctx, parent.session) === full) {
        state.granted = key
        return
      }
    }

    let approved = false
    return {
      async confirm(signal) {
        const stop = signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal
        // Do not lend a previous operation's answer to a second command or a retry after cancellation.
        if (stop.aborted || state.pending || !current()) throw refused()
        state.pending = true
        const cancelled = Promise.withResolvers()
        const cancel = () => cancelled.resolve(false)
        stop.addEventListener('abort', cancel, { once: true })
        try {
          const reply = await Promise.race([nativeRequest('confirm-ultra', {}), cancelled.promise])
          approved = reply?.confirmed === true && !stop.aborted
        } catch {
          approved = false
        } finally {
          state.pending = false
          stop.removeEventListener('abort', cancel)
        }
        if (!approved) throw refused()
      },
      validate() {
        if (!approved || !current()) throw refused()
      },
      committed() {
        states.set(session, { granted: key })
      },
    }
  }

  installUltraTeam(ctx, { lifetime: lifetime.signal, mode, review, route })
  ctx.on('model-selection/review', (agent, choice) => {
    if (ultra(choice)) return review(agent, choice, mode(ctx, agent.session))
  })
  ctx.on('permission-presets/review', (session, _name, spec) => {
    if (spec.sandbox !== full) return
    const agents = ctx.get('agents')
    if (!agents) throw unavailable()
    const agent = agents.get(session.id)
    if (agent && agent.session !== session) throw unavailable()
    let choice
    try {
      choice = agent ? agent.model.current() : recordedChoice(ctx, session)
    } catch {
      throw unavailable()
    }
    if (!knownChoice(choice)) throw unavailable()
    if (!ultra(choice)) return
    // A projection cannot own or revalidate a native approval.
    if (!agent) throw unavailable()
    return review(agent, choice, spec.sandbox)
  })

  // Defaults, resumed conversations and inherited choices do not necessarily pass a picker.
  ctx.on('agent/pre-step', async ({ agent, modelSelection, signal }, next) => {
    if (ultra(modelSelection)) {
      try {
        const check = review(agent, modelSelection, mode(ctx, agent.session), true)
        if (check) {
          await check.confirm(signal)
          signal.throwIfAborted()
          check.validate()
          check.committed()
        }
      } catch {
        return { kind: 'reject' }
      }
    }
    return next()
  })

  // A prepared step keeps its original selection even if a different model is selected mid-turn.
  ctx.on('agent/request', async ({ agent }, next) => {
    const choice = await next()
    if (ultra(choice) && mode(ctx, agent.session) === full
        && states.get(agent.session)?.granted !== route(choice)) throw refused()
    return choice
  })
}
