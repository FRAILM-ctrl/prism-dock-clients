import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn, spawnSync } from 'node:child_process'

const compiler = process.env.MYARTHUB_NSIS_TEST_COMPILER
const dll = process.env.MYARTHUB_NSIS_TEST_DLL
const scripts = fileURLToPath(new URL('../../desktop/scripts/', import.meta.url))

for (const externallyLocked of [false, true]) test(externallyLocked
  ? 'silent update preserves the old version and reports a directory lock from another process'
  : 'silent update replaces the installed directory while its restart banner remains alive', { skip: !compiler || !dll, timeout: 60000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'myarthub-restart-install-'))
  const target = join(root, 'Installed App')
  await mkdir(target)
  await writeFile(join(target, 'version.txt'), 'old')
  const source = join(root, 'fixture.nsi'), executable = join(root, 'fixture.exe')
  await writeFile(source, `
Unicode true
RequestExecutionLevel user
SilentInstall silent
Name "Isolated MyArtHub update test"
OutFile "${executable}"
!include "LogicLib.nsh"
!define DSH_SEVENZIP_PATH "${dll}"
LoadLanguageFile "\${NSISDIR}\\Contrib\\Language files\\English.nlf"
LangString INSTALLER_UPDATE_WAIT \${LANG_ENGLISH} "Isolated update test"
Var InstallerTheme
!include "${join(scripts, 'restart-banner.nsh')}"
!macro installApplicationFiles
  FileOpen $0 "$INSTDIR\\version.txt" w
  FileWrite $0 "new"
  FileClose $0
!macroend
!macro customInstallerDirectoryFailed
  FileOpen $0 "${join(root, 'failure.txt')}" w
  FileWrite $0 "$dshDirectoryError"
  FileClose $0
!macroend
!include "${join(scripts, 'installer-directories.nsh')}"
Section
  StrCpy $INSTDIR "${target}"
  SetOutPath $INSTDIR
  InitPluginsDir
  File "/oname=$PLUGINSDIR\\window-frame.dll" "${dll}"
  StrCpy $InstallerTheme "light"
  !insertmacro ShowRestartBanner
  ; Let the actual asynchronous helper start before the directory transaction.
  Sleep 1500
  !insertmacro dshStageApplication
  Call dshPromoteDirectories
  IfErrors failed
  !insertmacro dshFinishDirectories
  System::Call 'kernel32::CloseHandle(p $RestartStatusJob)'
  SetErrorLevel 0
  Quit
  failed:
  System::Call 'kernel32::CloseHandle(p $RestartStatusJob)'
  SetErrorLevel 2
  Quit
SectionEnd
`)
  const compiled = spawnSync(compiler, ['/INPUTCHARSET', 'UTF8', source], { encoding: 'utf8', windowsHide: true, timeout: 15000 })
  assert.equal(compiled.status, 0, compiled.stdout + compiled.stderr)
  let holder
  try {
    if (externallyLocked) {
      holder = spawn(process.execPath, ['-e', "process.stdout.write('ready');setInterval(()=>{},1000)"], { cwd: target, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
      await new Promise((resolve, reject) => {
        const deadline = setTimeout(() => reject(new Error('Directory-lock fixture did not start')), 5000)
        holder.once('error', error => { clearTimeout(deadline); reject(error) })
        holder.stdout.once('data', () => { clearTimeout(deadline); resolve() })
      })
    }
    const run = spawnSync(executable, ['/S'], { cwd: root, windowsHide: true, timeout: 40000 })
    const failure = await readFile(join(root, 'failure.txt'), 'utf8').catch(() => '')
    if (externallyLocked) {
      assert.equal(run.status, 2, `Expected a diagnosed installation failure; evidence ${root}`)
      assert.match(failure, /^(5|32|33)$/)
      assert.equal(await readFile(join(target, 'version.txt'), 'utf8'), 'old')
    } else {
      assert.equal(run.status, 0, `Installer failed: Windows error ${failure}; evidence ${root}`)
      assert.equal(await readFile(join(target, 'version.txt'), 'utf8'), 'new')
    }
  } finally {
    holder?.kill()
  }
})
