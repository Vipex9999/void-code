// The bench of Computer Use's engine (tools/computer-use-bench.mjs) without its engine and its window: a made-up desktop
// answers in their place, so that a run on GitHub tests the engine and not the bench. Nothing here moves a mouse.
import './lib/isolate.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import { execFile } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { compiler } from '../features/computer-use/engine/windows.mjs'
import { createService } from '../features/computer-use/service.mjs'
import { caseIds, median, runBench, summary, takeNext } from '../../tools/computer-use-bench.mjs'

const ROOT = path.join(import.meta.dirname, '..', '..')
const BENCH = path.join(ROOT, 'tools', 'computer-use-bench.mjs')
const run = (program, args, options = {}) => new Promise(resolve => execFile(program, args, { windowsHide: true, ...options }, (error, stdout, stderr) => resolve({ code: error ? (error.code ?? 1) : 0, stdout, stderr })))

// [name of the part, role, name on the list, place in the window]; the window's texts are those of TestWindow.cs.
const PARTS = [
  ['menu-entry', 'menuitem', 'Entry', [0, 0, 50, 20]], ['menu-help', 'menuitem', 'Help', [50, 0, 50, 20]],
  ['save', 'button', 'Save', [20, 40, 100, 30]], ['first-delete', 'button', 'Delete', [130, 40, 100, 30]], ['second-delete', 'button', 'Delete', [240, 40, 100, 30]],
  ['disabled', 'button', 'Not now', [350, 40, 100, 30]], ['under', 'button', 'Under', [460, 40, 100, 30]], ['moving', 'button', 'Moving target', [20, 320, 100, 30]], ['open', 'button', 'Open late', [570, 40, 100, 30]],
  ['title', 'textbox', 'Title', [110, 90, 400, 24]], ['password', 'textbox', 'Password', [110, 124, 400, 24]], ['notes', 'document', 'Notes', [110, 158, 400, 90]],
  ['row-remove', 'button', 'Remove', [300, 382, 160, 34]], ['row', 'listitem', 'Invoice 17', [240, 376, 280, 48]],
  ['read-only', 'checkbox', 'Read only', [110, 262, 120, 24]], ['color', 'combobox', 'Color', [240, 262, 150, 24]],
]
const DIALOG = [['entry-title', 'textbox', 'Title', [90, 20, 260, 24]], ['entry-code', 'textbox', 'Code', [90, 54, 260, 24]], ['entry-save', 'button', 'Save', [184, 98, 80, 28]], ['entry-cancel', 'button', 'Cancel', [270, 98, 80, 28]]]
const OPENS_MS = 400 // so late the dialog opens
const MOVE_MS = 10 // so often the user's hand moves the mouse, and presses at every seventh

/**
 * The engine and the test windows in one: what is clicked in it happens in it. `misses`: clicks arrive elsewhere;
 * `vanishes`: the first window an engine shows is gone (Windows' rule for programs that were started without a window);
 * `drifts`: a click lands where the user moved the mouse meanwhile; `swallows`: what the user presses during a click is lost;
 * `clings`: it holds the user's mouse for too long; `grabs`: while it waits with the pointer on a button, the user's hand and
 * presses go on from there; `forgets`: after a click the pointer is where it clicked, and so is what the user presses;
 * `sticks`: the engine's presses are never let go.
 */
