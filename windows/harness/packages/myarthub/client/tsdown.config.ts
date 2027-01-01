import { join } from 'node:path'
import { defineConfig } from 'tsdown'
import { buildBrowserFactory } from '../../../apps/myarthub-desktop/scripts/build-client.mjs'

// This private JS plugin has no generated TypeScript entry. Its browser file
// must already exist when DSH records the complete client artifact digest.
export default defineConfig(async ({ env }) => {
  if (env?.DSH_BUILD_FACE === 'client') {
    await buildBrowserFactory(join(import.meta.dirname, 'lib'))
  }
  return { entry: '', clean: false, plugins: [] }
})
