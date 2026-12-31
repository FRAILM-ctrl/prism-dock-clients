# Implementation Log

English | [中文](03-implementation-log.zh.md)

## Baseline
The existing candidate used a private workspace window, preload and Host fork. Earlier retry and image recovery results apply to that candidate, not automatically to the official-shell migration.

## Official Carrier
The product entry calls `runDesktop`; the official main owns the workspace, native bridges, stable origin, browser guests, menus, tray, recovery and Host lifecycle. Generic hooks select the product identity, account paths/session, preload and lifecycle services. The official entry remains independent of the distribution. Account authentication exchanges the Host ticket through Node fetch because Electron Session.fetch rejects manual redirects; the welcome connection uses only the account Session.

Host product events are claimed synchronously before readiness. Current-child replies remain available during stopping so cancellation clears the Host's 27-minute RPC timers; disconnected and stale children cannot reply. Unknown messages retain the official rejection behavior. Restart coordinates admission, product drain and clean Host exit before running the credential commit.

## Product Integration
The former private main is reduced to identity and lifecycle attachment, with business functions moved to `services.mjs`. Profile preparation preserves account SHA256 paths, third-party plugins, bundle order, individual provider/default selections and raw user YAML. Legacy-owned configuration is migrated into the product bundle only after an exclusive original-byte backup. Unconvertible configuration fails without replacing it. Default-model activation uses Cordis Service.init and waits for native initialization.

Combined preload imports the official preload and adds named product actions only to the trusted main frame. A separate exact-file login preload exposes no workspace/image API. Login has a main-process concurrency lock and validates its owning window after network and persistence. Product work is tracked and drained after cancellation, including recovery receipt writes and native Save dialogs. Lifecycle commands do not wait for themselves. Save dialogs cannot be aborted by a fabricated signal; stopping waits for the real result and then prevents a stale write.

## Packaging Adapter
The product composes official electron-builder/app-builder-lib 26.17.0. The official factory accepts an explicit policy omission while ordinary official configuration keeps its requirement. Product versions do not rewrite kernel versions. Update publication and official policy metadata are disabled. Prepared inputs and output paths are explicit; an existing stage/output is refused.

Runtime preparation copies to a new stage, excludes the cached product plugin, refreshes the current plugin, prepares official manifests/CLI and writes/verifies the official runtime descriptor. The generated CLI uses MyArtHub executable/PATH ownership. Old private copy/resource and NSIS template hooks refuse execution. NSIS is blocked until official installer branding is qualified. No directory package or installer was built during source qualification; the later authorized directory package is recorded in the historical `06-package-report.md` (not included in this source checkout).

## Final Verification
- Product full Node suite after the handover correction: 223 passed, 0 failed, 0 skipped.
- Official carrier final selection: 6 files / 207 tests passed independently (`host-process`, `main-startup`, `welcome-startup`, `preload-app`, `web-document`, `backend-controller`). The earlier 198-test selection is not the final count.
- Official packaging: 2 files / 9 tests passed independently with 15-second timeout. An earlier run under concurrent full-runtime copying exceeded the default 5-second budget for one fixture; it was not counted as passing.
- `node node_modules/typescript/bin/tsc -b apps/desktop/tsconfig.json`: exit 0.
- `node --import tsx/esm scripts/build.ts --scope check`: both Host and Client aggregate checks passed.
- Final non-fixture product build after GUI validation: exit 0. A direct output assertion confirms the production origin `https://myarthub.top` is present and the fixed fixture origin `127.0.0.1:43995` is absent.
- A new stage at `apps/myarthub-desktop/.desktop-build/official-rc2-20261019-01` was prepared and verified: kernel rc.2, 314 shared packages. This is integrity evidence, not complete executable smoke.
- Final full upstream Git-tree audit: 16,297 paths, 11 existing files materially changed; official 366 lock importers unchanged, MyArtHub importer matches its manifest, no file changed during reading. JSON evidence is `.data/upstream-differences-rc2.json`.
- Actual prepared-stage packaging input check: exit 0, product 0.1.9 / kernel 0.2.1-rc.2 / builder 26.17.0, `packaged:false`. No directory package, installer or output directory was created.

## GUI Investigation
Browser plugin is not available; existing Playwright 1.61.1 is used without installing dependencies. Its custom executable path requires explicit Electron loader injection; Windows application paths must not have a trailing backslash in the shell-quoted arguments. Initial failures are retained outside the repository in the visualization directory. Independent launch with the loader reached the real login form in 1616 ms.

The first complete login revealed that destroying the only login window before creating the official workspace triggers Electron's default all-windows-closed exit. The login window now remains alive until the official `onWindow` hook creates its replacement. The real-Electron regression passes in the final full product suite.

Final run `official-shell-20261019-06` exits 0. It verifies protected login, account-scoped Session, `dsh-app://app`, the native file-path and directory bridges, external-link dispatch, an actual isolated browser guest without Node/product APIs, local Responses completion, OS window title MyArtHub, sandbox and desktop/compact screenshots. The directory chooser and OS external launch are stubbed at their Electron API calls; this does not qualify manual OS dialogs or a real browser launch. The two local model calls include the conversation/title work; they are not paid-provider evidence.

The original GUI title assertion incorrectly expected a fixed DeepSeek title, although the official document follows the conversation title. It now checks the conversation document title and the independent native MyArtHub window title. Screenshots wait for completion before capture. Both images have meaningful content without an error overlay or incoherent overlap.

One main-process error log remains: the official mandatory-update preload requests `dsh-desktop:mandatory-status` when no policy handler is configured. Its rejection is explicitly handled in the official preload. The raw log and explanation are retained in `proof.json`; unexpected captured console errors are empty. This is not a claim that all logs are error-free or all official visual branding is replaced.

## Acceptance

The original acceptance reports and HTML summary named below are not included in this source checkout. This log preserves their historical claims; those claims do not replace the missing reports.

The historical `04-acceptance-report.md` assigns PASS_WITH_NOTES to the Windows source candidate, and the historical `06-package-report.md` (not included in this source checkout) records the later authorized unsigned directory/ZIP artifacts and their isolated checks. The `05-pr-summary.html` review summary links the evidence and release limitations. NSIS branding, independent binary updates and the remaining end-to-end/platform/install checks are not waived. The product maintenance instructions require this same upstream-first method and a refreshed complete difference inventory before each packaging request.

## Scope
No website source, real account profile, paid provider, installed client, signing, Git commit/push or published artifact was changed. Existing user modifications and previous artifacts remain intact.

## Later Installer Adaptation
The user subsequently authorized completing the official NSIS adaptation and acceptance. MyArtHub artwork/name and roaming-data retention now compose the upstream installer; the ordinary official defaults remain. Real builds exposed and corrected two integration issues: `npmRebuild:false` skips `beforeBuild`, and isolated release settings omit Windows toolchain environment. The third fresh-output build reached the toolchain discovery and stopped because Visual Studio C++ Build Tools are absent (`vswhere` returns no instances).

The user then authorized installing the missing C++ toolchain and Windows SDK. Installation exited 0, native helper/regressions compiled, and build 05 produced the unsigned NSIS EXE. Actual embedded resource checks, archive integrity, 9,760-file byte comparison, 46,215-file official runtime verification, native checks and isolated login passed. Focused product 16 and official installer 15 tests were rerun and passed. The earlier full product suite had 225 passing tests. Build 04's nonreproduced copy error is retained. No installation/upgrade/uninstall evidence is claimed; the historical `07-installer-acceptance.md` (not included in this source checkout) records the artifact and isolated-Windows requirement.
