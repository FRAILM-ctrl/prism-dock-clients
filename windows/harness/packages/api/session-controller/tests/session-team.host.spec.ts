/** Offline Host integration. No native dialog, provider requests or child launches. */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { ModelSelection } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import * as JsonlSessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import SubagentService from '@deepseek-ai/dsh-subagent'
import * as SubagentFork from '@deepseek-ai/dsh-subagent-fork-in-process'
import * as ToolSubagent from '@deepseek-ai/dsh-tool-subagent'
import { expect, it, onTestFinished, vi } from 'vitest'
import { MockAdapter, textResponse } from '../../../core/agent-loop/tests/mock-adapter.ts'
import { mountWorkingDirectoryFixture } from '../../../subagent/subagent/tests/working-directory-fixture.ts'
import TeamService from '../../../team/agent-team/src/index.ts'
import { TestSessionQuery } from '../../../team/agent-team/tests/test-session-query.ts'
import * as teamTools from '../../../team/tool-agent-team/src/index.ts'
import { createSessionTestController, createSessionTestRemote } from './test-remote.ts'
import type { SessionRequestId } from '../src/types.ts'

const product = '../../../../apps/myarthub-desktop/src/ultra-guard.mjs'
const provider = 'myarthub-responses'
const model = 'gpt-6.3-astra@sale'
const max = { provider, model, reasoningEffort: brandString<ReasoningEffortId>('max') }
const ultra = { ...max, reasoningEffort: brandString<ReasoningEffortId>('ultra') }
const offFailure = {
  ok: false, error: { code: 'session/model-unavailable', message: expect.stringContaining('团队已关闭') },
}

async function setup({ full = false, defaultEnabled = false, ptc = false } = {}) {
  const ctx = new Context()
  const cwd = await mkdtemp(join(tmpdir(), 'session-team-'))
  onTestFinished(async () => {
    vi.restoreAllMocks()
    await ctx.fiber.dispose()
    await rm(cwd, { recursive: true, force: true })
  })
  await mountAgentLoopTestDependencies(ctx, ptc ? { tools: { mode: 'ptc' } } : {})
  await mountWorkingDirectoryFixture(ctx)
  await ctx.use(JsonlSessionPersistence, { root: cwd })
  await ctx.use(TestSessionQuery)
  await ctx.use(AgentLoop, {})
  await ctx.use(SubagentService)
  await ctx.use(SubagentFork, { providerName: 'fork' })
  const delegation = await ctx.use(ToolSubagent, { provider: 'fork', toolName: 'subagent_fork' })
  await ctx.use(TeamService, { defaultEnabled })
  const tools = await ctx.use(teamTools)
  const adapter = new MockAdapter([textResponse('offline')], {
    efforts: [max, ultra].map(({ reasoningEffort: id }) => ({ id, name: id })),
    defaultEffort: max.reasoningEffort,
  })
  ctx.llm.registerAdapter([provider], adapter)
  vi.spyOn(ctx.llm, 'isModelInCatalog').mockResolvedValue(true)
  const policy = { defaultMode: full ? 'danger-full-access' : 'workspace-write', overrideOf: () => undefined }
  ctx.provide('sandboxPolicy', policy as never)
  ctx.provide('workspaceRegistry', { archivedSessionIds: [] } as never)
  const confirm = vi.fn(async () => ({ confirmed: true }))
  const { installUltraGuard } = await import(product)
  installUltraGuard(ctx, confirm)
  let stored: ModelSelection = max
  const save = vi.fn((selection: ModelSelection) => { stored = selection })
  const defaults = { cwd, defaultModelSelection: () => stored, saveDefaultModelSelection: save }
  const controller = await createSessionTestController(ctx, defaults)
  const remote = await createSessionTestRemote(ctx, defaults)
  const handle = await ctx.agents.create({
    sessionId: brandString<SessionId>('selection-root'), agentOptions: max,
  })
  const { agent } = handle
  const select = (selection = ultra) => remote.selectModel({ sessionId: agent.id, ...selection })
  return { ctx, agent, teams: ctx.agentTeams, select, tools, delegation, policy, save, confirm, remote, controller, handle, adapter }
}

