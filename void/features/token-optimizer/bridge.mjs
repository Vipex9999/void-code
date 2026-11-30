// Token Optimizer bar for T3 Code: the local web service.
//
// Void Code's feature host (host.mjs) imports this file once at start.
// It listens on 127.0.0.1 only and answers T3 Code's window:
//   GET  /bar.js      the bar's script, read fresh from disk
//   GET  /clawd.json  Clawd's pictures (made by gen-clawd.mjs)
//   GET  /status      the figures and Clawd's pose, as JSON (service.mjs)
//   POST /dashboard   opens Token Optimizer's dashboard in the browser (service.mjs)
// service.mjs is re-imported whenever it changes on disk, so edits need no T3 Code restart.
import http from 'node:http'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { clawdFile, drawClawd } from './gen-clawd.mjs'

const PORT = 24861
const HERE = path.dirname(fileURLToPath(import.meta.url))

// Since T3 Code 0.1.12 its main window strips its own Origin header ("t3code://app") from every
// http request it sends (RemoteRequestHeaders.ts in the desktop app), loopback included. The window
// still checks CORS against t3code://app, so a request without Origin is answered for that origin.
// Browsers always send Origin on cross-origin requests, so other web pages still get the 403 below.
const T3_WINDOW_ORIGIN = 't3code://app'

/** Origins allowed: T3 Code's own window and its local server, nothing else. */
function allowedOrigin(origin) {
  if (!origin) return null
  if (/^t3code(-dev)?:\/\//.test(origin)) return origin
  if (/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin)) return origin
  return null
}

let service = { mtimeMs: 0, mod: null }
async function loadService() {
  const file = path.join(HERE, 'service.mjs')
  const { mtimeMs } = await fs.stat(file)
  if (!service.mod || mtimeMs !== service.mtimeMs) {
    service = { mtimeMs, mod: await import(`${pathToFileURL(file).href}?v=${mtimeMs}`) }
  }
  return service.mod
}

const server = http.createServer(async (req, res) => {
  const origin = allowedOrigin(req.headers.origin)
  if (req.headers.origin && !origin) return res.writeHead(403).end()
  const headers = {
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': origin ?? T3_WINDOW_ORIGIN,
    'Access-Control-Allow-Private-Network': 'true',
    Vary: 'Origin',
  }
  const send = (code, type, body) => res.writeHead(code, { ...headers, ...(type ? { 'Content-Type': type } : {}) }).end(body)
  try {
    const url = (req.url ?? '').split('?')[0]
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { ...headers, 'Access-Control-Allow-Methods': 'GET, POST' }).end()
    } else if (req.method === 'GET' && (url === '/bar.js' || url === '/clawd.json')) {
      const type = url.endsWith('.js') ? 'text/javascript; charset=utf-8' : 'application/json'
      send(200, type, await fs.readFile(url === '/clawd.json' ? clawdFile : path.join(HERE, url.slice(1)), 'utf8'))
    } else if (req.method === 'GET' && url === '/status') {
      send(200, 'application/json', JSON.stringify(await (await loadService()).status()))
    } else if (req.method === 'POST' && url === '/dashboard') {
      // A foreign Origin was already refused above. No Origin at all is T3 Code's window (it strips
      // its own) or a local program; a web page in a browser always sends Origin on a POST.
      send(200, 'application/json', JSON.stringify(await (await loadService()).openDashboard()))
    } else {
      send(404)
    }
  } catch (error) {
    send(500, 'application/json', JSON.stringify({ ok: false, error: String(error?.message ?? error) }))
  }
})
// Another T3 Code server already holds the port: that one answers, this one stays quiet.
server.on('error', () => {})
server.listen(PORT, '127.0.0.1')
server.unref()
drawClawd().catch(e => console.error('[void] token-optimizer pictures:', e?.message ?? e))
