/** Execute a fixed Node program through the installed ConPTY and inspect native dependencies. */
import { createRequire } from 'node:module'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import assert from 'node:assert/strict'
const installation = resolve(process.argv[2]), report = process.argv[3]
const require = createRequire(join(installation, 'resources', 'dsh-runtime', 'package.json'))
const node = join(installation, 'resources', 'runtime', 'primary-runtime', 'dependencies', 'node', 'bin', 'node.exe')
const scratch = await mkdtemp(join(tmpdir(), 'myarthub-native-'))
const script = join(scratch, 'node-proof.cjs')
await writeFile(script, "console.log('myarthub-pty-ok')\n")
const environment = Object.fromEntries(Object.entries(process.env).filter(([name]) => /^(?:path|systemroot|windir|comspec)$/i.test(name)))
environment.PATH = dirname(node) + ';' + (environment.Path ?? environment.PATH ?? '')
delete environment.Path
const pty = require('node-pty').spawn(process.env.ComSpec, ['/d', '/c', 'node', script], { cwd: scratch, env: environment, cols: 80, rows: 24 })
let output = '', timer
const subscription = pty.onData(data => { output += data })
try {
  const finished = await Promise.race([new Promise(resolve => pty.onExit(resolve)), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Installed PTY timeout')), 30000) })])
  assert.equal(finished.exitCode, 0, output); assert.match(output, /myarthub-pty-ok/)
  assert.equal(typeof require('koffi').load, 'function')
  const png = await require('sharp')({ create: { width: 2, height: 2, channels: 3, background: '#ffffff' } }).png().toBuffer()
  assert.ok(png.length > 0)
  const proof = { paidCalls: 0, installedPty: true, installedNode: true, koffi: true, sharp: true }
  if (report) await writeFile(report, JSON.stringify(proof, null, 2)); console.log(JSON.stringify(proof))
} finally { clearTimeout(timer); subscription.dispose(); pty.kill() }