it('reviews before enabling the real board, leaves permissions unchanged and releases only its own mode', async () => {
  const { ctx, agent, teams, select, policy, save, confirm } = await setup({ full: true })
  confirm.mockResolvedValueOnce({ confirmed: false })
  expect(await select()).toMatchObject({ ok: false, error: { message: expect.stringContaining('cancelled') } })
  expect(teams.isEnabled(agent)).toBe(false)
  expect(agent.model.current()).toEqual(max)
  expect(save).not.toHaveBeenCalled()
  expect(await select()).toMatchObject({ ok: true, value: { selected: ultra } })
  expect(policy.defaultMode).toBe('danger-full-access')
  expect(ctx.sessionProjections.getProjections(agent.session, ['agentTeam']).values.agentTeam?.enabled).toBe(true)
  expect(ctx.tools.getRegistration('team_task_create', agent)).toBeDefined()
  const task = await teams.createTask(agent, { subject: 'offline', description: 'retained' })
  expect(await select(max)).toMatchObject({ ok: true })
  expect(teams.isEnabled(agent)).toBe(false)
  expect(ctx.tools.getRegistration('team_task_create', agent)).toBeUndefined()
  await teams.setEnabled(agent, true)
  expect(teams.listTasks(agent)[0]?.id).toBe(task.id)
  expect(await select()).toMatchObject({ ok: true })
  expect(await select(max)).toMatchObject({ ok: true })
  expect(teams.isEnabled(agent)).toBe(true)
})

it.each([false, true])('initializes the inherited effort without claiming a configured board (%s)', async defaultEnabled => {
  const { ctx, teams, confirm, remote } = await setup({ defaultEnabled, ptc: true })
  const { agent } = await ctx.agents.create({
    sessionId: brandString<SessionId>('inherited-root'), agentOptions: ultra,
  })
  expect(confirm).not.toHaveBeenCalled()
  expect(teams.isEnabled(agent)).toBe(true)
  expect(teams.modeOf(agent).managedBy).toBe(defaultEnabled ? undefined : 'myarthub/ultra')
  expect(ctx.tools.getRegistration('team_task_list', agent)).toBeDefined()
  expect(await remote.selectModel({ sessionId: agent.id, ...max })).toMatchObject({ ok: true })
  expect(teams.isEnabled(agent)).toBe(defaultEnabled)
})

it.each([false, true])('never infers ownership on reopen from an enabled legacy log and Ultra (manual=%s)', async manual => {
  const { ctx, agent, select, teams, handle } = await setup()
  if (manual) await teams.setEnabled(agent, true)
  expect(await select()).toMatchObject({ ok: true })
  await handle.dispose()
  const { agent: resumed } = await ctx.agents.resume({ resumeSessionId: agent.id, agentOptions: max })
  expect(resumed.model.current()).toEqual(ultra)
  expect(teams.modeOf(resumed)).toMatchObject({ enabled: true, managedBy: undefined })
  expect(await select(max)).toMatchObject({ ok: true })
  expect(teams.isEnabled(resumed)).toBe(true)
  const modes = (await resumed.session.readEvents()).filter(e => e.type === 'team/mode')
  expect(modes.map(e => e.data)).toStrictEqual([{ enabled: true }])
})

