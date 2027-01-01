/** Build the private browser factory before DSH fingerprints its client artifacts. */
import { build } from 'esbuild'
import { dirname, join } from 'node:path'

const app = dirname(import.meta.dirname)

/**
 * The DSH client pass and the desktop assembly run from different directories.
 * Keep module names (including esbuild's path comments) independent of that cwd.
 * @param {string} directory Absolute output folder for this build face.
 */
export async function buildBrowserFactory(directory) {
  await build({
    absWorkingDir: app,
    entryPoints: ['src/client.mjs'],
    outfile: join(directory, 'client.js'),
    bundle: true,
    platform: 'browser',
    format: 'cjs',
    external: ['react', '@deepseek-ai/dsh-client-ui-primitives'],
    loader: { '.css': 'text' },
    banner: { js: 'window.__ModuleLoader__.load({id:"@myarthub/desktop-plugin",factory:(require)=>{var module={exports:{}};var exports=module.exports;' },
    footer: { js: 'return module.exports;}});' },
  })
}
