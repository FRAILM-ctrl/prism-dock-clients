# MyArtHub R2 desktop updates

English | [中文](2026-11-01-r2-desktop-updates-design.zh.md)

Reference: the user-approved update design and release acceptance.

The user selected in-app downloads with a separate restart confirmation, R2 distribution, and an upgrade path for existing MyArtHub 0.1.10 installations. Reuse the pinned official Electron updater, NSIS installer, task shutdown coordinator and MyArtHub identity. Do not change profiles, credentials, Session data, mandatory policy or backend services.

New installations use the generic stable feed at `https://download.myarthub.top/updates/win-x64/`. Publish version 0.1.11. Installers and blockmaps use immutable `releases/<version>/<commit>/` paths. Both the R2 stable feed and the legacy Gitee `updates` branch contain metadata pointing to the same absolute R2 installer URL, size and SHA512. The legacy client continues reading its installed Gitee feed and migrates through the new installer.

Preserve manual and background checks, explicit download, integrity verification, separate restart confirmation and graceful task shutdown. Installers precede feed promotion: publish clean merged Gitee main source, rebuild clean source, qualify the package and update flow, upload versioned artifacts, verify anonymous full-download hashes, then publish the R2 stable feed and legacy Gitee bridge. A failed verification blocks feed promotion. Keep the previous versioned artifacts and do not replace a running user installation.

Only public download URLs belong in the client and metadata. Cloudflare credentials remain outside Git. Windows signing is not configured; record that limitation and do not access signing hardware. Actual first-install, upgrade and uninstall execution requires an isolated Windows environment; distinguish download/restart-handoff evidence from installation evidence.

## Approaches

The selected approach reuses the existing updater and moves distribution to R2 with a legacy Gitee bridge. A browser-only download notice would omit the requested in-app flow. A separate update API adds server ownership without a present rollout or targeting requirement.
