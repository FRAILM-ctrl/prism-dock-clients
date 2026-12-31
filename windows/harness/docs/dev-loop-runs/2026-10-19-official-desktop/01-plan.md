# Official Desktop Implementation Plan

English | [中文](01-plan.zh.md)

**Goal:** Restore official desktop behavior while retaining product-owned extensions.

**Architecture:** A distribution adapter starts the official `runDesktop` entry. Generic hooks select account paths/session, compose preload, prepare profile/services and handle private Host IPC; no MyArtHub business branches enter the shell. Packaging composes the upstream builder rather than patching dependency templates.

**Spec:** [requirements](00-requirements.md).

## Global Constraints
No paid requests, bulk deletion, installation, publishing, commits, pushes, or website edits. Existing account directories and uncertain-image query-only recovery are preserved.

## Tasks
- [x] Official adapter: add explicit shell entry and typed hooks; test Host IPC before readiness, rejection of unknown messages and stale sends. Owner: `official_desktop_diff`; files: `apps/desktop/src/{main,entry,distribution,host-process}.ts`, `tsdown.config.ts`, focused tests and README.
- [x] Product services: remove workspace/Host lifecycle from the MyArtHub entry; compose official preload; prepare the existing account profile and exact legacy-owned patch migration. Owner: main agent; files: `apps/myarthub-desktop/src`, `scripts/build.mjs`, profile/account/preload tests, `packages/myarthub/client/cordis.patch.yml`. The final real-window handover and full product suite pass.
- [x] Packaging: compose official factory, verified runtime descriptor and product metadata; explicitly disable official updates and retire the private NSIS macro. Owner: `rc2_compatibility`; files: MyArtHub packaging script/config/tests and the narrow upstream factory option. NSIS is explicitly refused until branding is qualified.
- [x] Integration: run `node --test apps/myarthub-desktop/tests/*.test.mjs`, focused upstream tests, `node node_modules/typescript/bin/tsc -b apps/desktop/tsconfig.json`, distribution build and build check. Use a new isolated Electron profile and local fixture for the official carrier; do not reuse old-shell acceptance as new evidence. Final results: 223 product tests, 207 shell tests, 9 packaging tests, actual GUI proof and production build pass.
- [x] Maintenance: upstream-first instructions, paired README and source lock are updated. Final evidence, scoped acceptance and release limitations are recorded in the historical `04-acceptance-report.md` (not included in this source checkout); packaging still requires a separate user instruction.

## Shared Interfaces
`runDesktop(distribution?: DesktopDistribution): void` preserves ordinary official startup without an adapter. The adapter supplies `home`, `partition`, `settingsDirectory`, `preload`, `protocol`, `externalIdentity`, profile/Host preparation, a synchronous private-message claim callback, Host-stopping cleanup, and `onWindow(window,{restart(commit):Promise<boolean>})`. Official restart confirms tasks, stops admission and awaits clean teardown before invoking `commit`; cancellation leaves credentials unchanged.

## Risk Review
Private IPC must be ready before Host readiness because plugin activation waits for native initialization. Stable application origin requires account-scoped Electron sessions and preference paths. Product profile rows belong in the bundle, not an overwritten user patch. Upstream recovery must restore the mandatory product bundle. Product version and runtime version remain distinct. A missing official runtime descriptor must fail packaging.

## Plan Approval
The user has approved the architecture and implementation. Parallel workers have disjoint ownership; the main agent integrates and verifies. No repeated architecture approval is requested.
