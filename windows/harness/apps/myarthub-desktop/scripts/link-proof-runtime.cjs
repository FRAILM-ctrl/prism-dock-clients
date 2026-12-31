/** Local UI qualification only: reuse verified runtime bytes without creating another full copy. */
const { symlink, lstat, mkdir } = require('node:fs/promises')
const { resolve, join } = require('node:path')
module.exports = async context => {
  const resources = join(context.appOutDir, 'resources')
  await mkdir(resources, { recursive: true })
  for (const [name, source] of [['dsh-runtime', '../../.data/myarthub-dsh-runtime'], ['runtime', '../../.data/myarthub-runtime-win-x64']]) {
    const target = join(resources, name)
    try { await lstat(target); throw new Error('Proof runtime destination already exists') } catch (error) { if (error.code !== 'ENOENT') throw error }
    await symlink(resolve(context.packager.projectDir, source), target, process.platform === 'win32' ? 'junction' : 'dir')
  }
}
