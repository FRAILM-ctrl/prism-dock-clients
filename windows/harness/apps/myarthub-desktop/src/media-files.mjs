// Classification is only a draft hint. The main process probes the real tracks
// in the content-addressed file before deciding what can leave this computer.
export function mediaKind(name, mime = '') {
  if (typeof name !== 'string') return
  if (/\.(?:webm|mp4)$/i.test(name) && mime?.startsWith('audio/')) return 'audio'
  if (/\.(?:wav|mp3|ogg|oga|aac|opus|aif|aiff|m4a|flac)$/i.test(name)) return 'audio'
  if (/\.(?:mp4|mov|webm|mkv|m4v)$/i.test(name)) return 'video'
}

// The site's Astra Files route is stricter than local video_read and Gemini.
export const astraUploadLimit = 64 * 1024 ** 2
export function astraOriginal(name, bytes) {
  return /\.mp4$/i.test(name) && bytes > 0 && bytes <= astraUploadLimit
}

export function astraDraftRestriction(astraFiles, files) {
  if (astraFiles === false) return 'media.localRoute'
  if (astraFiles && files.some(({file}) => mediaKind(file.name, file.type) === 'video' &&
    !astraOriginal(file.name, file.size))) return 'media.limit'
}
