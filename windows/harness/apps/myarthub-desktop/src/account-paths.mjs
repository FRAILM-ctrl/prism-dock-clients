/** Stable account storage locations shared by the product services and the official desktop shell. */
import { createHash } from 'node:crypto'
import { join } from 'node:path'

/**
 * Resolve the existing account's home without moving credentials or history.
 * @param {string} userData Electron's unchanged Prism Dock user-data directory.
 * @param {string} accountId The authenticated account id.
 * @returns {{directory: string, home: string, profile: string, partition: string}} Account-local storage and browser partition.
 */
export function resolveAccountContext(userData, accountId) {
  const hash = createHash('sha256').update(accountId).digest('hex')
  const directory = join(userData, 'accounts', hash)
  const home = join(directory, 'dsh-home')
  return { directory, home, profile: join(home, 'profiles', 'desktop'), partition: 'persist:myarthub-' + hash }
}
