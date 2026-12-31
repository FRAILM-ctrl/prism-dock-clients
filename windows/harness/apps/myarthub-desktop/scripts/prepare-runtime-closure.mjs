/** Install the pinned official tarball closure, including required service peers.
 * The caller supplies a freshly selected official package set and a new output.
 * Run with `node --import tsx`; no source manifests or stable runtime are changed.
 */
import { cp, mkdir, readFile, realpath, access } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { parseArgs } from 'node:util'
import { createRuntimeProjectMetadata } from '../../desktop/src/project-manager.ts'
import { DESKTOP_HOST_PROTOCOL_VERSION } from '../../desktop/src/host-protocol.ts'
import { DESKTOP_PACKAGE_SET_FILE, DESKTOP_PACKAGES_DIR, verifyDesktopCorePackageSet, verifyDesktopCoreLockfile } from '../../desktop/src/core-package-set.ts'
import { prepareRuntimePatches, verifyRuntimePatches } from '../../desktop/scripts/prepare-runtime-patches.ts'
import { readPrimaryRuntime, workspaceDependencyPaths } from '../../../packages/skill/tool-workspace-dependencies/lib/index.js'

const repository=fileURLToPath(new URL('../../../',import.meta.url))
const {values}=parseArgs({options:{'package-set':{type:'string'},'external-source':{type:'string'},out:{type:'string'}}})
for(const name of ['package-set','external-source','out']) if(!values[name]) throw new Error(`--${name} is required`)
const packageSet=await realpath(values['package-set']),external=await realpath(values['external-source']),output=resolve(values.out)
try {await access(output);throw new Error('Closure output must not exist')} catch(error) {if(error.code!=='ENOENT') throw error}
const kernel=JSON.parse(await readFile(new URL('../source-lock.json',import.meta.url),'utf8'))
const primary=join(external,'primary-runtime'),runtime=await readPrimaryRuntime(primary)
const binaries=workspaceDependencyPaths(primary,runtime)
const electron=createRequire(new URL('../../desktop/package.json',import.meta.url))('electron')
if(!binaries.node||!binaries.pnpm) throw new Error('Prepared Node and pnpm are required')
verifyDesktopCorePackageSet(packageSet,kernel.version)
await mkdir(output)
for(const name of [DESKTOP_PACKAGE_SET_FILE,DESKTOP_PACKAGES_DIR]) await cp(join(packageSet,name),join(output,name),{recursive:true,errorOnExist:true,force:false})
createRuntimeProjectMetadata(output,{schemaVersion:1,version:kernel.version,hostProtocolVersion:DESKTOP_HOST_PROTOCOL_VERSION,nodeVersion:runtime.node,pnpmVersion:runtime.pnpm})
const patches=prepareRuntimePatches(output,repository)
const environment={...Object.fromEntries(Object.entries(process.env).filter(([name])=>name!=='NODE_OPTIONS'&&name!=='NODE_PATH'&&!/^(?:npm|pnpm|corepack)_/iu.test(name)&&!/^DSH_DESKTOP_/u.test(name))),ELECTRON_RUN_AS_NODE:'1'}
async function install(args) {
  const child=spawn(electron,['--expose-internals',binaries.pnpm,'--config.enable-global-virtual-store=false','--config.package-import-method=copy','--fetch-timeout=30000','--fetch-retries=1',...args],{cwd:output,env:environment,stdio:'inherit',windowsHide:true,timeout:600_000})
  const code=await new Promise((yes,no)=>{child.once('error',no);child.once('close',(code,signal)=>signal?no(new Error(`Runtime install ended: ${signal}`)):yes(code))})
  if(code!==0) throw new Error(`Runtime install failed: ${code}`)
}
await install(['install','--lockfile-only'])
verifyRuntimePatches(output,patches)
verifyDesktopCoreLockfile(await readFile(join(output,'pnpm-lock.yaml'),'utf8'),verifyDesktopCorePackageSet(output,kernel.version))
await install(['install','--prod','--frozen-lockfile','--trust-lockfile'])
console.log(`Pinned runtime closure prepared: ${output}`)