it('honors manual off after resume, but a later fresh Ultra entry can enable the board again', async () => {
  const { ctx, agent, select, teams, handle, remote, adapter } = await setup()
  expect(await select()).toMatchObject({ ok: true })
  await handle.dispose()
  const resumed = await ctx.agents.resume({ resumeSessionId: agent.id, agentOptions: max })
  expect(teams.modeOf(resumed.agent).managedBy).toBeUndefined()
  await teams.setEnabled(resumed.agent, false)
  await resumed.dispose()
  const reopened = await ctx.agents.resume({ resumeSessionId: agent.id, agentOptions: max })
  expect(await select()).toMatchObject(offFailure)
  expect(await remote.prompt({
    sessionId: agent.id, mode: 'queue', requestId: brandString<SessionRequestId>('solo'),
    content: [{ type: 'text', text: 'offline fixture' }],
  })).toMatchObject({ ok: true })
  await reopened.agent.whenIdle()
  expect(adapter.requests[0]?.tools?.some(tool => tool.name === 'team_task_list')).toBe(false)
  expect(teams.isEnabled(reopened.agent)).toBe(false)
  expect(await select(max)).toMatchObject({ ok: true })
  expect(await select()).toMatchObject({ ok: true })
  expect(teams.isEnabled(reopened.agent)).toBe(true)
})

it('reports manual off while the confirmation dialog is open instead of claiming success', async () => {
  const { agent, teams, select, confirm, save } = await setup({ full: true })
  const entered = Promise.withResolvers<void>()
  const answer = Promise.withResolvers<{ confirmed: boolean }>()
  confirm.mockImplementationOnce(() => { entered.resolve(); return answer.promise })
  const entering = select()
  await entered.promise
  expect(teams.isEnabled(agent)).toBe(false)
  await teams.setEnabled(agent, true)
  await teams.setEnabled(agent, false)
  answer.resolve({ confirmed: true })
  expect(await entering).toMatchObject(offFailure)
  expect(agent.model.current()).toEqual(max)
  expect(save).not.toHaveBeenCalled()
  expect(teams.isEnabled(agent)).toBe(false)
  expect(await select()).toMatchObject({ ok: true })
  expect(confirm).toHaveBeenCalledTimes(2)
  expect(teams.isEnabled(agent)).toBe(true)
})

it('reports a manual off during activation flush without overwriting it or committing Ultra', async () => {
  const { ctx, agent, teams, select, save } = await setup()
  vi.spyOn(ctx.sessions, 'flush').mockImplementationOnce(async () => {
    await teams.setEnabled(agent, false)
    return true
  })
  expect(await select()).toMatchObject(offFailure)
  expect(agent.model.current()).toEqual(max)
  expect(save).not.toHaveBeenCalled()
  expect(teams.isEnabled(agent)).toBe(false)
})

it('serializes entry and exit with the flush, preserving a manual takeover during the wait', async () => {
  const { ctx, agent, teams, select, save } = await setup()
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const flush = ctx.sessions.flush.bind(ctx.sessions)
  vi.spyOn(ctx.sessions, 'flush').mockImplementationOnce(async session => {
    entered.resolve()
    await release.promise
    return flush(session)
  })
  const entering = select()
  await entered.promise
  const leaving = select(max)
  expect(teams.isEnabled(agent)).toBe(true)
  expect(agent.model.current()).toEqual(max)
  await teams.setEnabled(agent, true)
  release.resolve()
  expect(await entering).toMatchObject({ ok: true })
  expect(await leaving).toMatchObject({ ok: true })
  expect(save.mock.calls).toEqual([[ultra], [max]])
  expect(teams.modeOf(agent)).toMatchObject({ enabled: true, managedBy: undefined })
})

it('revokes a stale review and compensates the staged board if access changes during persistence', async () => {
  const { ctx, agent, teams, select, policy, save } = await setup({ full: true })
  const flush = ctx.sessions.flush.bind(ctx.sessions)
  vi.spyOn(ctx.sessions, 'flush').mockImplementationOnce(async session => {
    policy.defaultMode = 'workspace-write'
    return flush(session)
  })
  expect(await select()).toMatchObject({ ok: false })
  expect(agent.model.current()).toEqual(max)
  expect(teams.isEnabled(agent)).toBe(false)
  expect(save).not.toHaveBeenCalled()
  expect(policy.defaultMode).toBe('workspace-write')
})

