/** Register a local media body without changing project or file access. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '../index.ts'
import { MediaBody, mediaTypes } from './MediaBody.tsx'
import { labels } from './locales.ts'

const id = '@deepseek-ai/dsh-client-ui-sidebar-documentpreview/media'
const locale = 'sidebarMediaPreview'
const extensions = Object.keys(mediaTypes)

/** @param ctx - owning document preview plugin. */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(locale, labels))
  const t = ctx.locale.bind(locale)
  ctx.effect(() => ctx.documentPreviews.register({
    id, extensions, binaryExtensions: extensions, priority: 'builtin', title: () => t('title'),
    loading: 'bytes-complete', wrap: false,
  }))
  ctx.effect(() => ctx.slots.inject('sidebar.right.tab.document', () => ctx.slots.register(
    { name: 'sidebar.right.tab.document', key: id, locale }, MediaBody,
  )))
}
