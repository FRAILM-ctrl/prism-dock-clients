/** Render desktop and mobile downloads from their independent client update feeds. */
import { parse } from 'yaml'
import { assertStableClientVersion } from '../src/client-update-config.mjs'
import { MYARTHUB_DOWNLOAD_ORIGIN } from './archived-origins.mjs'

const sourceCommit = typeof __MYARTHUB_SITE_COMMIT__ === 'string' ? __MYARTHUB_SITE_COMMIT__ : 'preview'
const feedKey = 'updates/win-x64/latest.yml'
const mobileFeedKey = 'preview/android-arm64/update.json'
const mobilePage = `${MYARTHUB_DOWNLOAD_ORIGIN}/preview/android-arm64/index.html`
const css = `
:root{color-scheme:light;--ink:#24241f;--muted:#76766d;--paper:#f6f5ef;--orange:#d75027}
*{box-sizing:border-box}body{margin:0;background:var(--paper);color:var(--ink);font:16px/1.7 "Segoe UI","Microsoft YaHei",sans-serif}
a{color:inherit}header,main,footer{width:min(1120px,calc(100% - 64px));margin:auto}header{display:flex;justify-content:space-between;align-items:center;padding:30px 0}
.brand{display:flex;align-items:center;gap:11px;font-size:20px;font-weight:650;letter-spacing:-.7px}.mark{display:grid;place-items:center;background:var(--ink);color:#fff;width:35px;height:35px;border-radius:11px;font-size:21px}
.header-note{color:var(--muted);font-size:13px}.hero{padding:46px 0 52px}.downloads{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:24px;margin-top:36px}
.eyebrow{display:flex;gap:10px;align-items:center;color:var(--muted);font-size:12px;letter-spacing:2px;text-transform:uppercase}.eyebrow:before{content:"";display:block;width:28px;height:1px;background:var(--orange)}
h1{font-size:clamp(38px,4.4vw,58px);line-height:1.25;letter-spacing:-2px;font-weight:600;margin:24px 0}h1 span{color:var(--orange)}.intro{color:var(--muted);max-width:580px;font-size:16px;margin:0}
.card{background:#fff;border:1px solid #e6e5dd;border-radius:24px;padding:32px;box-shadow:0 18px 60px #24241f08}.card-top{display:flex;justify-content:space-between;align-items:center;margin-bottom:28px}.platform{display:grid;grid-template-columns:repeat(2,12px);gap:3px;transform:perspective(50px) rotateY(-8deg)}.platform i{height:12px;background:var(--ink)}
.stable,.beta{font-size:12px;color:#437058;background:#f0f6f0;padding:4px 11px;border-radius:99px}.stable:before{content:"";display:inline-block;background:#6b9477;width:6px;height:6px;border-radius:50%;margin-right:7px}.beta{color:#9a4b25;background:#fff2e8}.platform-word{font-size:16px;font-weight:600;line-height:27px}
h2{font-size:25px;margin:0 0 4px;font-weight:600;letter-spacing:-.6px}.sub{font-size:13px;color:var(--muted);margin:0 0 25px}.details{display:flex;gap:0;margin:0 0 28px}.details div{flex:1;border-right:1px solid #ebeae4;padding-right:12px}.details div:first-child{flex:1.4}.details div+div{padding-left:18px}.details div:last-child{border:0}.details dt{font-size:11px;color:var(--muted);margin-bottom:3px}.details dd{margin:0;font-size:14px;font-weight:600;overflow-wrap:anywhere}.more{font-size:12px;text-align:center;margin:14px 0 0}.more a{color:var(--muted);text-underline-offset:3px}
.download{display:flex;justify-content:center;align-items:center;gap:12px;background:var(--orange);color:#fff;padding:15px 12px;border-radius:12px;font-weight:600;text-decoration:none;transition:background .15s,transform .15s}.download:hover{background:#bb3e1b;transform:translateY(-1px)}.download:focus-visible{outline:3px solid #24241f;outline-offset:4px}.arrow{font-size:21px;line-height:1}.notice{color:var(--muted);font-size:11px;text-align:center;line-height:1.8;margin:14px 0 0}.date{font-size:11px;color:var(--muted);text-align:center;margin:22px 0 0}
.steps{border-top:1px solid #deded4;border-bottom:1px solid #deded4;display:grid;grid-template-columns:repeat(3,1fr);gap:36px;padding:29px 0}.step{display:flex;gap:15px}.number{color:#a3a399;font-size:12px;padding-top:3px}.step strong{font-size:14px;font-weight:600}.step p{margin:3px 0 0;color:var(--muted);font-size:12px}footer{display:flex;justify-content:space-between;gap:20px;padding:25px 0 30px;color:var(--muted);font-size:11px}.error{padding:70px 0;max-width:650px}.error p{color:var(--muted)}
@media(max-width:760px){header,main,footer{width:calc(100% - 40px)}header{padding:22px 0}.hero{padding:28px 0 38px}.downloads{grid-template-columns:1fr;gap:20px;margin-top:28px}h1{font-size:40px;letter-spacing:-1px;margin:19px 0}.intro{font-size:14px}.card{padding:26px;border-radius:20px}.steps{grid-template-columns:1fr;gap:22px;padding:26px 0}.header-note{font-size:11px}footer{flex-wrap:wrap;gap:4px}.details dd{font-size:13px}}
@media(max-width:380px){h1{font-size:34px}.details{gap:12px}.details div,.details div+div{border:0;padding:0}}
@media(prefers-reduced-motion:reduce){.download{transition:none}}
`

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/gu, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character])
}

