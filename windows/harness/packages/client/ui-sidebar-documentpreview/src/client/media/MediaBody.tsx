/** Local audio/video previews use the same permission-checked byte reader as images. */
import { useCallback, useState, type ReactNode } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { pathPartsOf } from '@deepseek-ai/dsh-util-workspace-path'
import type { DocumentPreviewProps } from '../document/contract.ts'
import { hostFileOf } from '../rpc.ts'
import type {} from './locales.ts'
import css from './MediaBody.module.css'

/** Only self-contained formats: playlists and remote media URLs are not accepted. */
export const mediaTypes: Readonly<Record<string, string>> = {
  mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', flac: 'audio/flac',
  ogg: 'audio/ogg', opus: 'audio/ogg', aac: 'audio/aac',
}

type MediaProps = DocumentPreviewProps & PropsLocale<'sidebarMediaPreview'>

/**
 * Render one local file without autoplay. Revoke the object URL on reload,
 * tab replacement and unmount, and stop playback when hidden.
 * @param props - session-owned local bytes and display labels.
 * @returns a native player, or an actionable codec failure.
 */
export function MediaBody({ resourceAddress, content, t }: MediaProps): ReactNode {
  const name = pathPartsOf(hostFileOf(resourceAddress).path).name
  const type = mediaTypes[name.slice(name.lastIndexOf('.') + 1).toLowerCase()]
  const data = content.kind === 'bytes' ? content.data : undefined
  const [failed, setFailed] = useState<Blob>()
  const attach = useCallback((player: HTMLMediaElement | null) => {
    if (player === null || data === undefined || type === undefined) return
    const url = URL.createObjectURL(data.slice(0, data.size, type))
    player.src = url
    const observer = new IntersectionObserver(([entry]) => {
      if (entry && !entry.isIntersecting) player.pause()
    })
    observer.observe(player)
    return () => {
      observer.disconnect()
      player.pause()
      player.removeAttribute('src')
      player.load()
      URL.revokeObjectURL(url)
    }
  }, [data, type])
  if (type === undefined || data === undefined || failed === data) {
    return <div className={css.player}><p role="alert">{t('failed')}</p></div>
  }
  const controls = {
    ref: attach, controls: true, preload: 'metadata', 'aria-label': name, onError: () => { setFailed(data) },
  } as const
  return <div className={css.player} key={resourceAddress}>
    {type.startsWith('video/') ? <video playsInline {...controls} /> : <audio {...controls} />}
  </div>
}
