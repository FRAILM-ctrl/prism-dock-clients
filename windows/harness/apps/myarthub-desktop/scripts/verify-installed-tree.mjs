/** Compare every packaged file with its installed counterpart. User data is outside both roots. */
import { readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join, resolve, relative } from 'node:path'
const source = resolve(process.argv[2]), target = resolve(process.argv[3]), report = process.argv[4]
const files = []
async function walk(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) await walk(path)
    else if (entry.isFile()) files.push(path)
    else throw new Error('Unexpected link in release tree: ' + relative(source, path))
  }
}
await walk(source)
let cursor = 0, verified = 0, bytes = 0
const mismatches = []
const started = Date.now()
await Promise.all(Array.from({ length: 8 }, async () => {
  while (cursor < files.length) {
    const file = files[cursor++], name = relative(source, file)
    try {
      const [expected, installed] = await Promise.all([readFile(file), readFile(join(target, name))])
      if (expected.length !== installed.length || createHash('sha256').update(expected).digest('hex') !== createHash('sha256').update(installed).digest('hex')) mismatches.push(name)
      else { verified++; bytes += expected.length }
    } catch (error) { mismatches.push(name) }
  }
}))
const result = { packagedFiles: files.length, verifiedFiles: verified, verifiedBytes: bytes, mismatches, elapsedSeconds: (Date.now() - started) / 1000 }
if (report) await writeFile(report, JSON.stringify(result, null, 2) + '\n')
console.log(JSON.stringify(result))
if (mismatches.length) process.exitCode = 1
