// Pages advanced mode. Only these immutable releases are public, never the bucket.
const origin = 'https://download.shenqivip.com';
const windowsInstaller = 'Prism-Dock-0.3.6-windows-x64-unsigned.exe';
const windowsSource = 'Prism-Dock-0.3.6-Windows-source.zip';
function windowsPage() {
  const notice = '使用系统浏览器授权，设备用量可在网站查看。也可手动填写自己的网站 API Key。';
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Prism Dock · Windows 0.3.6</title>
<style>
*{box-sizing:border-box}body{margin:0 auto;padding:10vh 24px 32px;max-width:42rem;background:#f7f3e8;color:#181714;font:16px/1.7 system-ui,sans-serif}
h1{font-size:clamp(28px,6vw,42px);line-height:1.2;margin:16px 0}main{padding:24px 0}section{border-top:1px solid #ccc6b6;margin-top:24px;padding-top:16px}
a{color:inherit;text-underline-offset:4px}small{color:#5d5a50}code{overflow-wrap:anywhere;font-size:14px}nav,p{margin:16px 0}
nav{display:flex;align-items:center;gap:12px 20px;flex-wrap:wrap}.get{display:inline-block;background:#181714;color:#fffcf4;text-decoration:none;padding:10px 20px;border-radius:12px}a:focus-visible{outline:3px solid #956120;outline-offset:4px}
@media(prefers-color-scheme:dark){body{background:#111110;color:#f7f3e8}small{color:#c6c1b6}section{border-color:#45443e}.get{background:#f7f3e8;color:#111110}}
</style></head>
<body><a href="https://shenqivip.com/client">← 全部客户端</a><main>
<small>PRISM DOCK　/　WINDOWS x64</small>
<h1>Prism Dock 0.3.6</h1>
<p>${notice}</p>
<nav><a class="get" href="/windows/${windowsInstaller}">下载安装包 · 372 MiB</a>
<a href="/windows/${windowsSource}">下载源码</a><a href="/windows/0.3.6/SHA256SUMS.txt">校验文件</a></nav>
<p><small>安装包未签名，由本站通过 Cloudflare R2 分发，支持断点续传。请先核对文件再手动安装。0.3.5 可在应用内检查更新；更早版本请手动安装。</small></p>
<section><strong>本机用量和设备授权</strong>
<p>可按模型、日期查看输入、输出和缓存用量。支持在浏览器确认后续期原设备授权，退出时请求网站停用。若提示尚未确认，可到网站手动停用。</p></section>
<section><strong>更新由你决定</strong>
<p>从 0.3.5 起，客户端会定期检查已签名的更新清单。发现新版时先提示，确认后才下载并校验 SHA-256，不会自动运行安装包。</p></section>
<section><strong>在输入框设置上下文</strong>
<p>输入 <code>/</code> 选择「上下文长度」，接着输入 <code>128k</code> 并发送。也可直接输入 <code>/context 128k</code>。新对话会沿用此值。指令在本机执行，不调用模型。</p>
<p>不设置时按当前线路可识别的上限使用。思考强度只显示该模型支持的档位。</p></section>
<section><small>安装包 SHA-256</small><br><code>d8839ac67f3e60586742351b6f0eb20b75e6664783b1b4fd7c58ce7b5cb5d004</code></section>
</main></body></html>`;
}
// All objects carry the expected release SHA-256 in their metadata.
// Older installers have pinned 64 MiB multipart ETags. New single-part
// objects also require the SHA-256 verified by R2 on write.
// HTTP resume validators use the whole-file SHA-256, independent of chunking.
const releases = new Map([
  ['/windows/0.3.7/SHA256SUMS.txt', {
    type: 'text/plain; charset=utf-8', size: 210,
    sha: '3f6d320433a5aa9811afaa49aa67dd721d8c83c726d106f18a77b66ebd2134e2',
  }],
  ['/windows/Prism-Dock-0.3.7-Windows-source.zip', {
    type: 'application/zip', size: 79281171,
    sha: '274afbfccdf26045670bb3421355cf0989d39712aaac4e452467c2e7c28fafe6',
  }],
  ['/windows/Prism-Dock-0.3.7-windows-x64-unsigned.exe', {
    type: 'application/octet-stream', size: 390648965,
    sha: '29b73d97f7070b1b6b1382d404dc26d24ecb32db0ab389505146ff990d52dd8a',
  }],
  ['/android/0.7.11/SHA256SUMS.txt', {
    type: 'text/plain; charset=utf-8', size: 197,
    sha: 'f13c7e14dadaacc968ec8f1b0ed7db385c4b5310bcb60a4a73b440d930335067',
  }],
  ['/android/Prism-Dock-0.7.11-Android-source.zip', {
    type: 'application/zip', size: 61488797,
    sha: 'c8392dd58eda303c3de0308f39beb930ea0c57074c91e6736d8972f88920b60a',
  }],
  ['/android/Prism-Dock-0.7.11-arm64.apk', {
    type: 'application/vnd.android.package-archive', size: 304199234,
    sha: 'f0f5d8a7927af7f746d4a90dd785d554a12e6be09b40b938855ea020ceb1d187',
  }],
  ['/windows/0.3.6/SHA256SUMS.txt', {
    type: 'text/plain; charset=utf-8', size: 210,
    sha: 'b89d016a9c4016888492c738d39e56cb45a44a5e59fba79fd4fc032dd339de7f',
  }],
  ['/windows/Prism-Dock-0.3.6-Windows-source.zip', {
    type: 'application/zip', size: 79150575,
    sha: 'ea436d69be5281bec1d58fe9e2a11c1b45395fbcc73b9f0ab7b52967588cdc3c',
  }],
  ['/windows/Prism-Dock-0.3.6-windows-x64-unsigned.exe', {
    type: 'application/octet-stream', size: 390551921,
    sha: 'd8839ac67f3e60586742351b6f0eb20b75e6664783b1b4fd7c58ce7b5cb5d004',
  }],
  ['/windows/0.3.5/SHA256SUMS.txt', {
    type: 'text/plain; charset=utf-8', size: 210,
    sha: '51b30616256cda5a25275622e21547a3b144653ebaba1b84c3f447151a0fa36d',
  }],
  ['/windows/Prism-Dock-0.3.5-Windows-source.zip', {
    type: 'application/zip', size: 73205367,
    sha: '1956bb2cdb46bdcb1e5a8f941690d6aea7765ada99c64042e974e1aae13b8b18',
  }],
  ['/windows/Prism-Dock-0.3.5-windows-x64-unsigned.exe', {
    type: 'application/octet-stream', size: 388004212,
    sha: 'c6836f55acccc187618adcf7dd2f28dc503e8f1fadcc40cd4ba22e989a3ae781',
  }],
  ['/android/0.7.10/SHA256SUMS.txt', {
    type: 'text/plain; charset=utf-8', size: 197,
    sha: 'cb93fdcca44b988807c6ee39872d093f121d27e7aaf7abdba25303c73129201c',
  }],
  ['/android/Prism-Dock-0.7.10-Android-source.zip', {
    type: 'application/zip', size: 61481657,
    sha: 'dd360555e34e5ca2740be5fad9ca6755362916aff2bad8fc960d5a2f3bb91408',
  }],
  ['/android/Prism-Dock-0.7.10-arm64.apk', {
    type: 'application/vnd.android.package-archive', size: 304197658,
    sha: 'e8ed75d8b6ba86261be448d32253440530b8c2d3e832c18255ce31eab51166c1',
  }],
  ['/windows/Prism-Dock-0.3.4-windows-x64-unsigned.exe', {
    type: 'application/octet-stream', size: 387991080,
    sha: '75ee39d182763bbcb77a87e609039f5838e4869c99d9b847a7d47fb6baaf8bbd',
  }],
  ['/windows/Prism-Dock-0.3.4-Windows-source.zip', {
    type: 'application/zip', size: 73167197,
    sha: '96afb57cc09dd18d3cb36982f7ca7d93468fe143a1ec6b7db4c8a0280ff11bf0',
  }],
  ['/windows/0.3.4/SHA256SUMS.txt', {
    type: 'text/plain; charset=utf-8', size: 210,
    sha: '921b9bb91f821f516d4aba5367b68a02292cac9e5fbd6aacbb0ff79bc571d752',
  }],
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

function matchesDigest(file, release) {
  if (release.multipart) return file.etag === release.multipart;
  const sum = file.checksums?.sha256;
  return sum?.byteLength === 32 &&
    Array.from(new Uint8Array(sum), b => b.toString(16).padStart(2, '0')).join('') === release.sha;
}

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

// Independent, signed public release manifests. No client identifier or account is required.
const updates = new Map([
  ['/updates/v1/windows-x64.json', "{\"payload\":\"eyJidWlsZCI6MzA2LCJub3RlcyI6IuaWsOWinuacrOacuueUqOmHj-e7n-iuoe-8jOWIhuW8gOaYvuekuui-k-WFpeWSjOi-k-WHuu-8m-eyvueugOS-p-agj--8jOWQiOW5tiBEU0ggMC40LjEtYWxwaGEuMeOAguaUr-aMgeWQjOS4gOiuvuWkh-e7j-a1j-iniOWZqOehruiupOe7reacn--8m-mAgOWHuuWFiOmUgeWumuacrOacuuW5tuivt-axgue9keermeWBnOeUqO-8jOaWree9keaXtuS_neeVmeW-heehruiupOeKtuaAgeOAguaXp-ermemcgOWcqOe9kemhteaJi-WKqOWBnOeUqOOAguehruiupOWQjuaJjeS4i-i9veW5tuaguOWvuSBTSEEtMjU277yM5a6J6KOF56iL5bqP5pyq5L2cIFdpbmRvd3Mg5Y-R5biD6ICF562-5ZCN44CCIiwicGxhdGZvcm0iOiJ3aW5kb3dzLXg2NCIsInNjaGVtYSI6MSwic2hhMjU2IjoiZDg4MzlhYzY3ZjNlNjA1ODY3NDIzNTFiNmYwZWIyMGI3NWU2NjY0NzgzYjFiNGZkN2M1OGNlN2I1Y2I1ZDAwNCIsInNpemUiOjM5MDU1MTkyMSwidXJsIjoiaHR0cHM6Ly9kb3dubG9hZC5zaGVucWl2aXAuY29tL3dpbmRvd3MvUHJpc20tRG9jay0wLjMuNi13aW5kb3dzLXg2NC11bnNpZ25lZC5leGUiLCJ2ZXJzaW9uIjoiMC4zLjYifQ\",\"signature\":\"4ZRS_2E0KnuqvmK0rBBa0-OnbsZFHjLnzKvUmT_-0WuF8EZ4_v7p2c4s5M9BLY0RAyRX2eaZLE3Bv59s_ufkCw\"}\n"],
  ['/updates/v1/android-arm64.json', "{\"payload\":\"eyJidWlsZCI6MjYsIm5vdGVzIjoi5o6l5YWl5a6i5oi356uv5LiT5bGe572R5YWz5LiO562-5ZCN5pu05paw5o-Q56S677yM56Gu6K6k5ZCO5omN5LiL6L295a6J6KOF5YyF44CC6aqM6K-B5paH5Lu244CB5bqU55So5qCH6K-G5ZKM562-5ZCN5ZCO77yM55Sx57O757uf56Gu6K6k5a6J6KOF44CC5rK_55So5pen54mI562-5ZCN77yM5Y-v6KaG55uW5Y2H57qn44CCIiwicGxhdGZvcm0iOiJhbmRyb2lkLWFybTY0Iiwic2NoZW1hIjoxLCJzaGEyNTYiOiJlOGVkNzVkOGI2YmE4NjI2MWJlNDQ4ZDMyMjUzNDQwNTMwYjhjMmQzZTgzMmMxODI1NWNlMzFlYWI1MTE2NmMxIiwic2l6ZSI6MzA0MTk3NjU4LCJ1cmwiOiJodHRwczovL2Rvd25sb2FkLnNoZW5xaXZpcC5jb20vYW5kcm9pZC9QcmlzbS1Eb2NrLTAuNy4xMC1hcm02NC5hcGsiLCJ2ZXJzaW9uIjoiMC43LjEwIn0\",\"signature\":\"dFSKqBv9m8NXkP9_cwmQSDzS-BwewOoxawppLleOBKwVZfuZNbRVNeAxxp7G6WD066Am2gJ1knEF7DD4qizYBQ\"}\n"],
]);

// Temporary guarded copy of six new version-pinned GitHub assets.
const releaseSources = new Map([
  ['/windows/0.3.7/SHA256SUMS.txt', 'https://github.com/FRAILM-ctrl/prism-dock-clients/releases/download/v0.3.7-windows/SHA256SUMS.txt'],
  ['/windows/Prism-Dock-0.3.7-Windows-source.zip', 'https://github.com/FRAILM-ctrl/prism-dock-clients/releases/download/v0.3.7-windows/Prism-Dock-0.3.7-Windows-source.zip'],
  ['/windows/Prism-Dock-0.3.7-windows-x64-unsigned.exe', 'https://github.com/FRAILM-ctrl/prism-dock-clients/releases/download/v0.3.7-windows/Prism-Dock-0.3.7-windows-x64-unsigned.exe'],
  ['/android/0.7.11/SHA256SUMS.txt', 'https://github.com/FRAILM-ctrl/prism-dock-clients/releases/download/v0.7.11-android/SHA256SUMS.txt'],
  ['/android/Prism-Dock-0.7.11-Android-source.zip', 'https://github.com/FRAILM-ctrl/prism-dock-clients/releases/download/v0.7.11-android/Prism-Dock-0.7.11-Android-source.zip'],
  ['/android/Prism-Dock-0.7.11-arm64.apk', 'https://github.com/FRAILM-ctrl/prism-dock-clients/releases/download/v0.7.11-android/Prism-Dock-0.7.11-arm64.apk'],
]);
async function populate(bucket, key, release) {
  const name = key.split('/').pop();
  const response = await fetch(releaseSources.get("/" + key), {
    headers: { 'User-Agent': 'Prism-Dock-Release/27', 'Accept-Encoding': 'identity' },
    redirect: 'manual',
  });
  const url = response.headers.get('Location');
  await response.body?.cancel();
  if (response.status !== 302 || !url || new URL(url).origin !== 'https://release-assets.githubusercontent.com') {
    return 'source-' + response.status;
  }
  const asset = await fetch(url, { headers: { 'Accept-Encoding': 'identity' }, redirect: 'manual' });
  if (asset.status !== 200 || !asset.body || asset.headers.get('Content-Length') !== String(release.size)) {
    await asset.body?.cancel();
    return 'asset-' + asset.status;
  }
  await bucket.put(key, asset.body, {
    onlyIf: new Headers({ 'If-None-Match': '*' }),
    httpMetadata: { contentType: release.type, contentDisposition: 'attachment; filename="' + name + '"' },
    customMetadata: { 'source-sha256': release.sha },
    sha256: release.sha,
  });
  return 'ready';
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.host !== 'download.shenqivip.com') return reject(404);
    if (!['GET', 'HEAD'].includes(request.method)) return reject(405, { Allow: 'GET, HEAD' });
    const update = updates.get(url.pathname);
    if (update !== undefined) {
      if (url.protocol !== 'https:') return reject(400);
      return new Response(request.method === 'HEAD' ? null : update, { headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store, no-transform',
        'Referrer-Policy': 'no-referrer',
        'X-Content-Type-Options': 'nosniff',
      }});
    }
    if (url.pathname === '/') return Response.redirect('https://shenqivip.com/client', 302);
    if (url.pathname === '/windows' || url.pathname === '/windows/') {
      if (url.protocol !== 'https:') return Response.redirect(origin + '/windows', 308);
      return new Response(request.method === 'HEAD' ? null : windowsPage(), {headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-cache',
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
        'Referrer-Policy': 'no-referrer',
        'X-Content-Type-Options': 'nosniff',
      }});
    }
    if (url.pathname === '/android/PrismDock-Android-0.7.9-arm64.apk') {
      return Response.redirect('https://github.com/FRAILM-ctrl/prism-dock-clients/releases/download/v0.7.9-gw18/PrismDock-Android-0.7.9-arm64.apk', 302);
    }
    if (url.pathname === '/gw18') {
      const page = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Prism Dock · GW18</title><style>body{margin:12vh auto;padding:0 24px;max-width:44rem;background:#f4efdf;color:#201f1b;font:17px/1.65 system-ui}a{color:inherit}section{border-top:1px solid #999;padding:12px 0}</style><main><h1>Prism Dock GW18</h1><p>预发布版。专属网关尚待生产联调，需要本站登录或生成服务时，请使用<a href="https://shenqivip.com/client">稳定版</a>。</p><section><h2>Windows x64</h2><p>0.3.3 GW18 · 未签名</p><a download href="/windows/PrismDock-Windows-GW18.exe">下载安装包</a> · <a href="https://github.com/FRAILM-ctrl/prism-dock-clients/releases/tag/v0.3.3-gw18">源码和校验值</a></section><section><h2>Android ARM64</h2><p>0.7.9 · 沿用上版签名</p><a download href="/android/PrismDock-Android-0.7.9-arm64.apk">下载安装包</a> · <a href="https://github.com/FRAILM-ctrl/prism-dock-clients/releases/tag/v0.7.9-gw18">源码和校验值</a></section></main></html>`;
      return new Response(request.method === 'HEAD' ? null : page, {headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-cache'}});
    }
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
      if (!head && wanted === 'bytes=0-127' && releaseSources.has(url.pathname) &&
          !await env.DOWNLOADS.head(key)) {
        const state = await populate(env.DOWNLOADS, key, release);
        if (state !== 'ready') return reject(503, { 'X-Release-Cache': state });
      }
      const file = head ? await env.DOWNLOADS.head(key) : await env.DOWNLOADS.get(key, range ? { range } : {});
      if (!file) return reject(404);
      if (file.size !== release.size || !matchesDigest(file, release) ||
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
