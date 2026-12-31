import { app } from 'electron'
import { pathToFileURL } from 'node:url'

app.disableHardwareAcceleration()
app.setPath('appData', process.argv[3])
void import(pathToFileURL(process.argv[2]).href).catch(error => { console.error(error); app.exit(1) })
