// Windows links, in Electron's main process (copied next to boot.cjs by void/apply-dist.mjs, loaded before the app's own
// main, so it is in place before anything there runs).
//
// voidcode:// is Void Code's own. t3code:// belongs to T3 Code, which may be installed next to it, with one exception:
// the sign-in with GitHub, Google, Apple or Microsoft runs in the browser, and the sign-in service sends the browser
// back to t3code://app/ and to nothing else. So Void Code takes that link while such a sign-in waits, three minutes at
// most, and then puts back exactly what was there. (The window's own address stays t3code://app; that is no Windows link.)
//
// What was there is written down before the link is taken (<data folder>/void/links), so a start after a crash gives it
// back. Only the running app does that: the browser's answer starts a second Void Code for a moment, which must not.
// Should T3 Code start meanwhile, it takes its link back, and then it stays there. And when it cannot be read what was
// there, the link stays untouched, because nobody could give it back: the user signs in with the code by email then.
//
// A copy started for a test (VOID_PORT_BASE) touches no link at all, see ports.cjs.
// Linux follows the same rules with other means: links-linux.cjs.
'use strict'
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

const OWN = 'voidcode'
const T3 = 't3code'
const CALLBACK = 't3code://app/'
// @clerk/electron: opens the browser and answers when the callback is there, after 180 s with an error, and never when
// a second attempt took the place of the first.
const OPEN_CHANNEL = 'clerk:oauth-transport:open'
const CLAIM_MS = 185_000

const isVoidExe = file => typeof file === 'string' && path.win32.basename(file).toLowerCase() === 'void code.exe'

/** What Windows starts for the scheme, from an exported key (.reg text): { command, exe }, null without a command. */
function commandIn(text) {
  const section = /^\[HKEY_CURRENT_USER\\[^\]\r\n]*\\shell\\open\\command\]\r?\n([\s\S]*?)(?=^\[|(?![\s\S]))/im.exec(text)
  if (!section) return null
  const value = /^@="((?:[^"\\]|\\.)*)"/m.exec(section[1])
  // Another type (a value with %variables%): its owner is not known, but it can be put back as it was.
  if (!value) return /^@=/m.test(section[1]) ? { command: null, exe: null } : null
  const command = value[1].replace(/\\(.)/g, '$1')
  const exe = /^\s*(?:"([^"]+)"|(\S+))/.exec(command)
  return { command, exe: exe ? exe[1] ?? exe[2] : null }
}

const CLASSES = 'HKCU\\Software\\Classes'
const reg = (...args) => execFileSync('reg.exe', args, { stdio: 'ignore', windowsHide: true, timeout: 10_000 })

/** The user's part of the registry through reg.exe: exported files keep every value, type and character. */
const windowsRegistry = {
  /** Saves the scheme's key to `file` and returns its text; null when there is none. Throws when that cannot be told. */
  export(scheme, file) {
    const key = `${CLASSES}\\${scheme}`
    try {
      reg('query', key)
    } catch (error) {
      if (typeof error.status !== 'number') throw error // it did not run, or not to its end
      // reg.exe ends the same way for a key that is not there and when it may not read at all (a company's policy). The
      // key above is always there: if that cannot be read either, nothing is known about this one.
      reg('query', CLASSES)
      return null
    }
    reg('export', key, file, '/y')
    const text = fs.readFileSync(file, 'utf16le').replace(/^\ufeff/, '')
    // The key is there. A file that does not show it would read as "nobody has it".
    if (!text.toLowerCase().includes(`\\${scheme}]`.toLowerCase())) throw new Error('the exported key is empty')
    return text
  },
  import(file) {
    reg('import', file)
  },
}

const windowsTexts = {
  /** Why the browser's answer does not get here; `name` is the program that has the link. */
  why: (name, german) =>
    name
      ? german ? `Windows öffnet den Link aus dem Browser mit „${name}“.` : `Windows opens the link from the browser with "${name}".`
      : german ? 'Void Code darf den Link aus dem Browser auf diesem PC nicht einrichten.' : 'Void Code may not set up the link from the browser on this PC.',
}

