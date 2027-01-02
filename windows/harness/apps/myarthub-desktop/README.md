---
description: "Prism Dock for Windows: site authorization, desktop media controls, local storage and distribution checks."
---

# Prism Dock desktop distribution

English | [中文](README.zh.md)

## Summary

Prism Dock keeps chat, local DSH tools, usage, image and video generation, and the library in one workspace. Windows 0.3.8 uses DSH 0.4.1-alpha.1 and Electron 44.11.5, pinned in [source-lock.json](source-lock.json). It keeps the opt-in update flow introduced in Windows 0.3.5.

On supported sites, confirming the same account in the browser renews the original device grant. Signing out locks the local session first, then requests deactivation. An offline sign-out remains pending until retried. Older sites support ordinary login but cannot confirm deactivation or renew the grant. Disable the old device on the website before explicitly approving a new login. Personal keys are not revoked.

Run the connection test in Network settings to check each site's Windows gateway without signing in. The test only runs on request and expects HTTP 204, not a web page. A successful check does not verify account access or billing.

## Table of Contents

- [Client behavior](#client-behavior)
- [Build and verify](#build-and-verify)
- [Maintain the distribution](#maintain-the-distribution)
- [Limitations](#limitations)

<a id="client-behavior"></a>
## Client behavior

Prism Dock has its own Windows app ID, protocol and account directories. Closing the workspace hides it. Reopen or quit from the Prism Dock tray menu. **Settings → General → Prism Dock** contains the account menu and Remote. Choose ivory, black or the system theme in Settings.

**Desktop companion** is off by default. Enable it in Settings to use the bundled blue Dafeiyu offline. The [numbered PNG frames](https://github.com/minghaoxia61-web/dsh-dafeiyu) cover 15 menu actions, 7 automatic seated variants and 1 drag reaction; see the bundled [license and attribution](resources/pet-packs/LICENSE.txt). No download or import is required. An existing local selection takes precedence. The player does not load third-party code.

Right-click or hold the companion to search actions, change position or size, pause playback, merge packs or replace the character. Drag to move, scroll to resize and double-click to return to the workspace. Roaming is optional. Docked companions hide while the composer is unavailable. Task reactions use local state, not chat text or extra model requests. Settings only provides visibility and recovery. Optional local imports still support single PNGs, [grids](https://github.com/ShiZhenan98/dsh-blue-fat-fish-pet) and ZIPs, including [WebM packs](https://github.com/PC2005-cloud/dsh-pet). Respect their separate licenses; noncommercial dsh-pet art is not included.

Open **Usage** at the top of the sidebar for the active account on this device. Opening, refreshing and filtering do not contact the site or a model. Explore requests, new input, output, total tokens and cache hit rate by date and model. Request details cover the last 30 local calendar days; status only filters those details. Click a heatmap day to inspect hourly usage or Shift-click a second day to preview a range. Apply it to update the main filters. Older records have daily and model summaries only.

Recording starts with this feature; historical chats are not parsed. Actual retries and follow-up calls count individually. Task queries only update the initial record, and downloads are not counted. Missing metrics are shown as a dash. Usage never estimates charges or stores credentials, message bodies or file contents; other devices are not included.

Network settings are available before login and from account/general settings. Automatic mode prefers explicit proxy environment variables, then Windows system proxy/PAC; manual HTTP/HTTPS CONNECT and direct modes are available. Settings take effect after restart, and proxy passwords use OS-protected storage. Site requests and isolated uploads share the Chromium policy. Personal providers, tools, MCP and subprocesses retain upstream environment-proxy behavior and do not automatically inherit system PAC.

Select a site, then authorize in the system browser or use your own site API key. Both modes use the dedicated /client-gateway/windows ingress, without a public fallback. Browser authorization binds a local device key protected by the OS. The website lists client usage and revocation, never an exportable client API key. Existing device logins remain valid; older logins without a device identity require new consent. Quitting preserves sign-in. Signing out clears the active login after the Host stops; the protected dormant device identity cannot sign in by itself. The corresponding gateway must be enabled before connecting.

The local browser receipt follows the browser color scheme and removes the query immediately. It reports success only after the client confirms the account, loads a usable catalog and saves the grant. It attempts to close a new success tab; existing history, expanded help and non-success outcomes keep the tab open. Use Alt + Tab to return to the app.

Browser-authorized sessions can start from a cached catalog. While the window is visible, they check the allowed directory about every five minutes and catch up when shown again. Background failures retain the previous list without opening a login prompt; the gateway still enforces current permissions. Manually entered API keys are not polled. Auto labels the standard Gemini Ultra route with `@ultra`; fixed groups keep the original provider ID. Search for `hydrogen` or `gemini-count` to locate counted routes. Names containing brackets or Chinese characters use a supported JSON protocol, not a native Gemini URL.

Website Claude models use Anthropic Messages (`/v1/messages`) and keep the complete public route ID. An explicit endpoint list without Messages makes that route unavailable rather than switching to OpenAI. If an older conversation used another protocol, reselect the model after refreshing the catalog.

Signing in with a website account on Windows automatically checks in when the workspace opens. Each account can receive 200 points per Beijing calendar day. Each grant lasts 30 days and works only in authorized Windows sessions. See the balance and next expiry in **Settings → General → Prism Dock**. A missing or offline service never blocks the workspace or credits unconfirmed points. Manual keys are excluded.

Anonymous installation statistics are off by default in the same section. With consent, a visible workspace sends a random installation digest, version and platform at most every four hours. No account, key, conversation or file is sent. Turning it off stops reporting. The client retains the digest across upgrades, account switches and consent changes to avoid duplicate counts.

Select **图像** (Images) or **视频** (Video) in the sidebar. Adjust controls below the prompt. The workspace remembers drafts across panels and choices per model, retains supported options after a refresh and discards unsubmitted drafts on exit. Editing reuses the sign-in catalog without contacting the site.

- Images: choose an aspect ratio, pixel size and 1–4 outputs. Supported GPT Image 2 routes also offer custom dimensions and quality. Automatic quality omits `quality`. For example, 1920 × 1088, high quality and three outputs send `size: "1920x1088"`, `quality: "high"` and `n: 3` in a single request.
- Video: choose an aspect ratio, resolution and duration where supported. The three-tier Seedance 2.5 route supports 480p, 720p and 1080p and 4–30 seconds. The fast and Snow routes show a fixed 720p resolution and allow 4–15 and 5–30 seconds respectively.

Supported models accept one pasted, dropped or selected static PNG, JPEG or WebP (up to 16 megapixels and 12 MiB each for the input and processed PNG). The client corrects orientation and strips metadata locally. Review the thumbnail, model, prompt and options in a separate window. Return or press Escape to cancel. Only confirmation submits a billable request.

Search, filter, preview, save and reuse results in the local account library. Reusing settings requires selecting a new reference or explicitly choosing text only. Check a pending video by its original task ID, or follow it every 15 seconds up to ten times while the panel stays open. Partial or uncertain outcomes never trigger automatic resubmission.

Use **Ctrl+Shift+M** in the composer to adjust reasoning. Choices depend on the model and route. Leave the slider unselected or click the selected level again to use the provider default. Drag horizontally even outside the menu. Release to apply or press Escape to cancel. On eligible Astra Responses routes, **Ultra** uses Max and links the session to Team mode after any required confirmation. Delegation depends on the task and available tools. Ultra grants no additional permissions. Full access still requires confirmation. Manual Team changes take precedence; leaving Ultra only clears a Team mode that this process can prove it enabled automatically.

For **Persistent**, click ∞ or drag to it, hold for 700 ms and release. The animation previews the change; drag back before release to select a different level. This sends the hosted `clock` tool and `reasoning.experimental.persistent.deadline` set to `24h` without fixed effort. Support and actual duration depend on the route. Extended or parallel work can consume more quota.

The client checks the selected route and the actual media tracks. For a video-capable GPT Responses model such as GPT-6.3 Astra or its @sale route, attach the video, send the message and choose **Read locally on demand**. **Cancel** is the default and stops the entire message. The same choices apply to manual API keys and browser authorization.

The original stays on this computer. The first request includes a temporary video ID and the client video reader. The model can request metadata, frames or audio for specific intervals. Frames keep the source or crop dimensions unless the model requests a size. The same frame and pixel limits apply. The client reports when the model requests no frames or audio, including metadata-only replies. Reattach the video to request another read in a later turn. Older uploaded references are not reused.

An unsupported route, failed confirmation or invalid read stops the request. The client never switches GPT video to Files, an inline video or a text-only substitute. Separate audio attachments keep their normal handling. Native Gemini still accepts eligible inline media or file references. Reattach expired Gemini references to approve another upload.

Type `/`, choose **Context window**, enter a value such as `128k` or `128000` in the composer and press Enter or click Send. You can also type `/context 128k` directly. The command runs locally without opening a dialog or calling a model. Invalid or out-of-range values stay in the composer for correction. A successful command replaces the current route’s window and sets the default for new chats on this device and account. Smaller routes cap it without changing the saved value. Use `/context max` to restore automatic maximums. Explicit windows on other routes and separate input/output preferences are preserved.

Use **Context and output** in the model menu for per-route overrides and an estimate of current usage when available. Empty fields follow the account default or the corresponding route maximum. Resetting a route does not clear the account default. The client reads limits from its existing model directory and labels missing fields as built-in references, estimates from the window, or client safeguards.

Input and output share the window. Each automatic request accounts for the estimated prompt, including history and tools, before allocating output. A smaller explicit request remains smaller. Manual input and output reservations must fit together. Provider tokenization, reasoning and segment limits can still shorten a reply. A truncated turn is not a completed task and does not trigger automatic continuation.

Text requests use the original DSH adapter and recovery events through an authenticated, single-attempt API relay. Prism Dock routes inherit the official normal retry policy: up to five automatic retries for eligible transient model errors, with the original backoff and cancellation behavior. The SDK and relay do not add another retry layer. The client does not persist text-operation receipts, cache model responses or block later requests after a connection failure. Legacy text receipts are left untouched and ignored. DSH context compaction and image-budget recovery remain available.

Audio and video appear once in the attachment list. You can remove them before sending. If a transient media failure occurs with a new attachment, the client stops without retrying automatically.

For Gemini Files, chat shows the cause of an upload failure and the HTTP error status, if received. An unsupported route, no available channel and a service failure have different messages. A 503 alone does not mean the model lacks video support. Uploads are never retried automatically, even on a 429 or 503 with a Retry-After header. If the site could not save read access, the file may already be there. Do not upload it again. Canceling or losing the connection before a response does not supply a gateway status.

**Legacy MyArtHub conversation image tool.** The following card, batch and approval rules describe the original conversation integration, not the Prism Dock sidebar panels or an entitlement on this site.

Image cards show stage, duration and results inside their conversation. Each image can be sent to Video or Canvas or saved with the system Save As dialog, initially in Downloads. A completed reply with successful image results also has a download icon beside its other reply actions, without expanding the tool process; multiple images open a selection menu. Each reply selects only its own turn's images, including after reloading the conversation. Saving preserves the server's original PNG, JPEG or WebP bytes and matching file extension. Pending, cancelled, successful and failed saves appear beside the action used; saving does not generate an image or use a fee approval.

The image tool supports text-only generation, reference-guided generation and editing. Every output uses an independent concurrent `n: 1` request, with up to ten outputs collected in one card. Larger requests produce ten with a limit notice. The default is one image, or two when multiple images are requested without a count. Use either legacy single-image parameters or ordered `items`, with per-item prompts, models, dimensions, references and masks. `requestedCount` can retain the user's original count for the limit notice. Its ordered `references` list accepts up to ten images, mixing generated assets from this conversation with real user attachments. Each reference can name its purpose. For editing, the first reference is the source image and later references can guide appearance, clothing or background. An optional independent `mask` selector enables local editing and must match the first reference's actual dimensions. Earlier attachments can be selected by `messageId` or by one-based `messageIndex` among retained real user image messages, with `imageIndex` selecting an image within that message. Legacy single-image selectors remain supported. User attachments are uploaded sequentially into the signed-in account on the current MyArtHub site. Model-provided URLs, local paths and image bytes cannot select a source. Images removed by conversation compaction must be attached again; attachment normalization may reduce the source resolution.

Responses tool requests explicitly use `strict: false` so optional image selectors remain optional. Each call can select an officially configured image `model`, pixel dimensions or aspect ratio in `size`, an optional `resolution` tier of `1k`, `2k` or `4k`, and the selected model's `quality`. Omitted model, size and quality use official defaults; resolution-only requests do not force a conflicting pixel size. Server authorization, supported dimensions and pricing remain authoritative. Server-normalized quote parameters are persisted and submitted unchanged, including any resolution default added to an aspect-ratio request. Missing or malformed quoted parameters stop the batch before dispatch.

The first hundred images each day need no fee confirmation on the same device and account. Usage is shared across conversations, models and application restarts, resetting at midnight Asia/Shanghai; devices remain independent. Each later native approval adds a hundred images; normal charges still apply. A batch crossing the remaining allowance requires whole-batch approval before any generation submission, and rejection submits none. Successful images and active or unknown reservations count toward usage; confirmed failures and unsubmitted requests release reservations. When migrated same-day usage already exceeds a hundred, the first approval adds a hundred above effective usage; the next day starts at a hundred. Model output cannot authorize a charge.

The client records an operation identifier before submission and restores historical images through account-owned receipts. If an upload or task result is uncertain, it queries the original receipt or operation without uploading or submitting again. Unknown attempted requests retain their daily reservations. Batches bind to the original human message and fixed child operation identifiers, so retries only query original operations. A shared twenty-five-minute deadline stops unsubmitted work and retains records for dispatched operations with unknown results. Reading a damaged receipt does not submit a replacement task; the card's Check original task action only queries the existing operation.

New images guided by a reference use `generate` with actual image selectors in `references`. If the user explicitly asks to draw from the sole image attached to the current message and the tool misses the selector, the desktop can use that attachment for a single output. Historical images, ambiguous attachments and batches require explicit selectors.

Reference uploads use the remaining shared image-execution budget, bounded to twenty-five minutes; login exchange and original-upload receipt reads retain a thirty-second limit. Cancellation still stops the active upload.

**Prism Dock desktop integration.** The sidebar panels do not require browser tickets. The trusted workspace receives named native actions and account projections, never the desktop credential.

The official desktop main, preload and Host own the workspace, stable `dsh-app://app` origin, external links, native file paths and directory picker, sidebar browser guests, shortcuts, menus, microphone policy, tray, recovery and shutdown. Prism Dock supplies a separate sign-in window and account-scoped persistent browser session. Account directories and credentials keep their existing locations. Sign-out uses the official guarded restart and changes credentials only after the old Host stops cleanly; cancellation leaves them unchanged.

<a id="build-and-verify"></a>
## Build and verify

Start from a prepared workspace with the locked dependencies and the matching DSH artifacts. For a fresh checkout, follow [development setup](../../docs/development.md) and build the kernel first. From the Harness root, build the product entry, combined preload and plugin:

```powershell
node apps/myarthub-desktop/scripts/build.mjs
node --test apps/myarthub-desktop/tests/*.test.mjs
```

See [PACKAGING.md](PACKAGING.md) for explicit runtime preparation and the official builder adapter. Preparation uses a new stage, retains failed evidence and verifies the official runtime descriptor. The old cache alone is not a prepared runtime. Builder and app-builder-lib match official 26.17.0; the private extraction/template patch is retired. Packaging requires user approval after a fresh complete upstream-difference inventory. The wrapper supports input checking, directory builds and the official NSIS installer with Prism Dock artwork and roaming-data retention.

`official-shell-proof.mjs <absolute-output-directory>` drives the actual official Electron carrier with Playwright against an isolated local service. First run `build.mjs --fixture`, then set `MYARTHUB_PROOF_ELECTRON`, `DSH_DESKTOP_DSH_DIR`, `DSH_DESKTOP_PRIMARY_RUNTIME_DIR` and `DSH_DESKTOP_PNPM_ENTRY` to the explicit verified inputs. The test creates a separate account profile; no real provider is used. Rebuild without `--fixture` before any distribution. Tests and screenshots are not shipped resources.

The older `ui-release-proof.mjs`, `startup-fault-proof.mjs` and `installed-ui-proof.mjs` scripts describe the retired private shell and are not acceptance evidence for the official carrier. A source-level or unpackaged test is not an installed-client qualification.

<a id="maintain-the-distribution"></a>
## Maintain the distribution
In Windows x64 releases, open **General → Version and updates** to see the installed Prism Dock version or check at any time. Both sign-in modes also check after the workspace opens and on resume, with at least six hours between automatic attempts. Only the public Windows manifest on `download.shenqivip.com` is checked. The client sends no account credentials, device IDs or cookies and ignores upstream update feeds and mandatory policies.

Review the version, size and notes, then confirm the download or choose **Later**. Prism Dock verifies the Ed25519 manifest signature, exact byte count and SHA-256 digest. Under **Installation options**, choose **Show in folder** to locate the unsigned installer. Save your work, quit from the tray and run it manually. Prism Dock never launches the installer or quits for you.

The account menu refreshes the model list from `/v1/models` for the current credential. The server determines access, availability and pricing.
Administrators publish declarative model configuration through the existing desktop configuration page. Users apply a compatible publication from the account menu. The client checks schema, version and checksum and retains a usable local release when an update fails. Server authorization, supply and pricing remain authoritative.

Start every upgrade from the pinned official kernel, desktop main/preload/Host, native integration and builder/installer. Keep Prism Dock accounts and protected credentials, model routing, local usage, media receipts and branding in the product layer, using a plugin or a narrowly typed generic distribution hook. Do not maintain another workspace shell or dependency installer template. Record every upstream patch and refresh the complete difference inventory before packaging, then wait for the user's instruction. See [AGENTS.md](AGENTS.md).

Qualify plugin APIs, three text protocols, local tools, Office, lifecycle and installed UI before changing the source lock. Keep binary release changes separate from model publications. Preserve license notices and previous artifacts. Rollback requires its own login and data-preservation checks.

Upstream Session migrations preserve earlier generation files and write a version-named successor when a migrated session is opened for writing. Older kernels are not guaranteed to read new sessions or their newer generations.

<a id="limitations"></a>
## Limitations

The delivered build-05 installer has a confirmed post-login product defect: its external MyArtHub plugin fails to load shared dependencies, hiding product entries and preventing session creation. Do not redistribute that artifact. The candidate manifest fix passes actual packaged-Host and isolated GUI regressions, including product entries and a local-fixture text completion; this does not make the unchanged installer usable. The blocking-defect report, `07-installer-acceptance.md`, is not included in this checkout.

The [historical implementation log](../../docs/dev-loop-runs/2026-10-19-official-desktop/03-implementation-log.md) covers an earlier installer. It does not qualify this development build. Verify first install, upgrades, uninstall and installed UI in an isolated environment before distribution. Do not replace an existing client during testing. Signing, publication, paid-provider tests, migration of real profiles and macOS acceptance are separate checks.

For the legacy conversation tool only: Image editing requires an edit-capable official model. Each output accepts ten reference images plus one independent mask, and each batch produces at most ten outputs. An in-client mask brush is not provided. Upload a prepared mask through the conversation. Local fixtures verify the desktop workflow, not real provider editing quality.

This distribution builds its private plugin with the desktop app. The upstream public package, source entry and catalog checks do not all cover this layout. Test the actual plugin and sealed runtime separately. Passing the documentation and desktop checks alone does not qualify an installer for distribution.

## Dev Note

None.
