/** Shared task boards owned by subagent tree roots. */

import { Context, Service, type Volatile } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type { ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-session-persistence'
import type {} from '@deepseek-ai/dsh-subagent'
import { TeamError } from './error.ts'
import { TeamJournal } from './journal.ts'
import { teamProjectionDefinition, type TeamProjectionState } from './projection.ts'
import { TeamTaskBoard } from './task-board.ts'
import type { TeamTaskId } from './types.ts'
import type {
  Config,
  CreateTeamTaskRequest,
  TeamTaskView,
  UpdateTeamTaskRequest,
} from './types.ts'

export type * from './types.ts'
export { TeamId, TeamMessageId, TeamTaskId } from './types.ts'
export { TeamError } from './error.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    agentTeams: TeamService
  }
}

/** Plain options for direct construction or live settings supplied by Cordis. */
export type TeamServiceConfig = Config | ReturnType<typeof TeamService.Config>

/** Host-only snapshot. Neither ownership nor the revision belongs in the Session log. */
interface TeamModeSnapshot {
  readonly enabled: boolean | undefined
  readonly failure: string | undefined
  readonly managedBy: string | undefined
  readonly revision: number
}

/** Controls for the exact policy write, not a persistent or remote handle. */
interface StagedTeamMode {
  flush(): Promise<void>
  rollback(): Promise<void>
}

const DEFAULT_MAX_TASKS = 256

/** Configuration keys removed when Team reused subagent creation and messaging. */
const REMOVED_CONFIG_KEYS = ['maxMembers', 'maxMessageBytes', 'disposalTimeoutMs'] as const

/** Validate one positive safe-integer deployment limit. */
function positiveLimit(name: string, value: number): number {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new TeamError(`${name} must be a positive safe integer`, 'TEAM_INVALID_CONFIG')
  }
  return value
}

/** Agent Teams service backed by the exact live Lead Session log. */
export class TeamService extends TypertRemoteService {
  static inject = ['agents', 'sessions', 'sessionPersistence', 'sessionProjections', 'subagents']

  static Config = z.object({
    maxTasks: z.number().step(1).min(1).default(DEFAULT_MAX_TASKS),
    defaultEnabled: z.boolean().default(false).volatile(),
  })

  private projection!: ProjectionHandle<TeamProjectionState>
  private readonly maxTasks: number
  private readonly defaultEnabled: Volatile<boolean>
  // A restored selection may be manual. Never reconstruct ownership from a
  // Session id, model choice, log or checkpoint, even when the mode is on.
  private readonly modes = new WeakMap<Agent, { revision: number; managedBy?: string }>()
  private journal!: TeamJournal
  private tasks!: TeamTaskBoard

  constructor(ctx: Context, config: TeamServiceConfig = {}) {
    super(ctx, 'agentTeams')
    for (const key of REMOVED_CONFIG_KEYS) {
      if (Object.hasOwn(config, key)) {
        throw new TeamError(
          `agent-team: ${key} is no longer supported; teammates are subagents, so subagent limits and inbox delivery apply`,
          'TEAM_INVALID_CONFIG',
        )
      }
    }
    this.maxTasks = positiveLimit('maxTasks', config.maxTasks ?? DEFAULT_MAX_TASKS)
    const { defaultEnabled = false } = config
    this.defaultEnabled = typeof defaultEnabled === 'boolean' ? TeamService.Config({ defaultEnabled }).defaultEnabled : defaultEnabled
  }

  protected async [Service.init](): Promise<void> {
    const ctx = this.ctx
    this.projection = await ctx.sessionProjections.register(teamProjectionDefinition)
    this.journal = new TeamJournal(ctx, this.projection)
    this.tasks = new TeamTaskBoard(ctx, this.journal, this.maxTasks)
    // Every mode write invalidates the last policy, including direct Host writes.
    ctx.on('session/event', (session, event) => {
      if (event.type !== 'team/mode') return
      const agent = ctx.agents.get(session.id)
      if (agent?.session !== session) return
      this.modes.set(agent, { revision: (this.modes.get(agent)?.revision ?? 0) + 1 })
    }, { global: true })
    // Establish user defaults before Host policies inspect an unselected board.
    ctx.on('agent/created', async ({ agent, source, signal }) => {
      // Child activation ownership is registered after agent/created settles.
      if (source !== 'startup' || agent.session.header.origin === 'subagent') return
      if (!this.defaultEnabled.get() || this.projection.stateOf(agent.session).enabled !== undefined) return
      await this.setEnabled(agent, true, signal)
    }, { prepend: true })
  }

  /**
   * Read the Team selection shared by the caller's subagent tree.
   * @param caller - exact live root or descendant.
   * @returns whether Team tools and guidance are enabled.
   */
  isEnabled(caller: Agent): boolean {
    const root = this.ctx.subagents.rootOf(caller)
    return this.projection.stateOf(root.session).enabled === true
  }

  /**
   * Read a Host-only mode snapshot. An unset mode is distinct from a manual off.
   * @param agent - exact live root.
   * @returns selection, projection health and a process-local write revision.
   */
  modeOf(agent: Agent): TeamModeSnapshot {
    if (this.ctx.subagents.rootOf(agent) !== agent) {
      throw new TeamError('change Team mode from the root Session', 'TEAM_LEAD_REQUIRED')
    }
    const { enabled, failure } = this.projection.stateOf(agent.session)
    const mode = this.modes.get(agent)
    return { enabled, failure, managedBy: mode?.managedBy, revision: mode?.revision ?? 0 }
  }

