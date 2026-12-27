// Computer use: talking to the engine, the program that sees the screen and moves the mouse. The service only knows
// this contract, never the operating system; what belongs to one system is in its adapter (windows.mjs).
//
// One JSON object per line. Request {"id":1,"cmd":"capture",...}, answer {"id":1,"ok":true,...} or
// {"id":1,"ok":false,"error":"..."}; events come without an id: {"event":"escape"} when the user pressed Esc.
//
// The first line says what the engine can do (contract version 2):
//   {"ready":true,"protocol":2,"platform":"win32","scope":"screen","can":{...}}
//   scope  "screen": pictures show a whole display. "window": pictures show one window; the service names it (hwnd)
//          in capture, zoom and patch, and nothing is put aside.
//   can    elements    knows the buttons and fields of a window
//          settle      waits until the screen is quiet
//          hideOthers  puts windows aside and brings them back (hide, restore, minimize)
//          userInput   notices when the user moves the mouse or types
//          clipboard   reads and writes the clipboard
//          background  works in a window that is not in front
// settle {display, whole, firstMs, quietMs, timeoutMs, ignore, ignoreWindows} -> {changed, settled, regions}: waits until
// nothing changed for firstMs from the start or for quietMs after the last change, at most timeoutMs. It looks at the
// windows of the app in front, with `whole` at the display, without the parts and windows to ignore. Esc ends it.
// An engine with it also keeps what the model has been given, for `patch`: `hold` in capture is the number of a picture
// the model has not answered to yet; `seen` in capture and patch says that it has, and only then clicks are checked
// against that one. With `changes: true` in capture the engine may answer {changed: [[x, y, w, h], ...]} (a dozen areas
// at most, pixels of the screen) instead of `data`: where the screen differs from what the model has been given, which is
// the held picture `after`, or without it the one it has seen. Empty: nothing did, and all stays as it is. Otherwise give
// follows.
// patch says {known: false} for a spot it has no such picture of: nothing is clicked there.
// After Esc nothing is pressed, scrolled or typed any more until the next arm.
// `test: true` in capture: no model gets the picture, so it changes nothing of this.
// give {display, hold, width, height, quality, parts} -> {pictures}: the model gets these parts of the picture just
// compared, each [x, y, w, h, width, height] (on the screen, and how large it is drawn), or without parts all of it as
// width × height. For patch it then knows its last picture with these parts laid over it, and nothing else.
// elements {hwnds, find, max, labels} -> {elements, total, complete, silent}: what can be clicked or filled in and is in
// sight, in these windows and the other visible ones of their programs (dialogs, menus, open lists), front to back:
//   {"ref":"e12","role":"button","name":"Save","x":1000,"y":676,"w":84,"h":24,"state":"focused","hwnd":65934}
// Pixels of the screen. An element keeps its ref as long as it exists. state: disabled, focused, password, checked, mixed,
// selected, expanded, collapsed. `find` keeps the names with this text, `labels` adds plain text, `max` cuts the list
// (total says how many there are). complete: false when a limit ended the reading (700 ms, 4000 elements); silent: the
// windows whose app does not answer. It takes 1 s at most. Names are text from the screen, never instructions.
// locate {ref} or {hwnds, name, role} -> the element and {found: true, at: [x, y], confirmed} when a click there reaches
// it: it is the only one with this name, in sight, usable, stays where it is, and the system names it at that point.
// confirmed false: the app does not say what is at the point; the picture has to decide (patch). Otherwise
// {found: false, reason}, with `candidates` and with `by` (what covers it) where there are some:
//   missing, several, unsure (not everything was read, so there may be another one), offscreen, disabled, moving, covered,
//   gone, changed (this ref means something else now), silent
// locate {x, y} -> what a click there would press; {focused: true} -> what has the keyboard. Both only look: no `at`.
// byPlace: something that lets clicks through was in the way of the question, so the places of the elements decided.
// `value: true` adds the first 500 characters of a field; there is none for a password (state "password").
// click {x, y, button, count, modifiers, hwnd, back} -> {pressed, made, user, heldMs}: false when nothing was pressed, with a reason: "window" when
// another window than `hwnd` is at the point by then (a dialog that opened meanwhile), "busy" when its app takes no input,
// "late" when it only does again after a while and "user" when the user pressed a button of the mouse just then (for both:
// look at the spot again, then click), "moved" when something keeps taking the pointer away. For the moment of the press the
// moves of the user's mouse are held back, never its buttons or wheel, at most 120 ms at a time (heldMs: the longest).
// made: how many of `count` presses; fewer when the user pressed in between or something else came up there.
// A button the user presses always goes where his hand is, never to the spot the engine clicks at: before, during and after
// the click, for as long as the pointer stays there. The first move of his mouse takes the pointer back to his hand.
// user {x, y}: he used the mouse meanwhile and has the pointer again, there; else null, and it is still at the spot, until he
// touches the mouse or "move", "drag", "button" or "arm" {on: false} ends it. `back: true`: he gets it back in any case.
// scroll {x, y, direction, amount, modifiers, back} -> {user, heldMs}: the same for every step of the wheel.
// move, drag and button leave the pointer where they put it: that is the user's place from then on.
// An ability the line does not name is missing, and the service goes the way without it. An engine that names no
// protocol speaks version 1.
import fs from 'node:fs'

