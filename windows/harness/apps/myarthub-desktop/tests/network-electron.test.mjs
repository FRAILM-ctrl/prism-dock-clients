import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

test('real Chromium qualifies proxy-only business requests and updater downloads', {timeout:90000}, async()=>{
  const directory=await mkdtemp(join(tmpdir(),'myarthub-network-proof-'))
  const require=createRequire(import.meta.url),desktopRequire=createRequire(new URL('../../desktop/package.json',import.meta.url))
  const updaterRequire=createRequire(desktopRequire.resolve('electron-updater'))
  const openssl=process.env.MYARTHUB_TEST_OPENSSL??(process.platform==='win32'?'C:/Program Files/Git/usr/bin/openssl.exe':'openssl')
  execFileSync(openssl,['req','-x509','-newkey','rsa:2048','-nodes','-keyout',join(directory,'fixture.key'),'-out',join(directory,'fixture.crt'),'-days','1','-subj','/CN=business.desktop.test.invalid'],{stdio:'ignore',windowsHide:true})
  const entry=join(directory,'fixture.mjs')
  await build({entryPoints:[fileURLToPath(new URL('./fixtures/network-electron.mjs',import.meta.url))],outfile:entry,bundle:true,platform:'node',format:'esm',external:['electron'],banner:{js:"import {createRequire as __fixtureCreateRequire} from 'node:module';const require=__fixtureCreateRequire(import.meta.url);"},plugins:[{name:'updater-fixture-dependencies',setup(b){b.onResolve({filter:/^builder-util-runtime$/},()=>({path:updaterRequire.resolve('builder-util-runtime')}))}}]})
  const bootstrap=join(directory,'bootstrap.mjs')
  await writeFile(bootstrap,`import {app} from 'electron';import {pathToFileURL} from 'node:url';await import(pathToFileURL(${JSON.stringify(entry)}).href).catch(error=>{console.error(error);app.exit(1)});`)
  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE
  const child=spawn(require('electron'),['--disable-background-networking','--disable-component-update',bootstrap,directory],{env,windowsHide:true,stdio:['ignore','pipe','pipe']})
  let output='';child.stdout.on('data',c=>output+=c);child.stderr.on('data',c=>output+=c)
  const timer=setTimeout(()=>child.kill(),80000)
  try{const code=await new Promise((resolve,reject)=>{child.once('exit',resolve);child.once('error',reject)});assert.equal(code,0,output+'\nEvidence: '+directory);const proof=JSON.parse(await readFile(join(directory,'result.json'),'utf8'));assert.equal(proof.passed,true);assert.equal(proof.paidCalls,0);console.log('Network evidence: '+directory)}finally{clearTimeout(timer)}
})
