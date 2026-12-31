/** Real child IPC and the production 27-minute nativeRequest timer; no model/network calls. */
import { nativeRequest } from '../../src/bridge.mjs'

const cancelled = []
for (const action of ['generate-image', 'initialize']) {
  try {
    await nativeRequest(action, { fixture: true })
    throw new Error('A stopped channel unexpectedly accepted the request')
  } catch (error) {
    cancelled.push(error.message)
  }
}
process.send({ type: 'fixture-settled', cancelled }, error => {
  if (error) { console.error(error); process.exitCode = 1 }
  process.disconnect()
})