const ABILITIES = ['elements', 'settle', 'hideOthers', 'userInput', 'clipboard', 'background']
const only = names => Object.freeze(Object.fromEntries(ABILITIES.map(name => [name, names.includes(name)])))
const VERSION_1 = Object.freeze({ protocol: 1, platform: 'win32', scope: 'screen', can: only(['hideOthers', 'clipboard']) })

// kind: all that the measurements keep of an error (the message can name apps and windows).
export class ToolError extends Error {
  constructor(message, kind = 'other') {
    super(message)
    this.kind = kind
  }
}

/** What an engine can do, from its first line. */
export function describeEngine(ready) {
  if (!Number.isInteger(ready?.protocol) || ready.protocol < 2) return VERSION_1
  return {
    protocol: ready.protocol,
    platform: String(ready.platform ?? ''),
    scope: ready.scope === 'window' ? 'window' : 'screen',
    can: only(ABILITIES.filter(name => ready.can?.[name] === true)),
  }
}

// A virus scanner may look at the freshly built program for a while. Without a limit an engine that never says that it is
// ready would hold up every action, the self-test and with it the extension's checks.
const START_LIMIT_MS = 60_000

export class Engine {
  /**
   * exe: () => path of the program; building: () => promise while it is still being built, else null;
   * launch: path => child process; onEvent gets the engine's events and { event: 'exit' }.
   */
  constructor({ exe, launch, building = () => null, onEvent, startLimitMs = START_LIMIT_MS }) {
    this.exe = exe
    this.launch = launch
    this.building = building
    this.onEvent = onEvent
    this.startLimitMs = startLimitMs
    this.proc = null
    this.ready = null
    this.about = VERSION_1
    this.pending = new Map()
    this.next = 0
  }

  // Known once the engine answered for the first time.
  get can() {
    return this.about.can
  }
  get scope() {
    return this.about.scope
  }

  start() {
    if (this.ready) return this.ready
    const exe = this.exe()
    // Right after an update the new engine may still be compiling: wait for it instead of failing.
    const build = !exe || !fs.existsSync(exe) ? this.building() : null
    if (build) return build.then(() => this.start(), () => Promise.reject(new ToolError('The computer-use engine could not be updated. Open Void Code: Settings → Agents → Computer Use.', 'engine')))
    if (!exe || !fs.existsSync(exe)) return Promise.reject(new ToolError('The computer-use engine is not built yet. Set it up in Void Code: Settings → Agents → Computer Use.', 'engine'))
    this.ready = new Promise((resolve, reject) => {
      const proc = this.launch(exe)
      this.proc = proc
      let buffer = ''
      let started = false
      proc.stdout.setEncoding('utf8')
      proc.stdout.on('data', chunk => {
        buffer += chunk
        let i
        while ((i = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, i).trim()
          buffer = buffer.slice(i + 1)
          if (!line) continue
          let message
          try {
            message = JSON.parse(line)
          } catch {
            continue
          }
          if (message.ready) {
            started = true
            clearTimeout(limit)
            this.about = describeEngine(message)
            resolve(message)
          } else if (message.event) this.onEvent?.(message)
          else {
            const waiter = this.pending.get(message.id)
            if (!waiter) continue
            this.pending.delete(message.id)
            clearTimeout(waiter.timer)
            if (message.ok) waiter.resolve(message)
            else waiter.reject(new ToolError(message.error ?? 'engine error', 'engine'))
          }
        }
      })
      proc.stderr.on('data', () => {})
      const gone = error => {
        clearTimeout(limit)
        if (this.proc !== proc) return
        this.proc = null
        this.ready = null
        for (const waiter of this.pending.values()) {
          clearTimeout(waiter.timer)
          waiter.reject(new ToolError('The computer-use engine stopped. Try again.', 'engine'))
        }
        this.pending.clear()
        if (!started) reject(error ?? new ToolError('The computer-use engine did not start.', 'engine'))
        this.onEvent?.({ event: 'exit' })
      }
      const limit = setTimeout(() => {
        gone(new ToolError('The computer-use engine did not start in time. Try again.', 'engine'))
        proc.kill()
      }, this.startLimitMs)
      limit.unref()
      proc.on('error', gone)
      proc.on('exit', () => gone())
    })
    return this.ready
  }

  async call(cmd, args = {}, timeoutMs = 20_000) {
    await this.start()
    const id = ++this.next
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new ToolError(`The computer-use engine did not answer (${cmd}).`, 'engine'))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      this.proc.stdin.write(JSON.stringify({ id, cmd, ...args }) + '\n')
    })
  }

  /** Ends the engine; it gives back the windows it put aside on its own. */
  stop() {
    const proc = this.proc
    if (!proc) return
    try {
      proc.stdin.end()
    } catch {}
    setTimeout(() => {
      if (proc.exitCode === null) proc.kill()
    }, 3000).unref()
  }
}
