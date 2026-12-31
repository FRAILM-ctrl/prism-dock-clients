# Download Homepage Implementation Plan

English | [中文](2026-11-02-download-homepage.zh.md)

> **For agentic workers:** Use superpowers:executing-plans to implement this single scoped task.

**Goal:** Make the existing download domain show the latest release and a working download button.

**Architecture:** Root/index Worker pages render the existing R2 stable feed. A domain wildcard covers query parameters; explicit no-script exclusions keep installer and updater traffic on R2.

**Tech Stack:** Worker ESM, existing YAML and esbuild dependencies, node:test, HTML/CSS.

**Spec:** ../specs/2026-11-02-download-homepage-design.md

## Global Constraints

Publish source before building the production Worker. Preserve existing downloads, updater feeds, desktop payload and user data. No new credentials in Git. Use only the existing download bucket; create and verify R2 route exclusions before enabling the homepage wildcard route.

## Review Focus

Verify metadata promotion changes the rendered version; reject missing metadata, malformed YAML and a mismatched or foreign installer; return correct HEAD and 405 responses; ensure R2 bypass routes protect installer/update paths; verify mobile layout and the actual public link, including query parameters.

## Task 1: Homepage and publication

Files: create `apps/myarthub-desktop/download-site/worker.mjs`, `wrangler.jsonc`, `build.mjs`; add `tests/download-homepage.test.mjs`; update `UPDATES.md`.

Interface: Worker `fetch(request, {DOWNLOADS})` reads `updates/win-x64/latest.yml`; build emits a bundled Worker plus SHA256 manifest into an ignored output directory.

- [ ] Write focused tests for a real stable YAML fixture, changed version, invalid/missing feed, safe installer URLs, HEAD/methods and exact routing; observe failure before implementation.
- [ ] Implement homepage, route configuration, build and owning documentation; run the tests and inspect a local browser preview.
- [ ] Obtain one fresh whole-branch review, resolve significant findings, then publish the source normally to Gitee main.
- [ ] Build from clean published main, deploy Worker and exact routes, verify deployed bundle hash and public responses, preserve deployment evidence.
