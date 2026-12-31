/** Temporary, synthetic-only logger observation; never included in the shipped application. */
import { pathToFileURL } from 'node:url'
const { LoggerService } = await import(pathToFileURL(process.env.MYARTHUB_PROOF_LOGGER_ENTRY).href)
const original = LoggerService.prototype.exporter
LoggerService.prototype.exporter = function(exporter) {
  const result = original.call(this, exporter)
  original.call(this, { levels: { default: 0 }, export: message => {
    if (message.type !== 'error') return
    const errors = message.args.filter(value => value instanceof Error).map(value => value.stack ?? value.message)
    if (errors.length) console.error('[synthetic Host diagnostic]', errors.join('\n'))
  } })
  return result
}
