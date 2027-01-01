import { randomBytes } from 'node:crypto'

// This document uses the original one-shot HTTP response. It never needs a
// status endpoint, an external resource or any information about the account.
function waitingPage(nonce) {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<script nonce="${nonce}">try {history.replaceState(null,'','/prism-dock')} catch {}</script>
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>正在确认登录 · Prism Dock</title><link rel="icon" href="data:,">
<style nonce="${nonce}">
:root{color-scheme:light dark;--bg:#f8f6f0;--fg:#20201e;--muted:#65645f;--rule:#24211c24;--wash:#ffd18c4a;--soft:#fffaee;--paper:#fffdf799;--accent:#964619;--star:#ab5924;--hi:#fff3ac;--mid:#ffb452;--lo:#ea5a2c;--edge:#ff9c43;--ink:#301d12}
@media(prefers-color-scheme:dark){:root{--bg:#111213;--fg:#f7f3eb;--muted:#bab7b1;--rule:#fff2d726;--wash:#ff91321c;--soft:#271e18;--paper:#ffffff09;--accent:#ffc68b;--star:#ffbc7f;--hi:#ffe89a;--mid:#ffa543;--lo:#de4723;--edge:#ff9f47}}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;min-height:100svh;color:var(--fg);background:var(--bg);font:16px/1.6 system-ui,'Microsoft YaHei',sans-serif;display:grid;grid-template-rows:auto 1fr auto;isolation:isolate}
body[data-result=failed]{--hi:#ffd0a0;--mid:#ff8962;--lo:#e64a38;--edge:#f76e46}
body:is([data-result=cancelled],[data-result=unknown]){--hi:#fbf9e9;--mid:#c4c7c3;--lo:#91969d;--edge:#aca9a3}
header,footer{width:min(100% - 88px,1180px);margin:auto;display:flex;align-items:center;gap:10px}
header{height:86px;font-size:20px;font-weight:700;letter-spacing:-.65px}
header span{display:flex;align-items:center;gap:9px;margin-left:auto;font-size:13px;font-weight:500;color:var(--muted);letter-spacing:0}
header>svg{border-radius:50%;box-shadow:0 0 0 1px var(--rule)}
main{align-self:center;text-align:center;padding:24px 16px 56px}
.art{position:relative;z-index:-1;margin:auto;width:min(100%,448px);aspect-ratio:448/262}
.art svg{display:block;width:100%;height:auto;overflow:visible}
.art:before{content:"";position:absolute;inset:-50% -12%;background:radial-gradient(ellipse closest-side,var(--wash),transparent);z-index:-1}
#mark path{display:none}
body[data-result=waiting] #ring,body[data-result=success] #check,body[data-result=cancelled] #cancel,body[data-result=failed] #error,body[data-result=unknown] #unknown{display:block}
@keyframes spin{to{transform:rotate(1turn)}}
@media(prefers-reduced-motion:no-preference){body[data-result=waiting] #ring{transform-origin:224px 131px;animation:spin 1.1s linear infinite}}
h1{font-size:clamp(29px,4vw,40px);line-height:1.35;letter-spacing:-.04em;font-weight:650;margin:16px 0 12px}
p{margin:0 auto;color:var(--muted);text-wrap:balance;max-width:31em}
#hint span{display:inline-block}
details{width:fit-content;max-width:100%;margin:30px auto 0;font-size:14px}
summary{cursor:pointer;display:flex;align-items:center;justify-content:center;gap:10px;width:fit-content;margin:auto;padding:10px 18px;border:1px solid var(--rule);border-radius:24px;background:var(--paper);font-weight:500;list-style:none}
summary::-webkit-details-marker{display:none}
summary:hover{background:var(--soft)}
summary:focus-visible{outline:2px solid var(--accent);outline-offset:4px}
summary:after{content:"";width:6px;height:6px;border-right:1.5px solid;border-bottom:1.5px solid;transform:translateY(-2px) rotate(45deg)}
details[open] summary:after{transform:translateY(2px) rotate(225deg)}
details p{margin-top:18px;line-height:2}
kbd{padding:2px 6px;border:1px solid var(--rule);border-bottom-width:2px;border-radius:5px;color:var(--fg);background:var(--paper);font:13px system-ui}
footer{height:74px;font-size:13px;color:var(--muted);border-top:1px solid var(--rule);justify-content:center}
.sky{position:absolute;inset:0;z-index:-2;overflow:hidden;color:var(--star);pointer-events:none}
.sky svg{width:100%;height:100%;display:block;opacity:.18}
@media(min-width:1600px) and (min-height:900px){header,footer{width:min(84%,1780px);height:96px}header{font-size:23px}header>svg{width:42px;height:42px}header span,footer{font-size:15px}.art{width:clamp(500px,28vw,680px)}h1{font-size:clamp(42px,2.1vw,52px)}p{font-size:18px}details,details p{font-size:16px}details{margin-top:38px}summary{padding:12px 22px}}
@media(max-width:570px){header,footer{width:calc(100% - 40px)}header{height:68px;font-size:18px;gap:8px}header>svg{width:31px;height:31px}header span{font-size:12px}header span svg{display:none}.art:before{inset:-45% -4%}main{padding:32px 16px}p{font-size:14px}footer{height:64px;font-size:12px}}
@media(max-height:660px){header,footer{height:58px}main{padding:10px 16px 28px}.art{max-width:310px}h1{margin-top:6px}details{margin-top:18px}}
</style></head><body data-result="waiting">
<div class="sky" aria-hidden="true"><svg viewBox="0 0 1440 900" preserveAspectRatio="xMidYMid slice" fill="none">
<defs><linearGradient id="fade"><stop stop-color="currentColor"/><stop offset=".35" stop-color="currentColor" stop-opacity="0"/><stop offset=".65" stop-color="currentColor" stop-opacity="0"/><stop offset="1" stop-color="currentColor"/></linearGradient></defs>
<g stroke="url(#fade)" stroke-width=".8">
<path d="M-120 802Q242 536 718 363T1560 70"/>
<path d="M-120 843Q242 536 718 363T1560 44" stroke-dasharray="1 6"/>
</g><g fill="currentColor">
<circle cx="182" cy="224" r="1.7"/><circle cx="218" cy="643" r="2"/><circle cx="302" cy="697" r="1.3"/><circle cx="344" cy="309" r="1.4"/><circle cx="406" cy="211" r="2"/>
<circle cx="1090" cy="330" r="1.6"/><circle cx="1174" cy="559" r="2"/><circle cx="1335" cy="450" r="1.4"/><circle cx="1250" cy="645" r="1.5"/><circle cx="1255" cy="163" r="2"/>
<path d="M245 375q1 7 7 8-6 1-7 8-1-7-7-8 6-1 7-8m1010 85q1 7 7 8-6 1-7 8-1-7-7-8 6-1 7-8"/>
</g></svg></div>
<header><svg aria-hidden="true" width="36" height="36" viewBox="0 0 48 48"><circle cx="24" cy="24" r="24" fill="#f4efdf"/><path fill="#201f1b" d="M5 37 17 9h9L14 37zm12 0L29 9h10L27 37zm14 0 8-18 4 18z"/></svg>Prism Dock
<span><svg aria-hidden="true" width="14" height="14" viewBox="0 0 14 14" fill="currentColor"><path d="M0 0h6.5v6.5H0zM7.5 0H14v6.5H7.5zM0 7.5h6.5V14H0zM7.5 7.5H14V14H7.5z"/></svg>Windows 客户端</span></header>
<main>
<div class="art" aria-hidden="true">
<svg viewBox="0 0 448 262" fill="none">
<defs>
<radialGradient id="sun" cx=".34" cy=".12" r=".94"><stop stop-color="var(--hi)"/><stop offset=".49" stop-color="var(--mid)"/><stop offset="1" stop-color="var(--lo)"/></radialGradient>
<radialGradient id="rim"><stop offset=".87" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#fff" stop-opacity=".28"/></radialGradient>
<path id="star" d="M0-8Q.7-.7 7 0Q.7.7 0 8Q-.7.7-7 0Q-.7-.7 0-8Z" fill="currentColor"/>
</defs>
<g stroke="var(--star)" stroke-width=".75">
<circle cx="224" cy="131" r="126" stroke-dasharray="1 6" opacity=".48"/>
<circle cx="224" cy="131" r="112" opacity=".29"/>
<circle cx="224" cy="131" r="99" stroke-dasharray="38 4 2 6 86 175" opacity=".68"/>
<path d="M224 12v14m0 210v14M105 131h14m210 0h14" opacity=".6"/>
<ellipse cx="224" cy="131" rx="195" ry="46" transform="rotate(-20 224 131)" opacity=".52"/>
</g>
<g color="var(--star)"><use href="#star" x="83" y="69"/><use href="#star" transform="translate(362 191) scale(.7)"/><use href="#star" transform="translate(337 26) scale(.52)"/></g>
<g fill="var(--star)"><circle cx="40" cy="119" r="1.2"/><circle cx="98" cy="55" r="1.4"/><circle cx="74" cy="239" r="1.5"/><circle cx="366" cy="136" r="1.4"/><circle cx="388" cy="180" r="1.2"/><circle cx="319" cy="235" r="1.5"/></g>
<circle cx="224" cy="131" r="86" fill="url(#sun)"/><circle cx="224" cy="131" r="86" fill="url(#rim)"/>
<g transform="rotate(-20 224 131)"><path d="M29 131a195 46 0 0 0 390 0" stroke="var(--ink)" opacity=".37"/>
<circle cx="350" cy="166.1" r="8" fill="url(#sun)"/><circle cx="350" cy="166.1" r="8" fill="url(#rim)"/>
<circle cx="80" cy="162" r="3" fill="var(--fg)"/></g>
<g id="mark" stroke="var(--ink)" stroke-width="7" stroke-linecap="round" stroke-linejoin="round">
<path id="ring" d="M224 103a28 28 0 1 1-28 28"/><path id="check" d="m198 128 18 18 34-36"/>
<path id="cancel" d="M205 110l38 38m-38 0 38-38"/><path id="error" d="M224 103v29m0 17v1"/>
<path id="unknown" d="M207 117a17 17 0 1 1 25 14q-8 4-8 9m0 14v1"/>
</g></svg></div>
<div role="status" aria-live="polite" aria-atomic="true"><h1>正在确认登录</h1><p id="hint">请保持 Prism Dock 客户端运行，稍候片刻。</p></div>
<details><summary>如何返回客户端？</summary>
<p>按 <kbd>Alt</kbd> + <kbd>Tab</kbd> 切换到 Prism Dock，<br>也可以点击任务栏中的 Prism Dock 图标。</p></details>
</main>
<footer><svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><path d="M12 2 4 5v6c0 5 3 9 8 11 5-2 8-6 8-11V5Z"/><path d="m8.5 11.5 2.5 2.5 4.5-5"/></svg>此页面仅用于确认本机的登录状态</footer>
<script nonce="${nonce}">
function showResult(status) {
  const copy = {
    success:['桌面端已登录','可以关闭此标签页，返回 Prism Dock 继续创作。'],
    cancelled:['已取消登录','如需登录，请在 Prism Dock 客户端重新发起授权。'],
    failed:['登录未完成','请返回 Prism Dock 查看原因，然后重新登录。'],
    unknown:['请在客户端确认','未收到登录结果，请切回 Prism Dock 查看登录状态。']
  }[status];
  document.body.dataset.result=status;
  document.querySelector('h1').textContent=copy[0];
  document.getElementById('hint').replaceChildren(...copy[1].split(/(?<=，)/).map(part=>{
    const span=document.createElement('span');
    span.textContent=part;
    return span;
  }));
  document.title=copy[0]+' · Prism Dock';
  // Avoid closing a tab the user was already browsing in, or one they navigated back to.
  if(status==='success' && history.length===1) setTimeout(()=>{
    if(history.length===1 && !document.querySelector('details').open) window.close();
  }, 1200);
}
// A broken stream (for example, the app exited) must never imply success.
addEventListener('load',()=>{if(document.body.dataset.result==='waiting')showResult('unknown')},{once:true});
</script>`
}

// Owned by one login attempt. Neither page delivery nor OS focus can change the
// outcome of a successful save, even if the user already closed the browser.
export function createLoginReturn(getWindow) {
  let response, nonce, timer, signal, finished = false
  const cancel = () => finish('cancelled')
  function focusOwner() {
    const owner = getWindow?.()
    if (!owner || owner.isDestroyed()) return
    if (owner.isMinimized()) owner.restore()
    owner.show()
    owner.focus()
  }
  function begin(res, lifetime) {
    if (response || finished) return
    response = res
    signal = lifetime
    nonce = randomBytes(18).toString('base64')
    // The one-time callback has already been accepted. A browser closing its
    // tab now must not unwind the login or cause a second exchange.
    res.once?.('error', () => res.destroy())
    try {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; img-src data:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'`,
      })
      res.write(waitingPage(nonce))
    } catch { res.destroy() }
    timer = setTimeout(() => finish('unknown'), 180000)
    timer.unref()
    signal.addEventListener('abort', cancel, { once: true })
    if (signal.aborted) cancel()
  }
  function finish(status) {
    if (!response || finished) return
    finished = true
    clearTimeout(timer)
    signal.removeEventListener('abort', cancel)
    const result = ['success', 'failed', 'cancelled'].includes(status) ? status : 'unknown'
    if (!response.destroyed && !response.writableEnded) {
      try { response.end(`<script nonce="${nonce}">showResult('${result}')</script></body></html>`) }
      catch { response.destroy() }
    }
    response = undefined
    if (signal.aborted || result === 'unknown') return
    try { focusOwner() }
    catch (_closing) { /* The OS may already be destroying the login window. */ }
  }
  return { begin, finish }
}