/**
 * @param {object} deps
 * @param {any} deps.app            Electron's app
 * @param {any} deps.ipcMain
 * @param {string} deps.folder      where the note and the saved key go
 * @param {{ export(scheme: string, file: string): string|null, import(file: string): void }} [deps.registry]
 *   Linux adds owner(text): who has the link by what export() returned, clear(): nothing of the sign-in is left behind,
 *   and mustTake: a link that was not taken is an error.
 * @param {{ why(name: string|null, german: boolean): string }} [deps.texts]
 * @param {boolean} [deps.oldLink]  whether an earlier Void Code may have kept t3code:// here
 * @param {any} [deps.dialog]
 * @param {string} [deps.exe]
 * @param {Record<string, string|undefined>} [deps.env]
 * @param {number} [deps.claimMs]
 * @param {(line: string) => void} [deps.log]
 */
function installLinks({ app, ipcMain, folder, registry = windowsRegistry, texts = windowsTexts, oldLink = true, dialog = null, exe = process.execPath, env = process.env, claimMs = CLAIM_MS, log = line => console.log(`[void] links: ${line}`) }) {
  const set = app.setAsDefaultProtocolClient.bind(app)
  const remove = app.removeAsDefaultProtocolClient.bind(app)
  const isDefault = app.isDefaultProtocolClient.bind(app)
  const journalFile = path.join(folder, 'sign-in.json')
  const savedKey = path.join(folder, 't3code-before.reg')

  // ---- the note about a taken link ----

  const readJournal = () => {
    try {
      const journal = JSON.parse(fs.readFileSync(journalFile, 'utf8'))
      return journal && typeof journal === 'object' ? journal : null
    } catch {
      return null
    }
  }
  const writeJournal = previous => {
    fs.mkdirSync(folder, { recursive: true })
    const tmp = `${journalFile}.${process.pid}.tmp`
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, at: new Date().toISOString(), exe, previous }, null, 2) + '\n')
    fs.renameSync(tmp, journalFile)
  }
  const discard = file => {
    try {
      // Not rmSync: in Node 24.13 it silently leaves files whose path has an umlaut (a user name can).
      fs.unlinkSync(file)
    } catch {}
  }
  const clearJournal = () => {
    registry.clear?.()
    ;[journalFile, savedKey].forEach(discard)
  }

  // ---- taking the link and giving it back ----

  // The sign-in that has the link: { previous: { exe } | null, timer }. A newer one takes over what was there before.
  let current = null

  /**
   * Saves what t3code:// opens now; null when nobody has it, or a Void Code (an earlier version kept it for good).
   * Throws when it cannot be read.
   */
  function remember() {
    fs.mkdirSync(folder, { recursive: true })
    let text
    try {
      text = registry.export(T3, savedKey)
    } catch (error) {
      discard(savedKey) // may be half a file
      throw error
    }
    const owner = text ? (registry.owner ?? commandIn)(text) : null
    if (!owner || isVoidExe(owner.exe)) return null
    return { exe: owner.exe }
  }

  function giveBackTo(previous, ours = exe) {
    try {
      // T3 Code took it back in the meantime.
      if (!isDefault(T3, ours)) return clearJournal()
      // An owner that is gone (uninstalled meanwhile) gets no link to nowhere.
      const there = previous && (!previous.exe || !path.isAbsolute(previous.exe) || fs.existsSync(previous.exe))
      if (there) {
        try {
          registry.import(savedKey)
        } catch (error) {
          log(`the saved link could not be read back: ${error?.message ?? error}`)
          if (previous.exe) set(T3, previous.exe)
        }
      }
      if (isDefault(T3, ours)) remove(T3, ours)
      clearJournal()
    } catch (error) {
      // The note stays, so the next start tries again.
      log(`t3code:// could not be given back: ${error?.message ?? error}`)
    }
  }

  function giveBack(claim) {
    if (!claim || claim !== current) return // a newer sign-in has it now
    clearTimeout(claim.timer)
    current = null
    giveBackTo(claim.previous)
  }

  /** Throws when what is there cannot be saved: then nothing was taken, because nothing could be given back. */
  function take() {
    recover()
    const previous = current && isDefault(T3) ? current.previous : remember()
    const claim = { previous, timer: null }
    writeJournal(previous) // when this fails, the attempt before keeps its time limit
    if (current) clearTimeout(current.timer)
    current = claim
    claim.timer = setTimeout(() => giveBack(claim), claimMs)
    claim.timer.unref?.()
    if (!set(T3) && registry.mustTake) {
      giveBack(claim)
      throw new Error('the system did not take it')
    }
    void checkTaken()
    return claim
  }

  /** The program Windows opens t3code:// with: { path, name }, or null when it names none. */
  const opener = () => Promise.resolve(app.getApplicationInfoForProtocol?.(CALLBACK)).catch(() => null)
  const isThis = info => info?.path?.toLowerCase() === exe.toLowerCase()

  /** The user can have picked a program for the link in Windows itself; that choice wins over ours. */
  async function checkTaken() {
    const info = await opener()
    if (!info?.path || isThis(info) || !current) return
    log(`Windows opens t3code:// with ${info.path}, not with this app`)
    await sayElsewhere(info)
  }

  /** The link was left alone. If it leads here anyway, the sign-in works and there is nothing to say. */
  async function sayNotTaken() {
    const info = await opener()
    if (!isThis(info)) await sayElsewhere(info)
  }

  async function sayElsewhere(info) {
    const german = /^de/i.test(app.getLocale?.() ?? '')
    // A Void Code that is not this one is an earlier version's entry; its name would only confuse.
    const name = info?.path && !isVoidExe(info.path) ? info.name || path.win32.basename(info.path) : null
    await dialog
      ?.showMessageBox?.({
        type: 'info',
        title: 'Void Code',
        message: german ? 'Diese Anmeldung kommt nicht bei Void Code an.' : 'This sign-in will not reach Void Code.',
        detail: `${texts.why(name, german)} ${german ? 'Melde dich stattdessen mit dem Code per E-Mail an.' : 'Sign in with the code by email instead.'}`,
      })
      .catch?.(() => {})
  }

  // ---- at the start, once this is the running app ----

  let recovered = false
  function recover() {
    if (recovered) return
    recovered = true
    const journal = readJournal()
    if (!journal) return
    log('a sign-in was cut off; t3code:// goes back to where it was')
    giveBackTo(journal.previous && typeof journal.previous === 'object' ? journal.previous : null, typeof journal.exe === 'string' ? journal.exe : exe)
  }

  /** Until it had its own link, Void Code kept t3code:// for good: that entry names a program that is gone now. */
  async function dropOldLink() {
    const info = await Promise.resolve(app.getApplicationInfoForProtocol?.(CALLBACK)).catch(() => null)
    const local = env.LOCALAPPDATA
    const old = [exe, local && path.join(local, 'Programs', 't3code', 'Void Code.exe'), info?.path].filter(isVoidExe)
    for (const file of old) {
      if (current || !isDefault(T3, file)) continue
      remove(T3, file)
      log(`removed the old t3code:// link to ${file}`)
    }
  }

  // The sign-in library claims t3code:// at every start: that claim goes to our own link.
  app.setAsDefaultProtocolClient = (protocol, ...rest) => (protocol === T3 ? set(OWN) : set(protocol, ...rest))

  const lock = app.requestSingleInstanceLock.bind(app)
  app.requestSingleInstanceLock = (...args) => {
    const got = lock(...args)
    if (got && !recovered) {
      recover()
      if (oldLink) void app.whenReady().then(dropOldLink).catch(error => log(`old link: ${error?.message ?? error}`))
    }
    return got
  }

  const handle = ipcMain.handle.bind(ipcMain)
  ipcMain.handle = (channel, listener) =>
    handle(
      channel,
      channel !== OPEN_CHANNEL
        ? listener
        : async (...args) => {
            let claim = null
            try {
              claim = take()
            } catch (error) {
              // Without the link the browser's answer goes elsewhere, and the sign-in would only wait for its time limit.
              log(`t3code:// could not be taken: ${error?.message ?? error}`)
              void sayNotTaken()
            }
            try {
              return await listener(...args)
            } finally {
              giveBack(claim)
            }
          },
    )

  app.on('will-quit', () => giveBack(current))
}

module.exports = { installLinks, commandIn, windowsRegistry }

// Only inside Electron on Windows and Linux; the tests drive installLinks with a stand-in.
if (process.versions.electron && (process.platform === 'win32' || process.platform === 'linux') && !process.env.VOID_PORT_BASE) {
  const { app, ipcMain, dialog } = require('electron')
  const { voidHome } = require('./void-home.cjs')
  const system = process.platform === 'linux' ? require('./void-links-linux.cjs').linuxLinks({ app }) : {}
  installLinks({ app, ipcMain, dialog, folder: path.join(voidHome(), 'void', 'links'), ...system })
}
