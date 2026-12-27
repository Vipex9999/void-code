// Void Code computer use: the overlay, loaded into the desktop app's main process (see apply-dist.mjs).
//
// While a thread has the screen, every display gets a transparent window above everything: a gold light
// running along the edge, a pill "Void Code is controlling your computer · Esc to stop" and a gold cursor
// that glides to every action with a ring on clicks. The windows let every click through, never take the
// focus and are left out of screenshots. They exist only while a thread has the screen.
//
// It follows the computer-use service (127.0.0.1:24862) over server-sent events and does nothing else.
'use strict'
const { app, BrowserWindow, screen } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')

// The service's port: 24862, or the one of a test copy's own block (VOID_PORT_BASE, void/extensions/ports.mjs). A block
// that is not usable leaves the overlay off rather than following the service of the user's app.
const PORT = (() => {
  const raw = process.env.VOID_PORT_BASE
  if (raw === undefined || raw === '') return 24862
  const base = Number(raw)
  return Number.isInteger(base) && base >= 1024 && base <= 65500 && base !== 24860 ? base + 2 : null
})()
const TITLE = 'Void Code Computer Use'
// Void Code's data folder: void/desktop/home.cjs, which apply-dist.mjs puts next to this file in the app; in the source
// it is two folders up.
const { voidHome } = (() => {
  try {
    return require('./void-home.cjs')
  } catch (error) {
    if (error?.code !== 'MODULE_NOT_FOUND') throw error
    return require('../../desktop/home.cjs')
  }
})()
const TOKEN_FILE = path.join(voidHome(), 'void', 'computer-use', 'token')

