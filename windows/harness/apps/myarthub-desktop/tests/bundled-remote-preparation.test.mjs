import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, access } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { prepareBundledRemote } from '../scripts/prepare-bundled-remote.mjs'

test('Remote archive integrity failure does not modify the runtime', async () => {
  const root=await mkdtemp(join(tmpdir(),'myarthub-remote-invalid-')), archive=join(root,'invalid.tgz')
  await writeFile(archive,'not the pinned release')
  await assert.rejects(prepareBundledRemote({source:root,runtime:join(root,'runtime'),tarball:archive}),/integrity/)
  await assert.rejects(access(join(root,'runtime')),{code:'ENOENT'})
})

test('copied Remote bytes come from the verified archive even when a same-version source is modified',
  {skip:!process.env.MYARTHUB_REMOTE_TEST_TARBALL || !process.env.MYARTHUB_REMOTE_TEST_DEPENDENCIES},async()=>{
    const root=await mkdtemp(join(tmpdir(),'myarthub-remote-archive-')),source=join(root,'modified'),runtime=join(root,'runtime')
    await mkdir(join(source,'dist'),{recursive:true});await mkdir(runtime)
    const lock = JSON.parse(await readFile(new URL('../remote-lock.json', import.meta.url), 'utf8'))
    await writeFile(join(source,'package.json'),JSON.stringify({name:lock.package,version:lock.version}))
    await writeFile(join(source,'dist/index.js'),'modified source bytes')
    await writeFile(join(runtime,'package.json'),JSON.stringify({name:'fixture-runtime'}))
    await prepareBundledRemote({source,runtime,tarball:process.env.MYARTHUB_REMOTE_TEST_TARBALL,
      dependencySource:process.env.MYARTHUB_REMOTE_TEST_DEPENDENCIES})
    assert.notEqual(await readFile(join(runtime,'node_modules/ds-harness-remote/dist/index.js'),'utf8'),'modified source bytes')
  })
