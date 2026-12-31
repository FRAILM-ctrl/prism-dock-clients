import { siteOrigin } from './prism-site.mjs'

const paths = new Map([['/images', '/site/image'], ['/videos', '/site/video'], ['/canvas', '/site/library'], ['/wallet', '/wallet']])

export async function openBrowserEntry(input, deps) {
  const path = paths.get(input.path)
  if (!path) throw new Error('页面不在允许列表中')
  if (input.assetId !== undefined) throw new Error('请在站点选择参考图')
  deps.assertCurrent()
  await deps.openExternal(siteOrigin(deps.origin) + path)
}