// The gold of Void Code's default design: "accent" in void/brand.json. apply-dist.mjs puts a copy next to this file in
// the app; in the source it is two folders up. The page derives every softer shade from it.
const GOLD = (() => {
  for (const file of [path.join(__dirname, 'void-brand.json'), path.join(__dirname, '..', '..', 'brand.json')]) {
    try {
      const accent = JSON.parse(fs.readFileSync(file, 'utf8')).accent
      if (/^#[0-9a-f]{6}$/i.test(accent)) return accent
    } catch {}
  }
  return '#e0a74e'
})()

const windows = new Map() // display id -> BrowserWindow
let active = false
let german = false

// marks.mjs knows how much room the frame, the bar and the cursor with its label take; keep it in step with this page.
const PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'"><title>${TITLE}</title><style>
:root{--gold:${GOLD};--gold-soft:color-mix(in srgb,var(--gold) 35%,transparent)}
@property --a{syntax:'<angle>';inherits:false;initial-value:0deg}
html,body{margin:0;width:100%;height:100%;overflow:hidden;background:transparent;font-family:"Segoe UI Variable Text","Segoe UI",system-ui,sans-serif;user-select:none;cursor:none}
.frame{position:fixed;inset:0;pointer-events:none;opacity:0;transition:opacity .45s ease}
.on .frame{opacity:1}
.edge{position:absolute;inset:0;padding:3px;border-radius:2px;
  background:conic-gradient(from var(--a),transparent 0deg,var(--gold) 40deg,transparent 110deg,transparent 180deg,var(--gold) 220deg,transparent 290deg);
  -webkit-mask:linear-gradient(#000 0 0) content-box exclude,linear-gradient(#000 0 0);mask:linear-gradient(#000 0 0) content-box exclude,linear-gradient(#000 0 0);
  animation:spin 6s linear infinite}
.glow{position:absolute;inset:0;box-shadow:inset 0 0 0 1.5px color-mix(in srgb,var(--gold) 55%,transparent),inset 0 0 38px 8px var(--gold-soft);animation:breathe 2.4s ease-in-out infinite}
@keyframes spin{to{--a:360deg}}
@keyframes breathe{0%,100%{opacity:.55}50%{opacity:1}}
.pill{position:fixed;left:50%;top:50%;transform:translate(-50%,-50%) scale(.6);opacity:0;display:flex;align-items:center;gap:10px;
  padding:10px 18px 10px 14px;border-radius:999px;background:rgba(14,13,11,.86);border:1px solid color-mix(in srgb,var(--gold) 45%,transparent);
  box-shadow:0 10px 40px rgba(0,0,0,.45),0 0 24px color-mix(in srgb,var(--gold) 18%,transparent);color:#f6eedd;font-size:13.5px;letter-spacing:.01em;white-space:nowrap;
  backdrop-filter:blur(14px)}
.pill b{font-weight:600;color:var(--gold)}
.pill .sep{opacity:.35}
.pill .esc{opacity:.75}
.pill kbd{font:600 11px/1 "Cascadia Mono",Consolas,monospace;padding:3px 6px;border-radius:5px;border:1px solid color-mix(in srgb,var(--gold) 50%,transparent);color:var(--gold);margin-right:2px}
.dot{width:9px;height:9px;border-radius:50%;background:var(--gold);box-shadow:0 0 0 0 color-mix(in srgb,var(--gold) 60%,transparent);animation:ping 1.6s ease-out infinite}
@keyframes ping{0%{box-shadow:0 0 0 0 color-mix(in srgb,var(--gold) 65%,transparent)}80%,100%{box-shadow:0 0 0 9px color-mix(in srgb,var(--gold) 0%,transparent)}}
.intro .pill{animation:intro 1.25s cubic-bezier(.2,.8,.2,1) forwards}
.settled .pill{opacity:1;top:18px;transform:translate(-50%,0) scale(1)}
@keyframes intro{0%{opacity:0;transform:translate(-50%,-50%) scale(.6)}25%{opacity:1;transform:translate(-50%,-50%) scale(1.06)}45%{top:50%;transform:translate(-50%,-50%) scale(1)}100%{opacity:1;top:18px;transform:translate(-50%,0) scale(1)}}
.cursor .tip{fill:var(--gold)}
.cursor{position:fixed;left:0;top:0;width:26px;height:30px;opacity:0;transition:opacity .25s;filter:drop-shadow(0 0 6px color-mix(in srgb,var(--gold) 75%,transparent)) drop-shadow(0 2px 3px rgba(0,0,0,.5));will-change:transform}
.cursor.show{opacity:1}
.ring{position:fixed;width:16px;height:16px;margin:-8px 0 0 -8px;border-radius:50%;border:2px solid var(--gold);pointer-events:none;animation:ring .55s ease-out forwards}
.ring.right{border-style:dashed}
@keyframes ring{0%{transform:scale(.4);opacity:1}100%{transform:scale(3.2);opacity:0}}
.burst{position:fixed;width:44px;height:44px;margin:-22px 0 0 -22px;border-radius:50%;background:radial-gradient(circle,color-mix(in srgb,var(--gold) 55%,transparent),color-mix(in srgb,var(--gold) 0%,transparent) 65%);animation:burst .45s ease-out forwards}
@keyframes burst{0%{transform:scale(.3);opacity:1}100%{transform:scale(1.4);opacity:0}}
.tag{position:fixed;padding:4px 9px;border-radius:7px;background:rgba(14,13,11,.88);border:1px solid color-mix(in srgb,var(--gold) 40%,transparent);color:#f6eedd;font-size:12px;white-space:nowrap;
  max-width:340px;overflow:hidden;text-overflow:ellipsis;opacity:0;transform:translateY(3px);transition:opacity .18s,transform .18s}
.tag.show{opacity:1;transform:none}
.tag kbd{font:600 11px "Cascadia Mono",Consolas,monospace;color:var(--gold)}
.leaving .frame,.leaving .pill,.leaving .cursor{transition:opacity .35s;opacity:0!important}
@media (prefers-reduced-motion:reduce){.edge,.glow,.dot{animation:none}.intro .pill{animation:none;opacity:1;top:18px;transform:translate(-50%,0)}}
</style></head><body>
<div class="frame"><div class="glow"></div><div class="edge"></div></div>
<div class="pill" hidden><span class="dot"></span><span class="msg"></span></div>
<svg class="cursor" viewBox="0 0 26 30"><path class="tip" d="M3 2 L3 24 L9 18.5 L13 27.5 L17 25.8 L13 17 L21 17 Z" stroke="#1a1408" stroke-width="1.6" stroke-linejoin="round"/><path d="M5.5 7 L5.5 19" stroke="rgba(255,255,255,.55)" stroke-width="1.2" stroke-linecap="round"/></svg>
<div class="tag"></div>
<script>
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches
const $ = s => document.querySelector(s)
const cur = $('.cursor'), tag = $('.tag')
let pos = null, anim = 0, tagTimer = 0
const ease = t => t < .5 ? 4*t*t*t : 1 - Math.pow(-2*t + 2, 3) / 2
function place(x, y) { cur.style.transform = 'translate(' + (x - 3) + 'px,' + (y - 2) + 'px)'; tag.style.left = (x + 22) + 'px'; tag.style.top = (y + 20) + 'px' }
function glide(x, y) {
  return new Promise(done => {
    cancelAnimationFrame(anim)
    cur.classList.add('show')
    if (!pos || reduce) { pos = { x, y }; place(x, y); return done() }
    const from = { ...pos }, dx = x - from.x, dy = y - from.y, dist = Math.hypot(dx, dy)
    if (dist < 2) { place(x, y); return done() }
    // A gentle arc: the control point sits off the straight line, on one side.
    const bend = Math.min(80, dist * .18), nx = -dy / dist, ny = dx / dist
    const cx = from.x + dx / 2 + nx * bend, cy = from.y + dy / 2 + ny * bend
    const ms = Math.max(140, Math.min(320, dist * .32)), t0 = performance.now()
    const step = now => {
      const t = Math.min(1, (now - t0) / ms), e = ease(t), u = 1 - e
      const px = u*u*from.x + 2*u*e*cx + e*e*x, py = u*u*from.y + 2*u*e*cy + e*e*y
      pos = { x: px, y: py }; place(px, py)
      if (t < 1) anim = requestAnimationFrame(step); else done()
    }
    anim = requestAnimationFrame(step)
  })
}
function ring(x, y, n, cls) {
  for (let i = 0; i < n; i++) setTimeout(() => {
    const r = document.createElement('div'); r.className = 'ring ' + (cls || ''); r.style.left = x + 'px'; r.style.top = y + 'px'
    document.body.appendChild(r); setTimeout(() => r.remove(), 600)
    if (i === 0) { const b = document.createElement('div'); b.className = 'burst'; b.style.left = x + 'px'; b.style.top = y + 'px'; document.body.appendChild(b); setTimeout(() => b.remove(), 500) }
  }, i * 110)
}
function say(html) { clearTimeout(tagTimer); tag.innerHTML = html; tag.classList.add('show'); tagTimer = setTimeout(() => tag.classList.remove('show'), 1300) }
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
window.voidOverlay = async e => {
  const L = e.texts
  if (e.type === 'start') {
    document.body.classList.remove('leaving')
    document.body.classList.add('on')
    if (e.pill) {
      $('.msg').innerHTML = '<b>Void Code</b> ' + esc(L.controls) + ' <span class="sep">·</span> <span class="esc"><kbd>Esc</kbd> ' + esc(L.stop) + '</span>'
      $('.pill').hidden = false
      document.body.classList.add('intro')
      setTimeout(() => { document.body.classList.remove('intro'); document.body.classList.add('settled') }, 1300)
    }
    return
  }
  if (e.type === 'stop') { document.body.classList.add('leaving'); return }
  if (e.type === 'hide-cursor') { cur.classList.remove('show'); tag.classList.remove('show'); pos = null; return }
  if (e.type !== 'action') return
  if (e.x == null) { if (e.label) { if (pos) say(e.label) } return }
  await glide(e.x, e.y)
  if (e.label) say(e.label)
  const clicks = { left_click: 1, double_click: 2, triple_click: 3, right_click: 1, middle_click: 1, down: 1 }
  if (clicks[e.kind]) ring(e.x, e.y, clicks[e.kind], e.kind === 'right_click' ? 'right' : '')
  if (e.kind === 'drag' && e.x2 != null) { ring(e.x, e.y, 1); await glide(e.x2, e.y2); ring(e.x2, e.y2, 1) }
}
</script></body></html>`

const PAGE_URL = 'data:text/html;charset=utf-8,' + encodeURIComponent(PAGE)

function texts() {
  return german
    ? { controls: 'steuert deinen Computer', stop: 'zum Stoppen' }
    : { controls: 'is controlling your computer', stop: 'to stop' }
}

function label(e) {
  const de = german
  const keys = s => `<kbd>${String(s).replace(/[&<>]/g, '')}</kbd>`
  switch (e.kind) {
    case 'left_click': return de ? 'Klick' : 'Click'
    case 'double_click': return de ? 'Doppelklick' : 'Double click'
    case 'triple_click': return de ? 'Dreifachklick' : 'Triple click'
    case 'right_click': return de ? 'Rechtsklick' : 'Right click'
    case 'middle_click': return de ? 'Mittelklick' : 'Middle click'
    case 'drag': return de ? 'Ziehen' : 'Drag'
    case 'scroll': return (de ? 'Scrollen ' : 'Scroll ') + ({ up: '↑', down: '↓', left: '←', right: '→' }[e.direction] ?? '')
    case 'type': return (de ? 'Tippt ' : 'Typing ') + '„' + String(e.text ?? '').replace(/[&<>]/g, '').slice(0, 28) + (String(e.text ?? '').length > 28 ? '…' : '') + '“'
    case 'key': return keys(e.text)
    case 'open': return (de ? 'Öffnet ' : 'Opening ') + String(e.text ?? '').replace(/[&<>]/g, '')
    case 'zoom': return de ? 'Schaut genauer hin' : 'Zooming in'
    default: return ''
  }
}

// The frame and the small chat window are left out of every screen capture, so the model sees the screen without
// them. "Show when sharing the screen" (Settings → Agents → Computer Use) lets screen sharing and recordings show them; the
// model then sees them too.
let hiddenFromCapture = true

function makeWindow(display, primary) {
  const b = display.bounds
  const win = new BrowserWindow({
    x: b.x, y: b.y, width: b.width, height: b.height,
    title: TITLE,
    show: false, frame: false, transparent: true, backgroundColor: '#00000000', hasShadow: false,
    resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false,
    focusable: false, skipTaskbar: true, alwaysOnTop: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, spellcheck: false },
  })
  win.setIgnoreMouseEvents(true)
  win.setAlwaysOnTop(true, 'screen-saver')
  win.setContentProtection(hiddenFromCapture)
  win.setVisibleOnAllWorkspaces?.(true)
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', e => e.preventDefault())
  win.once('ready-to-show', () => {
    win.setBounds(b)
    win.showInactive()
    deliver(win, { type: 'start', pill: primary })
  })
  win.on('closed', () => {
    for (const [id, w] of windows) if (w === win) windows.delete(id)
  })
  void win.loadURL(PAGE_URL)
  return win
}

function deliver(win, event) {
  if (win.isDestroyed() || win.webContents.isLoading()) return
  win.webContents.executeJavaScript(`window.voidOverlay(${JSON.stringify({ ...event, texts: texts() })})`, false).catch(() => {})
}

// "Keep the chat in view" (Settings → Agents → Computer Use): Void Code's own window becomes a small window at the top right
// instead of being hidden, stays on top and is left out of screenshots; afterwards it goes back exactly as it was.
let compacted = null
const COMPACT = { width: 440, height: 760, margin: 16 }

function mainWindow() {
  const candidates = BrowserWindow.getAllWindows().filter(w => !w.isDestroyed() && w.getTitle() !== TITLE && w.isVisible() && !w.isMinimized())
  const focused = BrowserWindow.getFocusedWindow()
  if (focused && candidates.includes(focused)) return focused
  return candidates.sort((a, b) => b.getBounds().width * b.getBounds().height - a.getBounds().width * a.getBounds().height)[0] ?? null
}

function compactMain() {
  if (compacted) return
  const win = mainWindow()
  if (!win) return
  compacted = { win, bounds: win.getNormalBounds?.() ?? win.getBounds(), maximized: win.isMaximized(), fullScreen: win.isFullScreen(), onTop: win.isAlwaysOnTop() }
  const wa = screen.getDisplayMatching(win.getBounds()).workArea
  const width = Math.min(COMPACT.width, wa.width - 2 * COMPACT.margin)
  const height = Math.min(COMPACT.height, wa.height - 2 * COMPACT.margin)
  if (compacted.fullScreen) win.setFullScreen(false)
  if (compacted.maximized) win.unmaximize()
  win.setBounds({ x: wa.x + wa.width - width - COMPACT.margin, y: wa.y + COMPACT.margin, width, height }, true)
  win.setAlwaysOnTop(true, 'floating')
  win.setContentProtection(hiddenFromCapture)
}

function restoreMain() {
  const c = compacted
  compacted = null
  if (!c || c.win.isDestroyed()) return
  c.win.setContentProtection(false)
  c.win.setAlwaysOnTop(c.onTop)
  c.win.setBounds(c.bounds, true)
  if (c.maximized) c.win.maximize()
  if (c.fullScreen) c.win.setFullScreen(true)
}

function start(compact, shared) {
  hiddenFromCapture = !shared
  if (compact) compactMain()
  if (active) return
  active = true
  german = /^de\b/i.test(app.getLocale?.() ?? '')
  const primary = screen.getPrimaryDisplay()
  for (const d of screen.getAllDisplays()) windows.set(d.id, makeWindow(d, d.id === primary.id))
}

function stop() {
  restoreMain()
  if (!active) return
  active = false
  for (const win of windows.values()) deliver(win, { type: 'stop' })
  const closing = [...windows.values()]
  windows.clear()
  setTimeout(() => closing.forEach(w => !w.isDestroyed() && w.destroy()), 420)
}

/** An action at a point in physical screen pixels: the display under it shows the cursor, the others hide theirs. */
function action(event) {
  if (!active) return
  let target = null
  let local = null
  if (event.x != null) {
    const dip = process.platform === 'win32' ? screen.screenToDipPoint({ x: event.x, y: event.y }) : { x: event.x, y: event.y }
    target = screen.getDisplayNearestPoint(dip)
    local = { x: dip.x - target.bounds.x, y: dip.y - target.bounds.y }
    if (event.x2 != null) {
      const dip2 = process.platform === 'win32' ? screen.screenToDipPoint({ x: event.x2, y: event.y2 }) : { x: event.x2, y: event.y2 }
      local.x2 = dip2.x - target.bounds.x
      local.y2 = dip2.y - target.bounds.y
    }
  }
  for (const [id, win] of windows) {
    if (!target) deliver(win, { type: 'action', kind: event.kind, label: label(event) })
    else if (id === target.id) deliver(win, { type: 'action', kind: event.kind, x: local.x, y: local.y, x2: local.x2, y2: local.y2, label: label(event) })
    else deliver(win, { type: 'hide-cursor' })
  }
}

/** A thread waits for an approval card that Void Code's window shows itself (Antigravity): its taskbar button flashes. */
function attention() {
  const wins = BrowserWindow.getAllWindows().filter(w => !w.isDestroyed() && w.getTitle() !== TITLE)
  const win = wins.sort((a, b) => b.getBounds().width * b.getBounds().height - a.getBounds().width * a.getBounds().height)[0]
  if (win && !win.isFocused()) win.flashFrame(true)
}

function onEvent(event) {
  if (event.type === 'start') start(event.compact === true, event.shared === true)
  else if (event.type === 'stop' || event.type === 'idle') stop()
  else if (event.type === 'action') action(event)
  else if (event.type === 'ask') attention()
}

// ---- following the service ----

// The service pings every 20 s; a connection that stays silent much longer is dead (the server hung or went away
// without closing it).
const SILENCE_MS = 50_000

/**
 * Follows the service until the connection ends, then gives back the screen marks and connects again: also after
 * Void Code's server crashed or restarted, when the stream just stops without a proper end (and the service has a
 * new token). `options` is for tests: port, token file, delays, and `closed` to stop for good.
 */
function connect(options = {}) {
  const port = options.port ?? PORT
  if (port === null) return
  const tokenFile = options.tokenFile ?? TOKEN_FILE
  const again = ms => {
    if (options.closed) return
    setTimeout(() => connect(options), options.retryMs ?? ms)
  }
  if (options.closed) return
  let token = ''
  try {
    token = fs.readFileSync(tokenFile, 'utf8').trim()
  } catch {}
  if (!token) return void again(5000)
  let over = false
  let silence = null
  // Exactly once per connection, whichever of error, end, close or silence comes first.
  const finish = ms => {
    if (over) return
    over = true
    clearTimeout(silence)
    stop()
    again(ms)
  }
  let req = null
  // Also a server that takes the connection but never answers counts as silent.
  const alive = () => {
    clearTimeout(silence)
    silence = setTimeout(() => {
      req?.destroy()
      finish(2000)
    }, options.silenceMs ?? SILENCE_MS)
  }
  req = http.get({ host: '127.0.0.1', port, path: '/v1/overlay', headers: { 'x-void-token': token } }, res => {
    res.on('error', () => {})
    res.on('end', () => finish(2000))
    res.on('close', () => finish(2000))
    if (res.statusCode !== 200) {
      res.resume()
      return void finish(5000)
    }
    alive()
    res.setEncoding('utf8')
    let buffer = ''
    res.on('data', chunk => {
      alive()
      buffer += chunk
      let i
      while ((i = buffer.indexOf('\n\n')) >= 0) {
        const block = buffer.slice(0, i)
        buffer = buffer.slice(i + 2)
        const data = block.split('\n').filter(l => l.startsWith('data: ')).map(l => l.slice(6)).join('\n')
        if (!data) continue
        try {
          options.onEvent ? options.onEvent(JSON.parse(data)) : onEvent(JSON.parse(data))
        } catch (error) {
          console.error('[void] computer-use overlay:', error)
        }
      }
    })
  })
  alive()
  req.on('error', () => finish(5000))
  req.on('close', () => finish(2000))
}

module.exports = { connect }

if (process.platform === 'win32') app.whenReady().then(() => setTimeout(connect, 1500))
