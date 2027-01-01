# Prism Dock Windows source

This directory is an independent pnpm workspace, not part of the website workspace in the parent directory.

Reproducible desktop builds retain full source pins in `apps/myarthub-desktop/source-lock.json` (`commit`) and `apps/myarthub-desktop/upstream-differences.json` (`upstream.commit`, `previousProductCommit`). Only these parsed JSON string values are exempt from the repository reference check; other fields, abbreviated pins and organization URLs remain checked.

- Product entry: [apps/myarthub-desktop](apps/myarthub-desktop/README.zh.md), the Prism Dock development tree after Windows 0.3.5. The historical MyArtHub package names are unchanged.
- Official base: `deepseek-ai/deepseek-harness`, DSH 0.4.1-alpha.1; exact source pin: [source-lock.json](apps/myarthub-desktop/source-lock.json).
- Preview upgrade: [0.1.13-beta.1](apps/myarthub-desktop/UPGRADE-0.1.13-beta.1.md); complete current delta: [upstream-differences.json](apps/myarthub-desktop/upstream-differences.json).
- Product plugin: [packages/myarthub/client](packages/myarthub/client/README.md). Shared Host capabilities remain peer dependencies.
- [Packaging history](apps/myarthub-desktop/PACKAGING.md) and legacy MyArtHub release instructions are not the Prism Dock update channel. Use only verified Prism Dock assets and the signed Prism Dock manifest for a separately authorized release.
- Historical artifact acceptance: `07-installer-acceptance.md`, including the replacement pluginfix1 section, is not included in this checkout. The [implementation log](docs/dev-loop-runs/2026-10-19-official-desktop/03-implementation-log.md#acceptance) summarizes the history without replacing the missing reports. Earlier build-05 evidence does not qualify that failed artifact.

The repository includes official source, the product extension, desktop integration and installer adaptations, tests, licenses and the pnpm lockfile. The official snapshot explanation missing from the temporary preparation workspace is retained from the pinned upstream commit. Windows checkouts preserve upstream symbolic-link records in Git.

Install dependencies and run source builds from this directory using the pinned toolchain in `package.json`. Product builds use `node apps/myarthub-desktop/scripts/build.mjs` after the official build prerequisites documented in the workspace README. Packaging additionally needs newly prepared, sealed runtime inputs and explicit user approval. Existing local `.data` caches are not source dependencies or qualified release inputs.

Installers, packaged runtimes, dependency directories, generated `lib`, account files, credentials and local proof output are not included. Absolute paths and ignored `.data` links in the historical acceptance records refer to the original verification machine, not portable repository assets. Source import and focused source tests do not establish a new build, installation, upgrade, uninstall or deployment qualification.