  /** Keep the strict legacy payload. Claim only our own synchronous publication. */
  private appendMode(agent: Agent, revision: number, enabled: boolean, managedBy: string | undefined): void {
    agent.session.append('team/mode', { enabled })
    const written = this.modes.get(agent)
    if (written?.revision === revision + 1 && managedBy !== undefined) written.managedBy = managedBy
  }

  /**
   * Apply a Host policy only while its observed selection is current. An enabled
   * board may only be released by its owner. A manual selection always takes over.
   * @param agent - exact live root.
   * @param revision - revision read before preparing the change.
   * @param owner - stable Host policy id.
   * @param enabled - desired mode.
   * @returns a flush and conditional compensation, or undefined if superseded.
   */
  stageMode(agent: Agent, revision: number, owner: string, enabled: boolean): StagedTeamMode | undefined {
    const before = this.modeOf(agent)
    if (!owner || revision !== before.revision || (before.enabled === true) === enabled
      || (!enabled && before.managedBy !== owner)) return
    this.appendMode(agent, revision, enabled, owner)
    const flush = async () => {
      if (!await this.ctx.sessions.flush(agent.session)) {
        throw new TeamError('Team mode persistence was not confirmed', 'TEAM_MODE_PERSISTENCE_UNCONFIRMED')
      }
    }
    return {
      flush,
      rollback: async () => {
        if (this.modes.get(agent)?.revision !== revision + 1) return
        if (this.ctx.agents.get(agent.id) !== agent) {
          throw new TeamError('Team root closed before recovery', 'TEAM_MODE_PERSISTENCE_UNCONFIRMED')
        }
        const current = this.modeOf(agent)
        if (current.enabled !== enabled || current.managedBy !== owner) return
        // A compensated first activation is retryable, not a manual off.
        this.appendMode(agent, current.revision, before.enabled === true, before.enabled === undefined ? owner : before.managedBy)
        await flush()
      },
    }
  }

  /**
   * Save a root Session's Team selection without stopping children or deleting tasks.
   * The selection takes effect before awaiting persistence. The Team tool provider updates the
   * tree's tools from the logged selection; prompt providers read the selection when evaluated. Task mutations
   * check the current mode when their queued operation starts; admitted operations finish.
   * @param agent - exact live root whose tree receives the selection.
   * @param enabled - selected Team mode.
   * @param signal - cancellation checked before changing the selection.
   * @returns fulfillment after the selection flushes.
   * @throws when called by a descendant or persistence fails. An appended selection remains active;
   * retrying the same selection flushes without a duplicate event.
   */
  @Remote
  async setEnabled(agent: Agent, enabled: boolean, signal?: AbortSignal): Promise<void> {
    const before = this.modeOf(agent)
    signal?.throwIfAborted()
    if (before.enabled !== enabled) agent.session.append('team/mode', { enabled })
    // A repeated manual choice also takes over, without a duplicate event.
    else this.modes.set(agent, { revision: before.revision + 1 })
    await this.ctx.sessions.flush(agent.session)
  }

  /**
   * Create one unowned pending task in the Team Lead log.
   * @param caller - exact live Team member creating the task.
   * @param request - task text, blockers, and advisory write scopes.
   * @param signal - cancellation before the task event is appended; omitted means no cancellation.
   * @returns the revision-one task view.
   * @throws TEAM_TASK_PERSISTENCE_UNCONFIRMED when the task is visible but durability is unknown; read it before retrying.
   */
  async createTask(caller: Agent, request: CreateTeamTaskRequest, signal?: AbortSignal): Promise<TeamTaskView> {
    return await this.tasks.create(caller, this.ctx.subagents.rootOf(caller), request, signal)
  }

  /**
   * Return one task, including a deleted tombstone.
   * @param caller - exact live Team member reading the task.
   * @param id - Team-local task identity.
   * @returns the latest task value and derived readiness diagnostics.
   */
  getTask(caller: Agent, id: TeamTaskId): TeamTaskView {
    return this.tasks.get(this.ctx.subagents.rootOf(caller), id)
  }

  /**
   * List current non-deleted tasks in numeric creation order.
   * @param caller - exact live Team member reading the board.
   * @returns detached current task views.
   */
  listTasks(caller: Agent): TeamTaskView[] {
    return this.tasks.list(this.ctx.subagents.rootOf(caller))
  }

  /**
   * Compare-and-set one authorized task transition.
   * @param caller - exact live Team member authorizing the mutation.
   * @param request - task identity, expected revision, action, and action fields.
   * @param signal - cancellation before the task event is appended; omitted means no cancellation.
   * @returns the committed next task revision.
   * @throws TEAM_TASK_PERSISTENCE_UNCONFIRMED when the task is visible but durability is unknown; read it before retrying.
   */
  async updateTask(caller: Agent, request: UpdateTeamTaskRequest, signal?: AbortSignal): Promise<TeamTaskView> {
    return await this.tasks.update(caller, this.ctx.subagents.rootOf(caller), request, signal)
  }

}

export default TeamService
