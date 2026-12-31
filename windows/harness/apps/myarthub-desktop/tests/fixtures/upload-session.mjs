/** Model Electron's redirect events; the real-Electron test covers its transport behavior. */
export function uploadSession(jar) {
  let beforeRequest, beforeRedirect
  const fetch = jar.fetch.bind(jar)
  jar.webRequest = {
    onBeforeRequest(listener) { beforeRequest = listener },
    onBeforeRedirect(listener) { beforeRedirect = listener },
  }
  jar.fetch = async (url, options = {}) => {
    for (let hops = 0; hops < 10; hops++) {
      let cancelled = false
      beforeRequest?.({ url, method: options.method ?? 'GET' }, result => { cancelled = result.cancel })
      if (cancelled) throw new Error('net::ERR_BLOCKED_BY_CLIENT')
      const response = await fetch(url, options)
      if (options.redirect !== 'follow' || ![301, 302, 303, 307, 308].includes(response.status)) return response
      const redirectURL = new URL(response.headers.get('location'), url).href
      beforeRedirect?.({ url, statusCode: response.status, redirectURL })
      await response.body?.cancel()
      url = redirectURL
    }
    throw new Error('Too many redirects')
  }
  return jar
}
