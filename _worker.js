// Pages advanced mode. Only these immutable releases are public, never the bucket.
const origin = 'https://download.shenqivip.com';
// Pin the R2 multipart digest (64 MiB chunks) as well as upload metadata.
// HTTP resume validators use the whole-file SHA-256, independent of chunking.
const releases = new Map([
  ['/android/Prism-Dock-0.7.8-arm64.apk', {
    type: 'application/vnd.android.package-archive', size: 375919790,
    multipart: '386c2f6a672d8fb7c76ef70e259137df-6',
    sha: '7fb4ba4131525593905d059829e6cf25d382e533233a0b6cab2ddc9899e67b61',
  }],
  ['/windows/Prism-Dock-0.3.3-UI13-windows-x64-unsigned.exe', {
    type: 'application/octet-stream', size: 387780715,
    multipart: '48f40ec640f724ec86dd92fe2f9ab76d-6',
    sha: 'ec03fceda5547c85c435f7f57319dba8662e57faee97433121c06c3e0deb728d',
  }],
]);

function reject(status, headers = {}) {
  return new Response(null, { status, headers: { 'Cache-Control': 'no-store', ...headers } });
}

// One byte range only. In particular, never turn a bad range into a 370 MB GET.
function readRange(value, size) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(value.trim());
  if (!match || !(match[1] || match[2])) return null;
  const [, left, right] = match;
  const offset = left ? Number(left) : Math.max(0, size - Number(right));
  const last = left && right ? Math.min(size - 1, Number(right)) : size - 1;
  if (offset > last) return null;
  return { offset, length: last - offset + 1 };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.host !== 'download.shenqivip.com') return reject(404);
    if (!['GET', 'HEAD'].includes(request.method)) return reject(405, { Allow: 'GET, HEAD' });
    if (url.pathname === '/') return Response.redirect('https://shenqivip.com/client', 302);
    if (url.pathname === '/windows/PrismDock-Windows-GW18.exe') {
      return Response.redirect('https://github.com/FRAILM-ctrl/prism-dock-clients/releases/download/v0.3.3-gw18/PrismDock-Windows-GW18.exe', 302);
    }
    const release = releases.get(url.pathname);
    if (!release) return reject(404);
    if (url.protocol !== 'https:') return Response.redirect(origin + url.pathname, 308);
    if (!env.DOWNLOADS) return reject(503);

    const head = request.method === 'HEAD';
    const etag = `"sha256-${release.sha}"`;
    const wanted = request.headers.get('Range');
    const validator = request.headers.get('If-Range');
    let range;
    if (!head && wanted !== null && (!validator || validator === etag)) {
      range = readRange(wanted, release.size);
      if (!range) return reject(416, { 'Content-Range': `bytes */${release.size}` });
    }
    const key = url.pathname.slice(1);
    try {
      const file = head ? await env.DOWNLOADS.head(key) : await env.DOWNLOADS.get(key, range ? { range } : {});
      if (!file) return reject(404);
      if (file.size !== release.size || file.etag !== release.multipart ||
          file.customMetadata?.['source-sha256']?.toLowerCase() !== release.sha ||
          (range && (file.range?.offset !== range.offset || file.range?.length !== range.length))) {
        await file.body?.cancel();
        return reject(503);
      }
      const headers = new Headers({
        'Content-Type': release.type,
        'Content-Disposition': `attachment; filename="${key.split('/').pop()}"`,
        'Content-Length': String(range ? range.length : release.size),
        'X-Content-Type-Options': 'nosniff',
        'X-Checksum-Sha256': release.sha,
        'Cache-Control': 'public, max-age=3600, immutable, no-transform',
        'Accept-Ranges': 'bytes',
        ETag: etag,
      });
      if (range) headers.set('Content-Range', `bytes ${range.offset}-${range.offset + range.length - 1}/${release.size}`);
      return new Response(head ? null : file.body, { status: range ? 206 : 200, headers });
    } catch {
      return reject(503);
    }
  },
};
