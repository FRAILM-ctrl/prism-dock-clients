import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readInstallerLocales, renderInstallerStrings } from '../../desktop/scripts/installer-locales.mjs'

const appRoot = fileURLToPath(new URL('..', import.meta.url))
const upstream = fileURLToPath(new URL('../../desktop/', import.meta.url))
const compiler = process.env.MYARTHUB_NSIS_TEST_COMPILER

async function preprocess(source) {
  const fixtures = join(appRoot, '.desktop-build', 'installer-tests')
  await mkdir(fixtures, { recursive: true })
  const directory = await mkdtemp(join(fixtures, 'case-'))
  const path = join(directory, 'fixture.nsi')
  await writeFile(path, source)
  const result = spawnSync(compiler, ['/INPUTCHARSET', 'UTF8', '/OUTPUTCHARSET', 'UTF8', '/PPO', path], { encoding: 'utf8', windowsHide: true })
  assert.equal(result.status, 0, result.stderr)
  return result.stdout
}

test('MyArtHub uninstall keeps both profile roots while retaining isolated cache cleanup', { skip: !compiler }, async () => {
  const source = `
!include LogicLib.nsh
!define isUpdated "0 == 1"
!define PRODUCT_FILENAME MyArtHub
!define APP_PACKAGE_NAME "@myarthub/desktop"
!define DSH_UPDATER_CACHE_NAME "@myarthubdesktop-updater"
!define DSH_INSTALLER_PRESERVE_USER_DATA
!include "${join(upstream, 'installer', 'uninstall.nsh')}"
`
  const output = await preprocess(source)
  assert.doesNotMatch(output, /\$APPDATA\\MyArtHub|\$APPDATA\\@myarthub/)
  assert.match(output, /\$LOCALAPPDATA\\@myarthubdesktop-updater/)
  assert.match(output, /KEEP_APP_DATA/)
  const official = await preprocess(source.replace('!define DSH_INSTALLER_PRESERVE_USER_DATA', ''))
  assert.match(official, /\$APPDATA\\MyArtHub/)
  assert.match(official, /\$APPDATA\\@myarthub\/desktop/)
})

test('official bilingual installer errors use the configured product name', { skip: !compiler }, async () => {
  const directory=await mkdtemp(join(appRoot,'.desktop-build/installer-tests/strings-'))
  const strings=join(directory,'strings.nsh')
  const locales=readInstallerLocales()
  await writeFile(strings,renderInstallerStrings(locales))
  const source = `
${locales.map((locale,index)=>'!define LANG_'+locale.nsisLanguage+' '+(1033+index)).join('\n')}
!define PRODUCT_NAME MyArtHub
!include /CHARSET=UTF8 "${strings}"
`
  const output = await preprocess(source)
  assert.doesNotMatch(output, /DeepSeek Harness/)
  assert.match(output, /MyArtHub is running/)
  assert.match(output, /registered MyArtHub installation folder/)
  const official = await preprocess(source.replace('!define PRODUCT_NAME MyArtHub', ''))
  assert.match(official, /DeepSeek Harness is running/)
})
