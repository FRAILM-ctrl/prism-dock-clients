# Prism Dock Windows packaging

Prism Dock 0.3.8 keeps the identity in src/product-identity.mjs. Its unsigned Windows x64 installer uses a separate, signed update manifest and requires user confirmation. See [the desktop guide](README.md). The MyArtHub identifiers and feed URLs below are historical and must not be used to publish Prism Dock.

## MyArtHub packaging history

The distribution uses the official Desktop electron-builder 26.17.0 factory, ASAR verification, directory-installer and NSIS hooks. The product include supplies only MyArtHub artwork locations and the user-data retention setting. It does not maintain a private copy of the installer template. The old `electron-builder.json` and direct-extraction generator are retired. `copy-host-runtime.cjs` and `finish-win-resources.mjs` explicitly refuse execution.

## Release Identity

Read the product version from this application's `package.json` and the kernel version from `source-lock.json`. The prepared runtime descriptor and the dsh/private Host packages retain the kernel version. The 0.3.2 candidate uses Node 24.22.3 and pnpm 11.28.5 for its build and bundled primary runtime.

This entry produces unsigned internal NSIS installers or unpacked applications. Automatic publication and official mandatory-update policy are disabled. Stable releases retain app ID `top.myarthub.desktop`, name/profile `MyArtHub`, protocol `myarthub`, package `@myarthub/desktop` and cache `@myarthubdesktop-updater`. Its feed is `/updates/win-x64/`, channel `latest`. The earlier Preview remains independent; do not write stable metadata for a beta. The updater compares the stable product version, independently of the prerelease kernel version. Upstream release environment variables, service origins, signing fields, and build-version overrides do not configure this distribution. See [UPDATES.md](UPDATES.md) for the metadata helper, R2 publication and the Gitee compatibility feed for 0.1.10 clients. Live install and upgrade acceptance remains separate.

## Prepared Inputs

Download the pinned LGPL shared archive identified in media-lock.json. Run `node apps/myarthub-desktop/scripts/prepare-media.mjs <archive.zip>` before packaging. Keep the DLLs, license and archive source record with the executable. Rebuild the host library and desktop plugin together when changing file projection.

Preparation and packaging are separate. No preparation script is invoked automatically, and existing caches do not become qualified inputs merely by being present.