function readRelease(text) {
  const metadata = parse(text)
  const version = assertStableClientVersion(metadata?.version)
  const file = metadata.files?.[0]
  const url = new URL(file?.url)
  const expectedName = `MyArtHub-${version}-windows-x64`
  const prefix = `/releases/${version}/`
  const suffix = url.pathname.slice(prefix.length)
  if (url.origin !== MYARTHUB_DOWNLOAD_ORIGIN || !url.pathname.startsWith(prefix)
    || !new RegExp(`^[a-f0-9]{8,40}/${expectedName.replaceAll('.', '\\.')}(-unsigned)?\\.exe$`, 'u').test(suffix)
    || url.username || url.password || url.search || url.hash
    || !Number.isSafeInteger(file.size) || file.size <= 0
    || typeof file.sha512 !== 'string' || !/^[A-Za-z0-9+/]{86}==$/u.test(file.sha512)) {
    throw new Error('Invalid stable download metadata')
  }
  const released = new Date(metadata.releaseDate)
  return { version, url: url.href, size: `${Math.round(file.size / 1024 / 1024)} MiB`, unsigned: url.pathname.endsWith('-unsigned.exe'),
    date: Number.isNaN(released.getTime()) ? '' : released.toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: 'long', day: 'numeric' }) }
}

function readMobileRelease(text) {
  const metadata = JSON.parse(text)
  const match = /^(\d+\.\d+\.\d+(-beta\.[1-9]\d*)?)\+([1-9]\d*)$/u.exec(metadata.version)
  if (metadata.schema !== 1 || !match) throw new Error('Invalid mobile version')
  const [, version, beta, build] = match
  const file = metadata.assets?.arm64
  const url = new URL(file?.url)
  const name = `MyArtHub-Mobile-${version}-arm64.apk`
  const prefix = `/releases/mobile/${version}/`
  const archived = url.pathname.startsWith(prefix)
    && new RegExp(`^[a-f0-9]{8,40}/${name.replaceAll('.', '\\.')}$`, 'u').test(url.pathname.slice(prefix.length))
  const updateChannel = url.pathname === `/preview/android-arm64/${name}`
  if (file.name !== name || url.origin !== MYARTHUB_DOWNLOAD_ORIGIN || !(archived || updateChannel)
    || url.username || url.password || url.search || url.hash
    || !Number.isSafeInteger(file.size) || file.size <= 0
    || typeof file.sha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(file.sha256)) {
    throw new Error('Invalid mobile APK metadata')
  }
  const released = new Date(metadata.publishedAt)
  return { version, beta: Boolean(beta), build, url: url.href, size: `${Math.round(file.size / 1024 / 1024)} MiB`,
    date: Number.isNaN(released.getTime()) ? '' : released.toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: 'long', day: 'numeric' }) }
}

function desktopCard(release) {
  return `
  <section class="card" aria-labelledby="windows-download-title">
    <div class="card-top"><div class="platform" aria-hidden="true"><i></i><i></i><i></i><i></i></div><span class="stable">最新稳定版</span></div>
    <h2 id="windows-download-title">Windows 桌面版</h2><p class="sub">适用于 Windows · 64 位（x64）</p>
    <dl class="details"><div><dt>当前版本</dt><dd>v${escapeHtml(release.version)}</dd></div><div><dt>安装包大小</dt><dd>${escapeHtml(release.size)}</dd></div><div><dt>更新通道</dt><dd>稳定版</dd></div></dl>
    <a class="download" href="${escapeHtml(release.url)}" download><span class="arrow" aria-hidden="true">↓</span>下载 Windows 版</a>
    ${release.unsigned ? '<p class="notice">当前安装包未签名，Windows 可能显示安全提示。<br>请确认文件来自本官方下载地址。</p>' : ''}
    ${release.date ? `<p class="date">发布于 ${escapeHtml(release.date)}</p>` : ''}
  </section>`
}

