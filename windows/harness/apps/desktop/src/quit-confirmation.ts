/** Native confirmation for interruptible Host and distribution work. */

import type { MessageBoxOptions, MessageBoxReturnValue, NativeImage } from 'electron'
import type { DesktopQuitInspection } from './host-process.ts'
import type { DesktopLocale, DesktopMessages } from './locale.ts'

/** Locale key of the explanation shown before quitting, or none when quitting interrupts nothing. */
export type DesktopQuitPrompt = Extract<keyof DesktopMessages, 'quitActiveTasks' | 'quitScheduledTasks' | 'quitActiveAndScheduledTasks'> | undefined

/**
 * Choose the confirmation copy for one inspection result.
 * @param inspection - Host answer, or `unknown` when the inspection failed or missed its deadline.
 * @returns the explanation key; an unknown state warns about running tasks rather than quitting silently.
 */
export function resolveDesktopQuitPrompt(inspection: DesktopQuitInspection | 'unknown'): DesktopQuitPrompt {
  if (inspection === 'unknown') return 'quitActiveTasks'
  if (inspection.activeTasks && inspection.scheduledTasks) return 'quitActiveAndScheduledTasks'
  if (inspection.activeTasks) return 'quitActiveTasks'
  if (inspection.scheduledTasks) return 'quitScheduledTasks'
  return undefined
}

/** Main-process collaborators of the confirmation. */
export interface DesktopQuitConfirmationOptions {
  readonly locale: () => DesktopLocale
  /** Start one Host inspection; undefined while no Host is ready. */
  readonly inspect: () => Promise<DesktopQuitInspection> | undefined
  /** Check independently owned work even without a ready Host. Omission means no additional work. */
  readonly hasAdditionalWork?: () => boolean
  /** Show the native confirmation without revealing a hidden window. */
  readonly show: (options: MessageBoxOptions) => Promise<MessageBoxReturnValue>
  /** Bring the open confirmation to the front when quit is requested again while it is open. */
  readonly focus: () => void
  readonly platform?: NodeJS.Platform
  /** Application icon for Windows and Linux; macOS composes the app icon onto its warning icon itself. */
  readonly icon?: NativeImage
}

interface QuitActivity extends DesktopQuitInspection {
  readonly additionalWork: boolean
}

interface QuitDecision {
  readonly activity: Promise<QuitActivity>
  readonly approved: Promise<boolean>
}

/** One quit decision at a time; repeated quit requests join the open confirmation instead of stacking. */
export class DesktopQuitConfirmation {
  private pending: QuitDecision | undefined
  private disposed = false

  /** @param options - Locale, inspection, and native dialog collaborators. */
  constructor(private readonly options: DesktopQuitConfirmationOptions) {}

  private async inspect(): Promise<QuitActivity> {
    const host = await this.options.inspect()?.catch((error: unknown) => {
      console.warn('desktop quit: task inspection unavailable', error)
      return { activeTasks: true, scheduledTasks: false }
    })
    return {
      activeTasks: host?.activeTasks ?? false,
      scheduledTasks: host?.scheduledTasks ?? false,
      additionalWork: this.hasAdditionalWork(),
    }
  }

  private hasAdditionalWork(): boolean {
    try { return this.options.hasAdditionalWork?.() ?? false }
    catch (error) {
      console.warn('desktop quit: distribution task inspection unavailable', error)
      return true
    }
  }

  private request(locked?: QuitActivity): QuitDecision {
    if (this.pending !== undefined) {
      this.options.focus()
      return this.pending
    }
    const activity = locked === undefined ? this.inspect() : Promise.resolve(locked)
    const approved = this.decide(activity).finally(() => { this.pending = undefined })
    this.pending = { activity, approved }
    return this.pending
  }

  /** @returns true to quit now, false on cancellation or disposal. */
  confirm(): Promise<boolean> {
    return this.disposed ? Promise.resolve(false) : this.request().approved
  }

  /** @returns Activity covered by the initial quit decision, or undefined if the restart must stop. */
  async confirmRestart(): Promise<QuitActivity | undefined> {
    if (this.disposed) return undefined
    const decision = this.request()
    if (!await decision.approved) return undefined
    return decision.activity
  }

  /**
   * @param initial - Activity covered by the approved distribution restart.
   * @param activeTasks - Whether the Host found active work while locking admission.
   * @returns Approval to stop the Host, asking only about newly active sources.
   */
  confirmLockedRestart(initial: QuitActivity, activeTasks: boolean): Promise<boolean> {
    if (this.disposed) return Promise.resolve(false)
    const additionalWork = this.hasAdditionalWork()
    const newHostWork = activeTasks && !initial.activeTasks
    const newDistributionWork = additionalWork && !initial.additionalWork
    if (!newHostWork && !newDistributionWork) return Promise.resolve(true)
    return this.request({ activeTasks, additionalWork, scheduledTasks: false }).approved
  }

  /**
   * The application is quitting through a path that does not ask: a pending decision resolves to
   * false without opening a box, and later requests do the same. An already open native box has no
   * close API and disappears with the process.
   */
  dispose(): void { this.disposed = true }

  private async decide(activity: Promise<QuitActivity>): Promise<boolean> {
    const { activeTasks, scheduledTasks, additionalWork } = await activity
    if (this.disposed) return false
    const prompt = resolveDesktopQuitPrompt({ activeTasks: activeTasks || additionalWork, scheduledTasks })
    if (prompt === undefined) return true
    const { messages } = this.options.locale()
    const platform = this.options.platform ?? process.platform
    const branded = platform === 'win32' || platform === 'linux'
    // Button order follows each platform: macOS lays buttons out right-to-left from index 0, so
    // "Quit" sits right of "Cancel"; the Windows task dialog keeps array order, "Quit" left of "Cancel".
    const result = await this.options.show({
      type: branded ? 'none' : 'warning',
      ...(branded && this.options.icon !== undefined ? { icon: this.options.icon } : {}),
      title: platform === 'linux' ? '' : messages.aboutProduct,
      message: messages.quitTitle,
      detail: messages[prompt],
      buttons: [messages.quit, messages.cancel],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    })
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- A bypassing quit can dispose while the box is open.
    if (this.disposed) return false
    return result.response === 0
  }
}
