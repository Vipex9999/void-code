// Void Code in Electron's main process (copied next to boot.cjs by void/apply-dist.mjs, loaded before the app's own
// main, so it is in place before anything there runs).
//
// A copy of the app started for a test next to the user's own runs with VOID_PORT_BASE (tools/lib/isolated-app.mjs):
// its services listen on their own block (void/extensions/ports.mjs). Here its window learns that block, and the
// standard ports 24860-24864, which belong to the user's real app, are blocked for the window: should anything in it
// still ask there, the request fails instead of changing the user's app. A VOID_PORT_BASE that is not usable keeps
// the block and hands out no ports, so the window reaches no service at all.
//
// Without VOID_PORT_BASE (every normal start) nothing here runs.
const { app, ipcMain, session } = require('electron')
const path = require('node:path')

const DEFAULT_BASE = 24860
const SERVICES = 5

/** The port block of a test copy, null when VOID_PORT_BASE is set but not usable, undefined when it is not set. */
function testBlock(raw = process.env.VOID_PORT_BASE) {
  if (raw === undefined || raw === '') return undefined
  const base = Number(raw)
  if (!Number.isInteger(base) || base < 1024 || base > 65500 || base === DEFAULT_BASE) return null
  return { base, extensions: base, bar: base + 1, computerUse: base + 2, telegram: base + 3, cloudSync: base + 4 }
}

/** Every address of the standard block, as webRequest URL patterns. */
function standardPatterns() {
  const patterns = []
  for (let port = DEFAULT_BASE; port < DEFAULT_BASE + SERVICES; port++) {
    for (const host of ['127.0.0.1', 'localhost', '[::1]']) patterns.push(`http://${host}:${port}/*`)
  }
  return patterns
}

const block = testBlock()
if (block !== undefined) {
  // Windows sends a link (voidcode://, t3code://) to one program only, the user's app. The sign-in library would claim
  // one for this copy on start; both stay as they are, whatever asks (links.cjs does nothing in a test copy).
  for (const change of ['setAsDefaultProtocolClient', 'removeAsDefaultProtocolClient']) {
    app[change] = protocol => {
      console.log(`[void] test copy: left ${protocol}:// with the user's app`)
      return false
    }
  }
  ipcMain.on('void:ports', event => {
    event.returnValue = block
  })
  app.whenReady().then(() => {
    const windowSession = session.defaultSession
    windowSession.webRequest.onBeforeRequest({ urls: standardPatterns() }, (details, callback) => {
      console.error(`[void] test copy: blocked a request to the user's app: ${details.method} ${details.url}`)
      callback({ cancel: true })
    })
    if (block) windowSession.registerPreloadScript({ type: 'frame', id: 'void-ports', filePath: path.join(__dirname, 'void-ports-preload.cjs') })
    console.log(`[void] test copy: services on ${block ? `${block.base}-${block.base + SERVICES - 1}` : 'none'}, ${DEFAULT_BASE}-${DEFAULT_BASE + SERVICES - 1} blocked`)
  })
}

module.exports = { testBlock, standardPatterns }
