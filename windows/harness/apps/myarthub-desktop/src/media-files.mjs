// The extension and MIME type select the media handler. The main process
// checks the actual tracks before sending any content.
export function mediaKind(name, mime = '') {
  if (typeof name !== 'string') return
  if (/\.(?:webm|mp4)$/i.test(name) && mime?.startsWith('audio/')) return 'audio'
  if (/\.(?:wav|mp3|ogg|oga|aac|opus|aif|aiff|m4a|flac)$/i.test(name)) return 'audio'
  if (/\.(?:mp4|mov|webm|mkv|m4v)$/i.test(name)) return 'video'
}

// The client relay creates one opaque marker per attachment in this turn.
export function mediaMarker(token, index) {
  return '[[mah-media-' + token + '-' + index + ']]'
}
