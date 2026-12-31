# MyArtHub R2 Desktop Updates Implementation Plan

English | [中文](2026-11-01-r2-desktop-updates.zh.md)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver an R2-backed in-app update release with a Gitee bridge for 0.1.10.

**Architecture:** Keep the pinned updater and installer. New packages use the R2 generic feed; identical absolute-URL metadata serves both that feed and the old Gitee feed.

**Tech Stack:** Electron 44.7.0, electron-updater 6.8.9, electron-builder 26.17.0, Node 24.21.0, pnpm 11.28.5, R2 and Gitee.

**Spec:** [Approved design](../specs/2026-11-01-r2-desktop-updates-design.md).

## Global Constraints

- Product version 0.1.11; kernel and complete existing source patch chain remain pinned.
- Production build inputs must be clean, published, merged `origin/main`.
- Preserve account/profile data, separate download/restart approval and graceful task shutdown.
- Upload and anonymously hash-verify immutable artifacts before mutable feed promotion.
- No credentials in Git, no host-user installation, no paid model calls or backend changes.

## Review Focus

- Legacy absolute R2 URLs must resolve without being rebased onto Gitee.
- A version, path, filename, scheme or origin mismatch must reject metadata generation.
- Both installed updater configuration and packaging summaries must use R2/latest.
- User cancellation, hash mismatch and missing assets must prevent installation/promotion.
- A partially uploaded release must not become visible through either stable feed.

### Task 1: Configure and describe the R2 release

**Files:** `apps/myarthub-desktop/src/client-update-config.mjs`, `package.json`, `scripts/prepare-client-update.mjs`, legacy `scripts/prepare-gitee-update.mjs`, `tests/client-update.test.mjs`, `tests/packaging.test.mjs`, `tests/prepare-official-runtime.test.mjs`, owning README/UPDATES/PACKAGING documentation and builder JSDoc.

**Interfaces:** `createClientUpdateManifest({ version, installer, downloadUrl, now })` returns YAML with the actual size and base64 SHA512. The legacy generator export/CLI remains available. R2 artifact URLs must belong to the release version; legacy MyArtHub Gitee release URLs remain supported.

- [ ] Add tests for R2 metadata, old/new generic-provider URL resolution, rejected URLs and the 0.1.11 R2 builder configuration; run focused tests and observe expected failures.
- [ ] Implement the smallest configuration/generator/version changes and update owning documentation.
- [ ] Run focused tests, desktop tests, relevant upstream updater/coordinator/schedule/shutdown tests, change-scope and required documentation checks. Expected: relevant behavior checks pass; report unrelated pre-existing documentation failures explicitly.
- [ ] Review the complete diff; commit, publish the feature branch, fast-forward main and verify remote main equals the reviewed commit.

### Task 2: Build and qualify the published release

**Interfaces:** Consume the exact published main commit; produce installer, blockmap, release manifest, checksums, sealed runtime and qualification evidence.

- [ ] Create a fresh clean release checkout; install locked dependencies, refresh the complete upstream difference inventory and run production build/product build. Expected: published source/tree remain clean and all production build gates pass.
- [ ] Assemble fresh locked runtime inputs and production closure, seal them and package with official hooks into a new output directory.
- [ ] Qualify actual packaged Host/GUI, updater metadata resolution and verified downloads for old/new feeds, separate confirmation/restart handoff, and full extracted installer equality. Expected: no paid calls or user-data access; hash mismatch/cancellation block progress.
- [ ] Generate one sanitized release manifest binding source/tree/native tree/source-lock, runtime and artifact hashes; record unsigned and installation-test limits.

### Task 3: Publish artifacts and both stable feeds

**Interfaces:** Consume only qualified artifacts. Publish R2 versioned installer/blockmap/manifest/checksums, then the R2 `updates/win-x64/latest.yml` and Gitee `updates:win-x64/latest.yml` bridge.

- [ ] Upload immutable artifacts, anonymously download and verify all hashes. Expected: every object equals the qualified local artifact.
- [ ] Promote the R2 feed with no-cache metadata, then publish the identical Gitee bridge without replacing main history. Preserve existing branch content if the branch exists.
- [ ] Verify both anonymous feeds parse, advertise 0.1.11 and resolve the verified R2 installer. Delete any temporary upload Worker and verify absence.
- [ ] Record final source/artifact/feed verification and report actual limitations and download URLs.
