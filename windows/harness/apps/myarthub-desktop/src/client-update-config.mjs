/** Product update metadata is independent of the bundled DSH kernel version. */

/** Reject kernel/prerelease versions in the stable Prism Dock product channel. */
export function assertStableClientVersion(version) {
  if (typeof version !== 'string' || !/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/u.test(version)) {
    throw new Error('Prism Dock updates require a stable product version, such as 0.1.11')
  }
  return version
}

/** Keep electron-updater disabled. Product prompts use a separate signed manifest. */
export function myArtHubUpdateConfiguration(version) {
  const preview=/^0\.1\.13-beta\.[1-9]\d*$/u.test(version)
  if(!preview) assertStableClientVersion(version)
  return {
    publish: null,
    extraMetadata: {},
  }
}
