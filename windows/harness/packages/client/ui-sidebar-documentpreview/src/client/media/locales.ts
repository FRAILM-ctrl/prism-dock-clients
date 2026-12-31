/** Localized media preview labels. */
import type {} from '@deepseek-ai/dsh-client-ui-slots/client'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Media viewer title and playback failure. */
    sidebarMediaPreview: 'title' | 'failed'
  }
}

/** All locales supported by the document sidebar. */
export const labels = {
  zh: { title: '音视频', failed: '无法播放此文件，请检查文件是否完整，或用系统播放器打开。' },
  en: { title: 'Media', failed: 'Cannot play this file. Check the file or open it in your system player.' },
  ja: { title: 'メディア', failed: '再生できません。ファイルを確認するか、システムプレーヤーで開いてください。' },
  es: { title: 'Multimedia', failed: 'No se puede reproducir. Comprueba el archivo o ábrelo con el reproductor del sistema.' },
  fr: { title: 'Média', failed: 'Lecture impossible. Vérifiez le fichier ou ouvrez-le avec le lecteur système.' },
  de: { title: 'Medien', failed: 'Wiedergabe nicht möglich. Datei prüfen oder im Systemplayer öffnen.' },
  ru: { title: 'Медиа', failed: 'Проверьте файл или откройте его в системном проигрывателе.' },
  pt: { title: 'Mídia', failed: 'Não foi possível reproduzir. Confira o arquivo ou abra no reprodutor do sistema.' },
}
