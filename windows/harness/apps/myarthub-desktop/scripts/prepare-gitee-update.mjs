/** Preserve the legacy metadata command while R2 becomes the primary distribution. */
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { prepareClientUpdate } from './prepare-client-update.mjs'

export { createClientUpdateManifest as createGiteeUpdateManifest } from './prepare-client-update.mjs'

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await prepareClientUpdate()