it('compensates a failed flush in either direction before releasing the selection lock', async () => {
  const { ctx, agent, teams, select, save } = await setup()
  const flush = vi.spyOn(ctx.sessions, 'flush')
  flush.mockRejectedValueOnce(new Error('not persisted'))
  expect(await select()).toMatchObject({ ok: false, error: { message: expect.stringContaining('Team change failed') } })
  expect(agent.model.current()).toEqual(max)
  expect(teams.isEnabled(agent)).toBe(false)
  expect(save).not.toHaveBeenCalled()
  expect(await select()).toMatchObject({ ok: true })
  flush.mockRejectedValueOnce(new Error('not persisted'))
  expect(await select(max)).toMatchObject({ ok: false })
  expect(agent.model.current()).toEqual(ultra)
  expect(teams.modeOf(agent)).toMatchObject({ enabled: true, managedBy: 'myarthub/ultra' })
  expect(save.mock.calls).toEqual([[ultra]])
  expect(await select(max)).toMatchObject({ ok: true })
  expect(teams.isEnabled(agent)).toBe(false)
  const modes = (await agent.session.readEvents()).filter(e => e.type === 'team/mode')
  expect(modes.map(e => e.data)).toStrictEqual([true, false, true, false, true, false].map(enabled => ({ enabled })))
})

it('cancels a reviewed selection during flush without granting a later retry', async () => {
  const { ctx, agent, teams, controller, confirm, select, save } = await setup({ full: true })
  const cancel = new AbortController()
  const flush = ctx.sessions.flush.bind(ctx.sessions)
  vi.spyOn(ctx.sessions, 'flush').mockImplementationOnce(async session => {
    cancel.abort()
    return flush(session)
  })
  await expect(controller.selectModel({ sessionId: agent.id, ...ultra }, cancel.signal)).rejects.toThrow()
  expect(agent.model.current()).toEqual(max)
  expect(teams.isEnabled(agent)).toBe(false)
  expect(save).not.toHaveBeenCalled()
  expect(await select()).toMatchObject({ ok: true })
  expect(confirm).toHaveBeenCalledTimes(2)
})

it('finishes a rapid enter and exit with no managed board or unrelated default changes', async () => {
  const { ctx, teams, select, agent, remote } = await setup()
  const results = await Promise.all([select(), select(max)])
  expect(results.map(result => result.ok)).toEqual([true, true])
  expect(teams.isEnabled(agent)).toBe(false)
  expect(agent.model.current()).toEqual(max)
  const next = await remote.create({})
  if (!next.ok) throw new Error(next.error.message)
  expect(teams.modeOf(ctx.agents.get(next.value.sessionId)!).enabled).toBeUndefined()
})

it.each(['tools', 'delegation'] as const)('reports unavailable %s without publishing or saving Ultra', async missing => {
  const fixture = await setup()
  const { agent, select, save, teams } = fixture
  await fixture[missing].dispose()
  expect(await select()).toMatchObject({
    ok: false, error: { code: 'session/model-unavailable', message: expect.stringContaining('Team tools unavailable') },
  })
  expect(agent.model.current()).toEqual(max)
  expect(teams.isEnabled(agent)).toBe(false)
  expect(save).not.toHaveBeenCalled()
})

it.each([false, true])('rejects an enabled board whose tools disappear and preserves manual ownership (%s)', async manual => {
  const { ctx, agent, select, save, teams, tools } = await setup()
  if (manual) {
    await teams.setEnabled(agent, true)
    await tools.dispose()
  } else {
    const flush = ctx.sessions.flush.bind(ctx.sessions)
    vi.spyOn(ctx.sessions, 'flush').mockImplementationOnce(async session => {
      expect(teams.isEnabled(agent)).toBe(true)
      await tools.dispose()
      return flush(session)
    })
  }
  expect(await select()).toMatchObject({
    ok: false, error: { code: 'session/model-unavailable', message: expect.stringContaining('团队工具不可用') },
  })
  expect(agent.model.current()).toEqual(max)
  expect(teams.isEnabled(agent)).toBe(manual)
  expect(save).not.toHaveBeenCalled()
})

