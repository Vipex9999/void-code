// Runs inside Void Code's own server and starts the extension host (extensions/host.mjs), which starts
// every extension. One failing extension never stops the app.
import { startExtensionHost } from './extensions/host.mjs'

startExtensionHost(new URL('.', import.meta.url)).catch(e => console.error('[void] extensions:', e))
