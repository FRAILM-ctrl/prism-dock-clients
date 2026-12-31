/** Retired: the official pipeline carries only newly prepared, sealed runtime inputs. */
module.exports = async () => {
  throw new Error('copy-host-runtime is retired; use prepare-official-runtime.mjs and package:win with explicit prepared inputs')
}