function desktop({ misses = false, vanishes = false, drifts = false, swallows = false, clings = false, grabs = false, forgets = false, sticks = false } = {}) {
  const open = [] // back to front
  let loan = null // while the engine has the pointer: { home: where the user's hand is, held: its moves are held back, moved }
  let last = 100, refs = 0, focus = null
  let pointer = [5, 5]
  const inside = ([x, y, w, h], [px, py]) => px >= x && py >= y && px < x + w && py < y + h
  const shift = (w, [x, y, width, height]) => [w.at[0] + x, w.at[1] + y, width, height]
  const part = (w, [id, role, name, place], more = {}) => ({ id, role, name, place: shift(w, place), window: w, ref: ++refs, text: '', ...more })
  const tell = (w, event, more = {}) => w.events.push({ event, ...more })
  const visible = w => (w.dead || w.minimized || w.vanished ? [] : w.parts.filter(p => p.shown !== false))
  const all = () => open.filter(w => !w.dead).flatMap(visible)
  const at = point => {
    for (const w of [...open].reverse()) {
      if (w.dead || w.overlay || !inside(w.place, point)) continue
      return { window: w, part: visible(w).find(p => inside(p.place, point)) ?? null }
    }
    return { window: null, part: null }
  }
  const rows = (w, from) => {
    w.parts = w.parts.filter(p => !/^row-\d/.test(p.id))
    for (let i = 0; i < 20; i++) w.parts.push(part(w, [`row-${from + i}`, 'listitem', `Row ${from + i}`, [540, 90 + i * 16, 290, 16]]))
  }
  const family = hwnds => open.filter(w => !w.dead && (hwnds.includes(w.hwnd) || hwnds.includes(w.owner?.hwnd)))
  const clickable = p => [[2, 2], [1, 2], [3, 2]].map(([a, b]) => [p.place[0] + Math.floor((p.place[2] * a) / 4), p.place[1] + Math.floor((p.place[3] * b) / 4)]).find(point => at(point).window === p.window)
  const line = p => ({ ref: `e${p.ref}`, role: p.role, name: p.name, x: p.place[0], y: p.place[1], w: p.place[2], h: p.place[3], hwnd: p.window.hwnd, state: [(p.id === 'disabled' || p.window.blocked) && 'disabled', focus === p && 'focused', /password|code/.test(p.id) && 'password', p.id === 'read-only' && 'checked'].filter(Boolean).join(' ') })

  const openLate = w => setTimeout(() => {
    const dialog = { hwnd: ++last, at: [200, 200], place: [200, 200, 370, 140], events: [], owner: w }
    dialog.parts = DIALOG.map(d => part(dialog, d))
    w.blocked = true
    open.push(dialog)
    tell(w, 'dialog', { hwnd: dialog.hwnd })
  }, OPENS_MS)

  function press(point, { button = 'left', ...who } = {}) {
    if (misses) point = [point[0], point[1] + 400]
    const { window: w, part: p } = at(point)
    if (!w) return
    const top = w.owner ?? w
    tell(top, 'mouse', { part: p?.id === 'menu-entry' ? 'menu' : (p?.id ?? 'window'), x: point[0], y: point[1], ms: performance.now(), button, engine: false, hand: null, ...who })
    if (!sticks || !who.engine) tell(top, 'up', { button, engine: false, hand: null, ...who })
    if (!p || p.id === 'disabled' || w.blocked || button !== 'left') return
    if (/^(textbox|document)$/.test(p.role)) focus = p
    else if (p.id === 'menu-entry') { if (!w.parts.some(x => x.id === 'DropDown')) w.parts.push(part(w, ['DropDown', 'menuitem', 'New entry...', [0, 20, 100, 20]])) }
    else if (p.id === 'DropDown') {
      w.parts = w.parts.filter(x => x !== p)
      tell(w, 'click', { part: 'menu-new' })
      openLate(w)
    } else if (/^entry-(save|cancel)$/.test(p.id)) {
      if (p.id === 'entry-save') tell(top, 'saved', { title: w.parts[0].text })
      w.dead = true
      top.blocked = false
      tell(top, 'closed')
    } else {
      tell(w, 'click', { part: p.id })
      if (p.id === 'open') openLate(w)
    }
  }

  // What the engine keeps of the screen for the model (engine/Pictures.cs): here everything drawn, back to front.
  const drawn = () => open.filter(w => !w.dead && !w.overlay).flatMap(w => [{ place: w.place, look: `${w.hwnd}` }, ...visible(w).map(p => ({ place: p.place, look: `${p.ref} ${p.name} ${p.text} ${focus === p}` }))])
  const key = d => `${d.place} ${d.look}`
  const within = ([x, y, w, h], [px, py, pw, ph]) => px >= x && py >= y && px + pw <= x + w && py + ph <= y + h
  const pictures = () => {
    let seen = null, held = null, fresh = null
    const take = number => { if (number && held?.number === number) [seen, held] = [held.drawn, null] }
    const picture = Buffer.from('picture').toString('base64')
    return {
      capture(a) {
        take(a.seen)
        const now = drawn()
        const frame = { x: 0, y: 0, screenWidth: 1920, screenHeight: 1080, width: a.width, height: a.height }
        const before = a.after ? (held?.number === a.after ? held.drawn : null) : seen
        if (a.hold && a.changes && before) {
          const [had, has] = [new Set(before.map(key)), new Set(now.map(key))]
          const changed = [...before.filter(d => !has.has(key(d))), ...now.filter(d => !had.has(key(d)))].map(d => d.place)
          if (changed.length) fresh = { number: a.hold, drawn: now, before }
          return { changed, ...frame }
        }
        if (a.hold) held = { number: a.hold, drawn: now }
        else [seen, held] = [now, null]
        return { data: picture, ...frame }
      },
      give(a) {
        const given = d => (a.parts ?? [[0, 0, 1920, 1080]]).some(part => within(part, d.place))
        held = { number: a.hold, drawn: [...fresh.before.filter(d => !given(d)), ...fresh.drawn.filter(given)] }
        return { pictures: (a.parts ?? [null]).map(() => picture) }
      },
      patch(a) {
        take(a.seen)
        const there = list => list.filter(d => inside(d.place, [a.x, a.y])).map(key).sort().join('|')
        return seen ? { known: true, same: there(seen) === there(drawn()) } : { known: false }
      },
    }
  }

  const handBack = () => { [pointer, loan] = [loan.home, null] }

  /** TestWindow.exe --hand: moves the mouse on and on around its place, and presses. */
  function handOn(w) {
    const hand = { on: false, clicks: false, mine: [0, 0], moves: 0, kept: 0, longest: 0, presses: 0, step: 7 }
    let since = 0, kept = null, waiting = []
    // Time on this desktop is counted in moves of the hand: on a slow machine a click then holds no more of them than on
    // a fast one, and the user does not suddenly press during each.
    hand.after = ms => new Promise(resolve => waiting.push({ left: Math.ceil(ms / MOVE_MS), resolve }))
    const timer = setInterval(() => {
      if (hand.on && !w.dead) move()
      waiting = waiting.filter(x => (hand.on && !w.dead && --x.left > 0) || x.resolve())
      if (w.dead) clearInterval(timer)
    }, MOVE_MS)
    const move = () => {
      if (hand.mine[0] < w.place[0]) hand.step = 7
      if (hand.mine[0] > w.place[0] + w.place[2]) hand.step = -7
      hand.moves++
      hand.go(hand.step)
      if (hand.clicks && hand.moves % 7 === 0) hand.press()
    }
    hand.go = step => {
      hand.mine[0] += step
      if (drifts) return void (pointer = [...hand.mine])
      if (!loan) return void (pointer = [pointer[0] + step, pointer[1]])
      loan.home = [loan.home[0] + step, loan.home[1]]
      loan.moved = true
      if (grabs && !loan.held) return void (pointer = [pointer[0] + step, pointer[1]])
      if (!loan.held) return handBack()
      if (kept !== loan) [kept, since] = [loan, hand.moves]
      hand.kept++
      hand.longest = Math.max(hand.longest, (hand.moves - since) * MOVE_MS)
    }
    hand.press = () => {
      tell(w, 'press', { n: ++hand.presses, x: hand.mine[0], y: hand.mine[1], ms: performance.now() })
      const held = loan?.held
      if (loan && !(grabs && !held)) handBack()
      if (!held || !swallows) press(pointer, { hand: hand.presses })
    }
    return hand
  }

  const moves = () => (open.some(w => w.wander && !w.dead) ? { changed: true, settled: false, ms: 1010 } : { changed: false, settled: true, ms: 255 })
  const describe = w => w && { hwnd: w.hwnd, exe: 'TestWindow.exe', path: 'C:/TestWindow.exe', title: 'Void Code test window', class: 'Form', minimized: w.minimized === true }
  const named = (hwnds, change) => open.filter(w => hwnds.includes(w.hwnd)).forEach(change)
  const answers = {
    ping: () => ({ pong: true }),
    arm: a => ({ armed: a.on }),
    activate: a => (named([a.hwnd], w => { w.minimized = false }), { activated: true }),
    screens: () => ({ screens: [{ index: 0, x: 0, y: 0, w: 1920, h: 1080 }] }),
    hide: a => (named(a.hwnds, w => { w.minimized = true }), {}),
    minimize: a => (named(a.hwnds, w => { w.minimized = true }), {}),
    restore: a => (named(a.hwnds, w => { w.minimized = false }), {}),
    windows: () => ({ windows: open.filter(w => !w.dead && !w.vanished && !w.owner && !w.overlay).map(describe).reverse() }),
    foreground: () => ({ window: describe(open.findLast(w => !w.dead && !w.overlay)) }),
    at: a => ({ window: describe(at([a.x, a.y]).window) }),
    cursor: () => ({ x: pointer[0], y: pointer[1] }),
    move: a => ((pointer = [a.x, a.y]), (loan = null), {}),
    // As VoidComputer.cs does it: an app that is busy is waited for, but its click is not made without another look.
    click: async a => {
      const moving = open.find(w => w.hand?.on && !w.dead)?.hand
      const lend = held => {
        loan ??= { home: pointer }
        loan.held = held
        pointer = [a.x, a.y]
      }
      const ours = () => { for (let i = 0; i < (a.count ?? 1); i++) press(drifts ? pointer : [a.x, a.y], { button: a.button, engine: true }) }
      if (moving) {
        lend(false)
        await moving.after(30) // it waits until the app rests, and the hand is free
        if (grabs) loan.home = [...moving.mine]
        lend(true)
        const mine = loan
        const heldMs = clings ? 200 : 12
        await moving.after(heldMs)
        const theirs = loan !== mine
        if (!theirs) ours()
        if (loan) handBack()
        return { pressed: !theirs, reason: theirs ? 'user' : null, heldMs, user: { x: pointer[0], y: pointer[1] } }
      }
      const meant = a.hwnd && open.find(w => w.hwnd === a.hwnd)
      if (meant?.silent) {
        for (const until = Date.now() + 1000; meant.silent && Date.now() < until; ) await new Promise(resolve => setTimeout(resolve, 10))
        if (!drifts) return { pressed: false, reason: meant.silent ? 'busy' : 'late' }
      }
      if (meant && at([a.x, a.y]).window !== meant) return { pressed: false, reason: 'window' }
      ours()
      if (!drifts) lend(false) // it stays there until the hand wants it
      if (forgets) loan = null
      if (loan && a.back) handBack()
      return { pressed: true, reason: null, heldMs: 0, user: a.back && !loan ? { x: pointer[0], y: pointer[1] } : null }
    },
    scroll: async a => {
      const moving = open.find(w => w.hand?.on && !w.dead)?.hand
      for (let i = 0; i < a.amount; i++) {
        tell(at([a.x, a.y]).window, 'wheel', { x: a.x, y: a.y, engine: true })
        await moving?.after(10)
      }
      if (moving) return { heldMs: 1, user: { x: pointer[0], y: pointer[1] } }
      loan ??= { home: pointer }
      pointer = [a.x, a.y]
      if (forgets) loan = null
      if (loan && a.back) handBack()
      return { heldMs: 0, user: a.back && !loan ? { x: pointer[0], y: pointer[1] } : null }
    },
    // A Tab leads from Title to Password, as late as "lag" says; the app answers nothing meanwhile.
    type: a => {
      focus.text += a.text.replace('\t', '')
      const w = focus.window
      if (!a.text.endsWith('\t')) return {}
      w.silent = w.lag > 200
      setTimeout(() => { focus = w.parts.find(p => p.id === 'password'); w.silent = false }, w.lag ?? 0)
      return {}
    },
    key: a => {
      if (a.combo === 'ctrl+a') { focus.text = ''; return {} }
      const w = open.find(x => x.parts.some(p => p.role === 'listitem') && !x.dead)
      if (a.combo === 'End') { rows(w, 981); tell(w, 'click', { part: 'row-1000' }) }
      return {}
    },
    settle: async a => {
      if (!(a.firstMs > 1000)) return moves()
      await new Promise(resolve => setTimeout(resolve, OPENS_MS * 1.5))
      return { changed: true, settled: true, ms: 900 }
    },
    elements(a) {
      const windows = family(a.hwnds)
      const silent = windows.filter(w => w.silent).map(w => w.hwnd)
      const found = windows.filter(w => !w.silent).flatMap(visible).filter(p => at([p.place[0] + p.place[2] / 2, p.place[1] + p.place[3] / 2]).window === p.window && p.name.toLowerCase().includes(a.find ?? ''))
      return { elements: found.map(line), total: found.length, covered: 0, complete: !silent.length, silent, ms: 12, nodes: 40, calls: 9 }
    },
    locate(a) {
      const known = a.ref && all().find(p => `e${p.ref}` === a.ref)
      if (a.focused && focus?.window.silent) return { found: false, reason: 'silent' }
      if (a.focused && !focus) return { found: false, reason: 'missing' }
      const answer = p => ({ ...line(p), ...(a.value && !/password|code/.test(p.id) ? { value: p.text } : {}), found: true })
      if (a.focused) return answer(focus)
      if (a.x !== undefined) return answer(at([a.x, a.y]).part)
      if (a.ref && !known) return { found: false, reason: 'gone' }
      if (known?.window.silent) return { found: false, reason: 'silent' }
      if (known && known.was && known.was !== known.name) return { ...line(known), found: false, reason: 'changed' }
      let found = known ? [known] : family(a.hwnds).flatMap(visible).filter(p => p.name.replace('...', '').toLowerCase() === a.name.toLowerCase() && (!a.role || p.role === a.role))
      if (found.length > 1) found = found.filter(p => !p.window.blocked)
      if (found.length > 1) return { found: false, reason: 'several', candidates: found.map(line) }
      const [p] = found
      if (!p) return { found: false, reason: 'missing' }
      if (p.id === 'disabled') return { found: false, reason: 'disabled' }
      if (p.id === 'moving' && p.window.wander) return { found: false, reason: 'moving' }
      const point = clickable(p)
      return point ? { ...answer(p), at: point, confirmed: true } : { found: false, reason: 'covered', by: { hwnd: at([p.place[0] + p.place[2] / 2, p.place[1] + p.place[3] / 2]).window.hwnd } }
    },
  }

  function openWindow(args) {
    const option = name => (args.includes(name) ? args[args.indexOf(name) + 1] : null)
    const w = { hwnd: ++last, events: [], at: (option('--at') ?? '60,40').split(',').map(Number), parts: [] }
    if (option('--cover')) w.place = option('--cover').split(',').map(Number)
    else if (option('--hand')) Object.assign(w, { overlay: true, place: option('--hand').split(',').map(Number) }, { hand: handOn(w) })
    else if (args.includes('--overlay')) Object.assign(w, { overlay: true, place: [0, 0, 1920, 1080] })
    else {
      w.place = [...w.at, 860, 560]
      w.parts = PARTS.filter(p => args.includes('--row') || !/^row/.test(p[0])).map(p => part(w, p))
      rows(w, 1)
      w.parts.find(p => p.id === 'password').text = 'not to be read'
    }
    open.push(w)
    const save = () => w.parts.find(p => p.id === 'save')
    const parts = Object.fromEntries([...w.parts.map(p => [p.id, p.place]), ['rows', shift(w, [540, 90, 290, 330])]])
    setTimeout(() => tell(w, 'ready', { hwnd: w.hwnd, ...(w.parts.length ? { parts } : { place: w.place }) }), 5)
    const send = command => {
      const [what, value] = command.split(' ')
      if (w.hand) {
        const { hand } = w
        if (what === 'where') {
          tell(w, 'where', { x: pointer[0], y: pointer[1], off: Math.abs(pointer[0] - hand.mine[0]), moves: hand.moves, kept: hand.kept, longest: hand.longest, presses: hand.presses })
          return void (hand.mine = [...pointer])
        }
        if (what === 'move') Object.assign(hand, { on: value === 'on', mine: [...pointer] })
        if (what === 'clicks') hand.clicks = value === 'on'
        if (what === 'press') hand.press()
        if (what === 'nudge') hand.go(Number(value.split(',')[0]))
      }
      if (what === 'wander') w.wander = value === 'on'
      if (what === 'slow') w.silent = value === 'on'
      if (what === 'rename') Object.assign(save(), { was: 'Save', name: 'Delete all' })
      if (what === 'rebuild') { w.parts = w.parts.filter(p => p.id !== 'save'); w.parts.push(part(w, PARTS[2])) }
      if (what === 'freeze') { w.silent = true; setTimeout(() => { w.silent = false; tell(w, 'thawed') }, Number(value) > 5000 ? 1500 : 600) }
      if (what === 'lag') w.lag = Number(value)
      if (what === 'state') return tell(w, 'state', { texts: { title: w.parts.find(p => p.id === 'title').text }, secret: w.parts.find(p => p.id === 'password').text.length })
      tell(w, 'done', { command })
    }
    let taken = 0
    return { events: w.events, send, kill: () => { w.dead = true }, next: takeNext(w.events, () => taken, n => { taken = n }) }
  }
  const newEngine = () => {
    const own = { ...answers, ...pictures() }
    let shows = 0
    if (vanishes) own.activate = a => (named([a.hwnd], w => { w.vanished = !shows++ }), { activated: true })
    return { call: async (cmd, args = {}) => { if (!own[cmd]) throw new Error(`unknown command: ${cmd}`); return { ok: true, ...(await own[cmd](args)) } } }
  }
  const engine = newEngine()
  // Computer Use's own service in front of the same desktop: its engine's program is a stand-in of its own.
  const newService = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'void-cu-bench-service-'))
    const exe = path.join(dir, 'engine')
    fs.writeFileSync(exe, '')
    const clicks = []
    const spawnEngine = () => {
      const mine = newEngine()
      const proc = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null, kill() {} })
      const say = message => proc.stdout.write(`${JSON.stringify(message)}\n`)
      readline.createInterface({ input: proc.stdin }).on('line', line => {
        const { id, cmd, ...args } = JSON.parse(line)
        mine.call(cmd, args).then(answer => (cmd === 'click' && clicks.push(answer), say({ id, ...answer })), error => say({ id, ok: false, error: error.message }))
      })
      proc.stdin.on('end', () => { proc.exitCode = 0; proc.emit('exit') })
      say({ ready: true, protocol: 2, platform: 'win32', scope: 'screen', can: { elements: true, settle: true, hideOthers: true, clipboard: true } })
      return proc
    }
    const service = createService({ engineExe: () => exe, spawnEngine, enabled: () => true, dataDir: path.join(dir, 'data'), t3Db: null, sameAnswerMs: 0 })
    service.grant('bench', [{ found: true, name: 'Test window', exes: ['testwindow.exe'], tier: 'full' }], {})
    return {
      run: (name, args) => service.runTool('bench', name, args),
      clicks,
      close: async () => {
        await service.release('bench')
        await service.metricsWritten()
        service.stopEngine()
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
      },
    }
  }
  return { engine, openWindow, newService, freshEngine: () => ({ ...newEngine(), stop() {} }) }
}