Follow the [beta preparation commands](UPGRADE-0.1.13-beta.1.md#build-inputs) to build current artifacts, pack the official tarball set and install its required dependency/peer closure. `prepare-runtime-closure.mjs` delegates metadata, patch decisions and core lock verification to the pinned official implementation. It uses Electron in Node mode and the prepared pnpm; outputs must be new directories.

After building the current MyArtHub plugin, prepare that explicit closure and external payload into a new stage:

```powershell
node apps/myarthub-desktop/scripts/prepare-official-runtime.mjs --source <absolute-closure-cache> --external-source <absolute-external-payload> --stage <absolute-new-stage-inside-myarthub-desktop>
```

Create the stage's parent directory before running the script. The script writes `<stage>/dsh` and `<stage>/runtime` to a fresh stage. It checks required dependencies and non-optional peers within the supplied closure, checks every `@deepseek-ai/dsh*` package against the source lock, and checks the private Host and target Office entry points. It copies the built MyArtHub plugin's manifest, patch and `lib` from `packages/myarthub/client` or the source directory supplied with `--plugin`.

The script uses the official runtime-file omissions, manifest transformer, descriptor writer and inventory verifier. Independent packages such as Cordis and LibreOffice retain their own versions. It copies official node launchers, invokes `prepareDesktopCli`, and adds the official command-management worker and PowerShell script. Only the generated Windows launcher's executable name and PATH-ownership namespace are adapted for MyArtHub; upstream files are unchanged. A sealed inventory records the copied bytes; it does not independently authenticate the source cache or verify executable behavior.

Supply all four absolute paths through the environment or the matching CLI options:

| Environment | Option | Input |
| --- | --- | --- |
| `MYARTHUB_DESKTOP_RUNTIME_DIR` | `--runtime` | Newly prepared, sealed dsh directory inside `apps/myarthub-desktop` |
| `MYARTHUB_DESKTOP_EXTERNAL_RUNTIME_DIR` | `--external-runtime` | Complete external `runtime` directory |
| `MYARTHUB_DESKTOP_ELECTRON_DIR` | `--electron` | Prepared Windows x64 Electron distribution |
| `MYARTHUB_DESKTOP_OUTPUT_DIR` | `--out` | Output directory that does not yet exist, under an existing parent |

The dsh directory must carry the official `desktop-runtime.json`, including the locked kernel release, platform, architecture, shared-package metadata and final-file inventory. The official verifier checks it before configuration reaches electron-builder. Include both private Host entries, `lib/index.js` and `lib/cli.js`. Place prepared runtime sources inside this application directory so the official ASAR hook can use them in place.

The external runtime must include `versions.json`, `bin/node.cmd`, `cli/bin/dsh.cmd`, `cli/command-manager.js`, `cli/command-path.ps1`, and `primary-runtime/runtime.json` with its Node, pnpm and Python entries. Product identity and platform metadata are checked. These metadata and existence checks do not establish executable behavior or payload-byte integrity; runtime and Office execution checks remain separate.

Use the official Windows x64 Electron preparation for this kernel. Keep the adjacent `<electron-directory>.focus.json` with that exact distribution. The builder pairs its platform, Electron version, focus revision and executable SHA-256 with the input. This receipt detects a stale or mixed stage; it is not a vendor signature. The sealed DSH must also contain the Windows sharp module and its DLLs for Studio. Verify native loading separately in the release candidate.

The wrapper creates no stage and removes no directory. It refuses an existing output or output beneath a prepared input. It does not invoke `package-target`, `prepare-runtime`, `prepare-dsh`, or their recursive cleanup paths. Select a new stage and retain failed evidence; cleanup needs its own explicit authorization.

## Application Layout

Build the product before packaging. The product entry is `lib/main.mjs`, bundling the official `runDesktop` implementation and its Node dependencies; only Electron and Node builtins remain external. Root `node_modules` is excluded from the application archive.

The product's `lib` also contains `preload.cjs`, `login-preload.cjs`, `index.html`, the official `preload-{app,mandatory,platform-account,update-dialog,welcome}.cjs`, and `welcome/` assets. The upstream `renderer/` is mapped to the archive's `renderer/` by an absolute FileSet. The sealed runtime maps to `app.asar/dsh`, with native files handled by the official unpack hooks.

The external runtime maps to `resources/runtime`. The MyArtHub plugin's `package.json`, `cordis.patch.yml` and built `lib/` map to the real directory `resources/myarthub-plugin`; plugin installation/linking belongs to the product startup integration. MyArtHub icons, official-model snapshot, source lock and upstream license are separate resources. The official installer presentation is retained; its resource preparation script renders MyArtHub's existing bitmap icon and name into light/dark and high-DPI artwork. Product error messages expand the configured product name.

The linked product plugin declares shared Host capabilities as `peerDependencies`, so the official resolver supplies the same runtime instances. Ordinary dependencies only appeared to work under a development workspace and failed in the installed external directory. Do not add a second Cordis tree, remove the profile link, or change the official resolver to mask that error.

The installer keeps the official current-user-only policy and refuses an existing all-users installation with the same identity. It does not migrate that installation automatically. MyArtHub uninstall preserves both `%APPDATA%\MyArtHub` and the scoped package user-data directory, including accounts, credentials, settings, receipts and historical Session files. The isolated updater download cache is still removed. Data must not be stored in the application installation directory, which is removed on uninstall.

## Checks And Packaging

`node scripts/package-windows.mjs --check` verifies the explicit inputs and prints a JSON summary. It does not build, spawn electron-builder, write a template, or create the output. `--prepare-only` is no longer supported.

Only after packaging is explicitly authorized, invoke the same entry without `--check` for an NSIS installer, or add `--dir` for an unpacked application. The wrapper runs the official installed 26.17.0 CLI with publishing disabled and the BCJ archive filter; it does not rebuild the product. Its child environment removes inherited `CSC_*`, `WIN_CSC_*` and `DSH_DESKTOP_WINDOWS_*` signing settings, including case variants, and disables certificate auto-discovery.

Because `npmRebuild:false` also skips electron-builder's `beforeBuild`, the product's `beforePack` invokes the official resource-preparation hook before the official packing hook. Windows C++ Build Tools are required. Resources are generated inside the fresh output and never reused from an earlier build.

For a maintenance release whose kernel, native modules, renderer, preloads and installer are unchanged, retain those components from the previous published installer after checking its recorded SHA256. Rebuild the affected product files, update the product manifest and executable version through electron-builder's resource API, and package the candidate with the pinned builder's `--prepackaged` option and the same directory-installer adapter and NSIS include. Retained runtime files must satisfy their existing inventory; restore a missing empty file only when its recorded size and hash match. Keep the original installer and record retained components, changed files, source commit and actual package checks in the release evidence. This path does not require compiling unchanged native installer resources.

The package hook checks the sealed runtime again and verifies unpacked PE bytes. Configuration tests are not installer, archive, launch, Office-conversion, signing, update, or installed-upgrade qualification. Do not present a successful `--check` as evidence that an installer was produced or tested.

Run focused behavior checks from the repository root:

```powershell
node --test apps/myarthub-desktop/tests/packaging.test.mjs apps/myarthub-desktop/tests/prepare-official-runtime.test.mjs apps/myarthub-desktop/tests/packaged-runtime.test.mjs
node node_modules/vitest/vitest.mjs run apps/desktop/tests/installer-packaging.spec.ts apps/desktop/tests/packaged-runtime-verification.spec.ts
```

The packaging and preparation tests create small inert metadata fixtures in `.desktop-build` and retain them; no application, installer, payload executable, signing tool, or paid request is run. The retired-hook test checks refusal and zero output writes, not the old resource layout.

Historical helpers `prepare-shipped-runtime.mjs`, `link-proof-runtime.cjs`, `packaged-host-proof.mjs`, `packaged-browser-entry-proof.mjs`, `installed-native-proof.mjs`, and `verify-package-dependencies.mjs` still target the old physical `dsh-runtime` layout. They are not preparation or acceptance gates for this pipeline. Use newly qualified checks for the official `app.asar/dsh` layout; passing historical proofs does not qualify a new package.

For the current layout, run `node apps/myarthub-desktop/scripts/packaged-product-proof.mjs <absolute-packaged-directory>` against the actual extracted or installed bytes. It creates a synthetic profile and copies the external plugin outside the workspace without dependencies, then requires real session creation and the MyArtHub model catalog to succeed. `--plugin-root <absolute-candidate-plugin>` checks a candidate without changing the installation; it does not qualify a newly built artifact. This test uses no customer credentials or paid requests. Host `ready` and a rendered login page are not product acceptance.

`node apps/myarthub-desktop/scripts/packaged-workspace-proof.mjs <absolute-installed-directory> [absolute-candidate-plugin]` checks the actual ASAR main and Host through an isolated, byte-identical EXE copy and Playwright Electron. It requires the existing OpenSSL executable to create a test-only local TLS fixture, keeps the production origin and sandbox, rejects non-loopback traffic, and never reads customer credentials. It checks product entries, browser-ticket initiation, a completed text turn, image-tool registration and the persisted isolated conversation. Browser launches are captured instead of opening a real website, and provider responses are local fixtures. Without a candidate override, the source plugin is used by default; a candidate run is not qualification of the unchanged installed artifact.
