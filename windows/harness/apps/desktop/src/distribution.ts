/** Narrow product hooks around the shared Desktop lifecycle and update engine. */
import type { BrowserWindow, Session, AuthInfo } from 'electron'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { DesktopPaths } from './paths.ts'
import type { DesktopLocale } from './locale.ts'

/** Host, restart and update failures specific to the desktop distribution contract. */
type DistributionFailure = 'DESKTOP_HOST_AUTH_FAILED' | 'DESKTOP_HOST_STOP_FAILED'
  | 'DESKTOP_FIXED_CHANNEL' | 'DESKTOP_INVALID_UPDATE_INTENT' | 'DESKTOP_HOST_UNAVAILABLE'

/** Keep machine-readable causes in the main process, without passing thrown values to the renderer. */
export class DesktopDistributionError extends HarnessError {
  /**
   * @param code - failure class for diagnostics and recovery.
   * @param message - technical description of the failed operation.
   * @param options - original rejection if the caller supplied a non-Error value.
   */
  constructor(code: DistributionFailure, message: string, options?: ErrorOptions) {
    super(message, code, options)
  }
}

/** Bundled runtime locations supplied to distribution profile preparation. */
export interface DesktopDistributionResources {
  readonly nodeBin: string
  readonly node: string
  readonly pnpm: string
  readonly dsh: string
}

/** A distribution may own identity and presentation while retaining Desktop shutdown rules. */
export interface DesktopDistribution {
  /** Optional native branding shared by the tray, application menu and dialogs. */
  readonly branding?: {
    readonly iconPath: string
    readonly trayIconPath: string
    readonly localize: (locale: DesktopLocale) => DesktopLocale
  }
  /** Optional product-owned channel and Chromium routing; omission retains official update behavior. */
  readonly updateFeedChannel?: string
  readonly updateTransport?: DesktopUpdateTransport
  readonly beforeStart?: () => void | Promise<void>
  readonly focusStartup?: () => void
  readonly home?: string
  readonly partition?: string
  readonly settingsDirectory?: string
  readonly preload?: string
  readonly externalIdentity?: boolean
  readonly protocol?: { readonly name: string; readonly scheme: string }
  /** Hide the shared component's menu and renderer entry; the packaged updater remains enabled. */
  readonly componentUpdateEntry?: 'hidden'
  /** A product with its own feed does not consume the official mandatory-update service. */
  readonly mandatoryUpdatePolicy?: false
  readonly prepareProfile?: (paths: DesktopPaths, resources: DesktopDistributionResources) => void | Promise<void>
  readonly prepareHost?: () => void | Promise<void>
  readonly onHostMessage?: (message: unknown, send: (message: unknown) => void) => boolean
  /** Synchronously report interruptible Studio work on quit and distribution restart. Omit for Host-only checks. */
  readonly hasActiveStudioTask?: () => boolean
  readonly onHostStopping?: () => void | Promise<void>
  readonly onWindow?: (window: BrowserWindow, controls: { readonly restart: (commit: () => Promise<void>) => Promise<boolean> }) => void
}

/** Private updater requests retain the application's network policy without sharing account cookies. */
export interface DesktopUpdateTransport {
  readonly sessionForURL: (url: string) => Session
  readonly proxyCredentials: (url: string, auth: AuthInfo) => { readonly username: string; readonly password: string } | undefined
}