async function bench(options, desk = desktop()) {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'void-cu-bench-'))
  const log = []
  try {
    const results = await runBench({ ...desk, out, about: { windows: 'made up' }, log: line => log.push(line), repeat: 3, ...options })
    const read = name => fs.readFileSync(path.join(out, name), 'utf8')
    return { results, log: log.join('\n'), files: fs.readdirSync(out), json: JSON.parse(read('results.json')), summary: read('summary.md'), trace: read('engine.jsonl') }
  } finally {
    fs.rmSync(out, { recursive: true, force: true, maxRetries: 3 })
  }
}

test('every case of the bench passes on a desktop where everything works', async () => {
  const apps = [{ name: 'Notepad', start: async () => 1 }, { name: 'Edge', start: async () => { throw new Error('Edge is not here') } }]
  const r = await bench({ apps })
  assert.deepEqual(r.results.filter(c => !c.ok).map(c => `${c.id}: ${c.error}`), [])
  assert.deepEqual(r.results.map(c => c.id), caseIds)
  assert.match(r.summary, new RegExp(`all ${caseIds.length} cases passed`))
  for (const id of ['entry', 'onecall']) assert.equal(r.json.results.find(c => c.id === id).figures['times in a row'], 3)
  assert.match(r.json.results.find(c => c.id === 'apps').figures.Edge, /not measured: Edge is not here/)
})

