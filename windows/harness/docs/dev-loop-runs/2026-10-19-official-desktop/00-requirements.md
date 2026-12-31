# Official Desktop Requirements

English | [中文](00-requirements.zh.md)

## Goal
Use the upstream DSH desktop shell and packaging implementation, retaining only MyArtHub account, model relay, image billing/receipts, and branding extensions. Apply this rule to subsequent upgrades.

## Non-goals
No website changes, paid model calls, installation over an existing client, publishing, Git commits or pushes, or bulk deletion.

## User-visible Behavior
The official desktop owns local file paths, external links, embedded browser guests, keyboard, menus, native permissions, tools, shutdown and recovery. MyArtHub sign-in and image uncertainty recovery remain available. Text routes inherit upstream retries.

## Acceptance Criteria
1. The MyArtHub entry runs the official shell instead of owning a workspace window or Host process.
2. Account history and receipts retain their existing paths; browser and native preferences are account-scoped.
3. Product IPC is restricted to owned main frames and owned Host processes, including initialization before Host readiness.
4. Restart/sign-out uses upstream confirmation and confirmed Host teardown before changing credentials.
5. Packaging composes the official builder and installer, with an independent product version and no official binary update feed.
6. Focused tests, build checks and isolated Electron checks report actual results and gaps.
7. Maintenance rules require upstream-first updates and an explicit difference inventory before packaging.

## Constraints
The source archive is isolated under `.data`; it has no independent Git repository. Upstream baseline is `dsh-v0.2.1-rc.2`. The enclosing website worktree has unrelated user changes and is not the edit target. User authorization covers migration, not release or installation.

## Assumptions
A process remains bound to one account. Account switching relaunches after clean shutdown. A MyArtHub binary update feed remains disabled until separately configured.

## Open Questions
None blocking implementation. Real paid-provider, macOS and full historical-profile write migration acceptance require separate environments or authorization.

## Source Request
User approved migrating to the official desktop shell/build chain and using this principle for every subsequent update.

## Repo Context
Enclosing branch: `codex/newfront`; base: `1fde3e9961d1619ca728f7d7532d210483c3672d`. Existing website edits remain untouched. The pre-migration inventory is `../../../../myarthub-dsh-rc2-differences-20261019.md`.