it('reports an unconfirmed recovery if neither the change nor the compensation flushes', async () => {
  const { ctx, agent, select, save, teams } = await setup()
  vi.spyOn(ctx.sessions, 'flush').mockResolvedValueOnce(false).mockRejectedValueOnce(new Error('offline'))
  expect(await select()).toMatchObject({ ok: false, error: { message: expect.stringContaining('Team recovery not confirmed') } })
  expect(agent.model.current()).toEqual(max)
  expect(teams.isEnabled(agent)).toBe(false)
  expect(save).not.toHaveBeenCalled()
  expect(await select()).toMatchObject({ ok: true })
})

it('does not compensate over a manual off/on pair even if the original automatic flush fails', async () => {
  const { ctx, agent, teams, select, save } = await setup()
  vi.spyOn(ctx.sessions, 'flush').mockImplementationOnce(async () => {
    await teams.setEnabled(agent, false)
    await teams.setEnabled(agent, true)
    throw new Error('original flush failed')
  })
  expect(await select()).toMatchObject({ ok: false })
  expect(teams.modeOf(agent)).toMatchObject({ enabled: true, managedBy: undefined })
  expect(save).not.toHaveBeenCalled()
})

it('compensates if recording the model fails after Team has flushed', async () => {
  const { agent, teams, select, save } = await setup()
  vi.spyOn(agent.model, 'select').mockImplementationOnce(() => { throw new Error('append failed') })
  expect(await select()).toMatchObject({ ok: false })
  expect(agent.model.current()).toEqual(max)
  expect(teams.isEnabled(agent)).toBe(false)
  expect(save).not.toHaveBeenCalled()
})

it('does not publish an inherited board after Full access refusal and retries with a new review', async () => {
  const { ctx, confirm, teams } = await setup({ full: true })
  confirm.mockResolvedValueOnce({ confirmed: false })
  const id = brandString<SessionId>('denied')
  await expect(ctx.agents.create({ sessionId: id, agentOptions: ultra })).rejects.toThrow('cancelled')
  expect(ctx.agents.get(id)).toBeUndefined()
  const { agent } = await ctx.agents.create({ agentOptions: ultra })
  expect(confirm).toHaveBeenCalledTimes(2)
  expect(teams.isEnabled(agent)).toBe(true)
})

it('reviews inherited Full access once and exposes the real board to the first offline request', async () => {
  const { ctx, select, remote, confirm, teams, adapter } = await setup({ full: true })
  expect(await select()).toMatchObject({ ok: true })
  const created = await remote.create({})
  if (!created.ok) throw new Error(created.error.message)
  const { sessionId } = created.value
  const inherited = ctx.agents.get(sessionId)!
  expect(teams.isEnabled(inherited)).toBe(true)
  expect(await remote.prompt({
    sessionId, mode: 'queue', requestId: brandString<SessionRequestId>('first'),
    content: [{ type: 'text', text: 'offline fixture' }],
  })).toMatchObject({ ok: true })
  await inherited.whenIdle()
  expect(confirm).toHaveBeenCalledTimes(2)
  expect(adapter.requests[0]?.tools?.some(tool => tool.name === 'team_task_list')).toBe(true)
})

it('rechecks a reused blank Session after the default changes', async () => {
  const { ctx, select, remote, teams } = await setup()
  const created = await remote.create({})
  if (!created.ok) throw new Error(created.error.message)
  const { sessionId } = created.value
  const reused = ctx.agents.get(sessionId)!
  expect(teams.isEnabled(reused)).toBe(false)
  expect(await select()).toMatchObject({ ok: true })
  expect(await remote.create({ sessionId })).toMatchObject({ ok: true, value: { sessionId } })
  expect(teams.isEnabled(reused)).toBe(true)
})