test('a click that goes elsewhere: the case fails and says what was expected, what came and what the engine said', async () => {
  const r = await bench({ only: ['warm', 'clicks'] }, desktop({ misses: true }))
  assert.deepEqual(r.results.map(c => [c.id, c.ok]), [['warm', true], ['clicks', false]])
  const [, clicks] = r.json.results
  assert.match(clicks.error, /^expected: a click at \{"name":"Save","role":"button"\} arrives within 5 s; got \[/)
  assert.deepEqual(clicks.engine.slice(-2).map(l => l.cmd), ['locate', 'click'])
  assert.ok(clicks.windows[0].some(e => e.event === 'mouse' && e.part === 'window'), 'where the click went')
  assert.ok(r.files.includes('clicks.jpg') && !r.files.includes('warm.jpg'))
  assert.match(r.summary, /1 of 2 cases failed[\s\S]*\*\*clicks\*\*: expected/)
  assert.match(r.log, /FAILED clicks/)
  assert.ok(r.trace.split('\n').filter(Boolean).every(l => JSON.parse(l)))
})

test('an engine whose first call makes the window vanish: the cases that look at it fail', async () => {
  const r = await bench({ only: ['first', 'list'] }, desktop({ vanishes: true }))
  assert.deepEqual(r.results.map(c => c.ok), [false, false])
  assert.match(r.results.find(c => c.id === 'first').error, /brought to the front: the window is on the screen; got no window/)
})

test('an engine that clicks where the user moved the mouse: the case for a busy app fails', async () => {
  const r = await bench({ only: ['busy'] }, desktop({ drifts: true }))
  assert.match(r.json.results[0].error, /^expected: only Save is pressed; got \{"pressed":\["first-delete"\]/)
})

test('an engine that lets a moving hand take the pointer along, swallows its presses or holds it for too long: the cases for the hand fail', async () => {
  const error = async (id, options) => (await bench({ only: [id] }, desktop(options))).json.results[0].error
  assert.match(await error('hand', { drifts: true }), /^expected: all of them are on Save, none on Delete; got .*"first-delete"/)
  assert.match(await error('hand', { clings: true }), /^expected: never held for longer than 120 ms/)
  assert.match(await error('wins', { swallows: true }), /^expected: every press of the user \(\d+\) and ours \(\d+\) arrives once, and no other/)
  assert.match(await error('kinds', { sticks: true }), /^expected: every press is let go by the one who pressed, before the next; got /)
  // As the engine was: the pointer waits on Save, and the presses of the user go there.
  assert.match(await error('late', { grabs: true }), /^expected: no press of the user is on what Computer Use aimed at; got .*"part":"save"/)
  assert.match(await error('resting', { forgets: true }), /^expected: after left_click and "press" the pointer is where the hand is/)
})

test('the whole task in one call of the service: a click that goes elsewhere fails the case, with what the service said', async () => {
  const r = await bench({ only: ['onecall'], repeat: 1 }, desktop({ misses: true }))
  assert.deepEqual(r.results.map(c => c.ok), [false])
  const [onecall] = r.json.results
  assert.match(onecall.error, /^expected: all five steps ran; got THE BATCH STOPPED EARLY|^expected: all five steps ran; got Action/)
  assert.equal(onecall.engine.at(-1).service, 'computer_batch')
})

test('an engine that breaks: every case is tried and reported, the results are there', async () => {
  const desk = desktop()
  const r = await bench({ only: ['list', 'overlay'] }, { ...desk, engine: { call: async () => { throw new Error('The computer-use engine stopped. Try again.') } } })
  assert.deepEqual(r.results.map(c => c.ok), [false, false])
  for (const c of r.results) assert.match(c.error, /engine refused activate .*stopped/)
  await assert.rejects(bench({ only: ['nonsense'] }), /no such case: nonsense \(there are list/)
})

test('the time of the list: over the goal is only said, too long or too many questions fails', async () => {
  const fast = async more => {
    const desk = desktop()
    const engine = { call: async (cmd, args) => ({ ...(await desk.engine.call(cmd, args)), ...(cmd === 'elements' ? more : {}) }) }
    return (await bench({ only: ['fast'] }, { ...desk, engine })).json.results[0]
  }
  const over = await fast({ ms: 165, calls: 35 })
  assert.equal(over.ok, true, over.error)
  assert.equal(over.figures['under the goal of 150 ms'], 'no')
  assert.equal((await fast({ ms: 90, calls: 35 })).figures['under the goal of 150 ms'], 'yes')
  assert.match((await fast({ ms: 210, calls: 35 })).error, /expected: a median under 200 ms/)
  assert.match((await fast({ ms: 90, calls: 60 })).error, /expected: at most 40 questions; got 60/)
})

test('figures and texts: the median, and a summary that no text can break', () => {
  assert.equal(median([9, 1, 5]), 5)
  const text = summary({}, [{ id: 'x', title: 'a | b', ok: false, ms: 1500, figures: { f: 'c|d' }, error: 'expected: <b>\nmore' }])
  assert.match(text, /a \\\| b \| 1\.5 s \| f: c\\\|d \|/)
  assert.match(text, /\*\*x\*\*: expected: &lt;b> more/)
})

test('the bench refuses to run anywhere but on GitHub', async () => {
  const out = path.join(os.tmpdir(), `void-cu-bench-never-${process.pid}`)
  const env = { ...process.env }
  delete env.GITHUB_ACTIONS
  const r = await run(process.execPath, [BENCH, out], { env })
  assert.equal(r.code, 1)
  assert.match(r.stderr, /Only for GitHub Actions/)
  assert.ok(!fs.existsSync(out))
  const workflow = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'computer-use-bench.yml'), 'utf8')
  assert.match(workflow, /^on:\n  push:\n    branches: \['probe\/\*\*'\]\n  workflow_dispatch:\n/m, 'only by hand or for a branch pushed to try an engine')
  assert.doesNotMatch(workflow, /secrets\.|^ {2}(schedule|pull_request|pull_request_target|workflow_run):/m)
})

test('the test window compiles, is not started, and is not part of the app', { skip: compiler() ? false : 'needs the C# compiler of Windows' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'void-cu-window-'))
  try {
    const exe = path.join(dir, 'TestWindow.exe')
    const r = await run(compiler(), ['/nologo', '/warnaserror', '/target:winexe', '/r:System.Windows.Forms.dll', '/r:System.Drawing.dll', '/r:System.Web.Extensions.dll', `/out:${exe}`, path.join(ROOT, 'tools', 'computer-use', 'TestWindow.cs')])
    assert.equal(r.code, 0, r.stdout)
    assert.ok(fs.statSync(exe).size > 5000)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})
