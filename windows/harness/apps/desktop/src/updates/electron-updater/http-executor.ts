/** Electron-native inactivity deadlines for updater checks, full downloads, and blockmap requests. */
import { isIPv6 } from 'node:net'
import { ElectronHttpExecutor } from 'electron-updater/out/electronHttpExecutor.js'
import { net, type ClientRequest, type ClientRequestConstructorOptions, type IncomingMessage } from 'electron'
import type { DesktopUpdateTransport } from '../../distribution.ts'

/** Resolve the same destination for the Chromium session and the proxy prompt. */
function transportUrl(options: ClientRequestConstructorOptions): string {
  if (options.url !== undefined) return new URL(options.url).href
  const host = options.hostname ?? options.host ?? ''
  const authority = isIPv6(host) ? `[${host}]` : host
  const origin = new URL(`${options.protocol ?? 'https:'}//${authority}`)
  if (options.port !== undefined) origin.port = String(options.port)
  // A leading double slash is still the request path, not a second authority.
  const path = options.path ?? '/'
  return new URL(origin.origin + (path.startsWith('/') ? path : '/' + path)).href
}

/** Retains electron-updater transport and proxy handling while bounding silent connections. */
export class DesktopUpdateHttpExecutor extends ElectronHttpExecutor {
  /**
   * @param idleTimeoutMs - Maximum silence before headers or between response chunks, not a total download deadline.
   * @param proxyLogin - Existing updater login event forwarding.
   * @param transport - Optional distribution-owned Chromium session and proxy credentials.
   */
  constructor(
    private readonly idleTimeoutMs: number,
    proxyLogin?: ConstructorParameters<typeof ElectronHttpExecutor>[0],
    private readonly transport?: DesktopUpdateTransport,
  ) {
    super(proxyLogin)
    if (!Number.isSafeInteger(idleTimeoutMs) || idleTimeoutMs < 1000 || idleTimeoutMs > 2_147_483_647) {
      throw new Error('desktop update: HTTP idle timeout must be an integer from 1000 through 2147483647')
    }
  }

  override createRequest(options: ClientRequestConstructorOptions, callback: (response: IncomingMessage) => void): ClientRequest {
    if (this.transport === undefined) return super.createRequest(options, callback)
    const url = transportUrl(options)
    const request = net.request({ ...options, session: this.transport.sessionForURL(url), useSessionCookies: false })
    request.on('response', callback)
    let attempted = false
    request.on('login', (auth, reply) => {
      const credentials = this.transport?.proxyCredentials(url, auth)
      if (attempted || credentials === undefined) { reply(); return }
      attempted = true
      reply(credentials.username, credentials.password)
    })
    return request
  }

  override addErrorAndTimeoutHandlers(request: ClientRequest, reject: (error: Error) => void): void {
    // The upstream socket timer is for Node HTTP; Electron ClientRequest has response/close events instead.
    super.addErrorAndTimeoutHandlers(request, reject, this.idleTimeoutMs)
    let response: IncomingMessage | undefined
    let timer: ReturnType<typeof setTimeout>
    const stop = (): void => {
      clearTimeout(timer)
      request.off('response', onResponse)
      request.off('abort', stop)
      request.off('error', stop)
      response?.off('data', refresh)
      response?.off('end', stop)
      response?.off('error', stop)
    }
    const refresh = (): void => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        stop()
        reject(Object.assign(new Error('Desktop update connection timed out'), { code: 'ETIMEDOUT' }))
        request.abort()
      }, this.idleTimeoutMs)
    }
    const onResponse = (incoming: IncomingMessage): void => {
      response = incoming
      response.on('data', refresh)
      response.once('end', stop)
      response.once('error', stop)
      refresh()
    }
    request.once('response', onResponse)
    // Electron 44 can emit writable close after finish, before response headers arrive.
    request.once('abort', stop)
    request.once('error', stop)
    refresh()
  }
}