function mobileCard(release) {
  const channel = release.beta ? '测试版' : '正式版'
  const badge = release.beta ? '<span class="beta">Beta 测试版</span>' : '<span class="stable">正式版</span>'
  return `
  <section class="card" aria-labelledby="android-download-title">
    <div class="card-top"><span class="platform-word" aria-hidden="true">Android</span>${badge}</div>
    <h2 id="android-download-title">Android 手机版</h2><p class="sub">Android 8.0 及以上 · ARM64</p>
    <dl class="details"><div><dt>当前版本</dt><dd>v${escapeHtml(release.version)}</dd></div><div><dt>安装包大小</dt><dd>${escapeHtml(release.size)}</dd></div><div><dt>更新通道</dt><dd>${channel}</dd></div></dl>
    <a class="download" href="${escapeHtml(release.url)}" download><span class="arrow" aria-hidden="true">↓</span>下载 Android ${channel}</a>
    <p class="notice">真机覆盖升级与双端互通尚未完成验收。</p>
    <p class="more"><a href="${mobilePage}">版本说明、源码与连接指南</a></p>
    <p class="date">构建 ${escapeHtml(release.build)}${release.date ? ` · 发布于 ${escapeHtml(release.date)}` : ''}</p>
  </section>`
}

function unavailableCard(title) {
  return `<section class="card"><h2>${title}</h2><p class="intro">下载信息暂时不可用，请稍后刷新。</p></section>`
}

function page(release, mobile) {
  const content = release || mobile ? `
<section class="hero" aria-label="下载 MyArtHub">
  <div><div class="eyebrow">MyArtHub Downloads</div><h1>你的下一次创作，<br><span>从这里开始。</span></h1><p class="intro">选择电脑或手机，下载适合你的 MyArtHub 客户端。</p></div>
  <div class="downloads">${release ? desktopCard(release) : unavailableCard('Windows 桌面版')}${mobile ? mobileCard(mobile) : unavailableCard('Android 手机版')}</div>
</section>
<section class="steps" aria-label="安装与更新"><div class="step"><span class="number">01</span><div><strong>选择你的设备</strong><p>Windows 桌面版或 Android 手机版。</p></div></div><div class="step"><span class="number">02</span><div><strong>下载并安装</strong><p>获取对应安装包，按设备提示完成安装。</p></div></div><div class="step"><span class="number">03</span><div><strong>在应用内保持更新</strong><p>通过应用内的更新入口获取后续版本。</p></div></div></section>` : `
<section class="error"><div class="eyebrow">MyArtHub Downloads</div><h1>下载信息暂时不可用</h1><p>请稍后重试，刷新此页面以获取最新版本。</p></section>`
  return `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="description" content="下载 MyArtHub Windows 桌面版与 Android 手机版。"><meta name="theme-color" content="#f6f5ef"><title>下载 MyArtHub · Windows 与 Android · 官方下载</title><style>${css}</style></head><body><header><div class="brand"><span class="mark" aria-hidden="true">M</span>MyArtHub</div><span class="header-note">电脑与手机 · 官方下载</span></header><main>${content}</main><footer><span>MyArtHub · 为每一次创作</span><span>安装包由 Cloudflare R2 提供</span></footer></body></html>\n`
}

async function loadRelease(env, key, read) {
  try {
    const object = await env.DOWNLOADS.get(key)
    return object ? read(await object.text()) : null
  } catch (error) {
    // A missing platform feed must not hide the other platform's valid download.
    console.error('Download homepage metadata unavailable', error.name)
    return null
  }
}

export default {
  /** Serve only the homepage; installer and updater paths retain their existing R2 routes. */
  async fetch(request, env) {
    const path = new URL(request.url).pathname
    if (path !== '/' && path !== '/index.html') return new Response('Not found', { status: 404 })
    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET, HEAD' } })
    const [release, mobile] = await Promise.all([loadRelease(env, feedKey, readRelease), loadRelease(env, mobileFeedKey, readMobileRelease)])
    const available = release || mobile
    return new Response(request.method === 'HEAD' ? null : page(release, mobile), {
      status: available ? 200 : 503,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store, no-cache, must-revalidate',
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        'X-MyArtHub-Source': sourceCommit,
        ...(available ? {} : { 'Retry-After': '60' }),
      },
    })
  },
}
