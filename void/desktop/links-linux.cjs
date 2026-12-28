// The links on Linux, behind the rules of links.cjs: voidcode:// is Void Code's own, t3code:// only while a sign-in waits
// for the browser, and what was there comes back, also after a crash.
//
// Linux knows no program by its path here, only start entries (<name>.desktop): one says which kinds of links it opens
// (MimeType), and mimeapps.list says which one is asked. T3 Code's own part of the app writes the entry and the line for
// voidcode:// at every start (DesktopLinuxUrlHandler), so nothing is left to do for that link. For a sign-in there is a
// second, hidden entry that names t3code://, because GNOME asks only entries that name the kind themselves, and the
// lasting entry must not. It is taken with xdg-mime and gone again afterwards.
//
// xdg-mime cannot take a line back, so that is done here: only lines that name the hidden entry are touched, and in their
// place comes what stood there before, letter by letter. Every other line stays as it is.
'use strict'
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

const T3_KIND = 'x-scheme-handler/t3code'
const ENTRY = 'dev.vpex.voidcode.desktop'
const SIGN_IN_ENTRY = 'dev.vpex.voidcode.sign-in.desktop'

const runProgram = (command, args) => execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5_000 })
const read = file => {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null
    throw error
  }
}
const absolute = dir => (dir && path.isAbsolute(dir) ? dir : null)

/** The entries a line of mimeapps.list names: "kind=a.desktop;b.desktop;". */
const entriesIn = line => line.slice(line.indexOf('=') + 1).split(';').map(name => name.trim()).filter(Boolean)
const isKind = line => line.slice(0, Math.max(0, line.indexOf('='))).trim() === T3_KIND

/** The lines for t3code://: [{ at, line, isDefault }]. Outside [Default Applications] they only name candidates. */
function linesFor(text) {
  let section = ''
  return text.split('\n').flatMap((line, at) => {
    if (/^\s*\[/.test(line)) section = line.trim()
    return isKind(line) ? [{ at, line, isDefault: section === '[Default Applications]' }] : []
  })
}
const isOurs = ({ line }) => entriesIn(line).includes(SIGN_IN_ENTRY)

/**
 * What installLinks (links.cjs) needs on Linux: { registry, texts, oldLink }. Puts Linux's answers in the place of Electron's own
 * functions for links, which know no way to give one back.
 * @param {object} deps
 * @param {any} deps.app
 * @param {string} [deps.exe]
 * @param {Record<string, string|undefined>} [deps.env]
 * @param {string} [deps.home]
 * @param {(command: string, args: string[]) => string} [deps.run]  throws when the program is not there or fails
 */
function linuxLinks({ app, exe = process.execPath, env = process.env, home = os.homedir(), run = runProgram }) {
  const config = absolute(env.XDG_CONFIG_HOME) ?? path.join(home, '.config')
  const data = absolute(env.XDG_DATA_HOME) ?? path.join(home, '.local', 'share')
  const applications = path.join(data, 'applications')
  // xdg-mime writes the first; older versions wrote the second.
  const lists = [path.join(config, 'mimeapps.list'), path.join(applications, 'mimeapps.list')]
  const everywhere = [data, ...(env.XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(':').filter(path.isAbsolute)].map(dir => path.join(dir, 'applications'))
  const hidden = path.join(applications, SIGN_IN_ENTRY)
  let missing = false

  /** The start entry that opens t3code:// now, '' for none. Throws when that cannot be told. */
  function asked() {
    try {
      const name = run('xdg-mime', ['query', 'default', T3_KIND]).trim()
      missing = false
      return name
    } catch (error) {
      missing = error?.code === 'ENOENT'
      throw new Error(missing ? 'xdg-mime is missing' : `xdg-mime: ${error?.message ?? error}`)
    }
  }

  const entryText = name => {
    for (const dir of everywhere) {
      // "kde-x.desktop" may lie in kde/x.desktop.
      const text = read(path.join(dir, name)) ?? read(path.join(dir, name.replace('-', '/')))
      if (text !== null) return text
    }
    return null
  }

  function refresh() {
    try {
      run('update-desktop-database', [applications])
    } catch {} // not everywhere, and then not needed
  }

  /**
   * Takes the hidden entry out of the lists. `before(file)` is the line that stood there before, null for none. Some
   * desktops also add the entry to the candidates; there only its name goes.
   */
  function replaceOurs(before) {
    for (const file of lists) {
      const text = read(file)
      const found = linesFor(text ?? '')
      const ours = found.filter(isOurs)
      if (ours.length === 0) continue
      const lines = text.split('\n')
      // A line written in a way xdg-mime does not know ("kind = x") stayed where it was.
      let back = found.some(line => line.isDefault && !isOurs(line)) ? null : before(file)
      for (const { at, line, isDefault } of ours) {
        const others = entriesIn(line).filter(name => name !== SIGN_IN_ENTRY)
        lines[at] = isDefault ? back : others.length > 0 ? `${T3_KIND}=${others.join(';')};` : null
        if (isDefault) back = null
      }
      // Written beside it and put in place at once. The list can be a link into a folder of settings the user keeps.
      const real = fs.realpathSync(file)
      const staging = `${real}.${process.pid}.tmp`
      fs.writeFileSync(staging, lines.filter(line => line !== null).join('\n'), { mode: fs.statSync(real).mode & 0o777 })
      fs.renameSync(staging, real)
    }
  }

  const named = () => lists.some(file => linesFor(read(file) ?? '').some(found => found.isDefault && isOurs(found)))
  function dropEntry() {
    if (!fs.existsSync(hidden)) return
    fs.unlinkSync(hidden)
    refresh()
  }

  /** The hidden entry starts the app the way the lasting one does, also from an AppImage. */
  function writeEntry() {
    const own = read(path.join(applications, ENTRY))
    const line = key => new RegExp(`^${key}=.*$`, 'm').exec(own ?? '')?.[0]
    if (!line('Exec')) throw new Error(`${ENTRY} does not say how to start the app`)
    const lines = ['[Desktop Entry]', 'Type=Application', 'Name=Void Code', line('Exec'), line('Icon'), 'Terminal=false', 'NoDisplay=true', 'StartupNotify=false', `MimeType=${T3_KIND};`, '']
    fs.writeFileSync(hidden, lines.filter(text => text !== undefined).join('\n'))
    refresh()
  }

  app.setAsDefaultProtocolClient = scheme => {
    if (scheme !== 't3code') return true
    try {
      writeEntry()
      run('xdg-mime', ['default', SIGN_IN_ENTRY, T3_KIND])
      return asked() === SIGN_IN_ENTRY
    } catch {
      return false
    }
  }
  app.removeAsDefaultProtocolClient = scheme => {
    if (scheme !== 't3code') return false
    registry.clear()
    return true
  }
  app.isDefaultProtocolClient = scheme => scheme === 't3code' && named()
  app.getApplicationInfoForProtocol = async () => {
    const name = asked()
    if (!name) throw new Error('nothing opens t3code://')
    return name === SIGN_IN_ENTRY ? { path: exe, name: 'Void Code' } : { path: name, name: /^Name=(.+)$/m.exec(entryText(name) ?? '')?.[1].trim() ?? name }
  }

  const registry = {
    /** Notes which entry opens the link and the lines that say so; null when there is neither. */
    export(scheme, file) {
      const owner = asked()
      const lines = Object.fromEntries(
        lists.flatMap(list => {
          const found = linesFor(read(list) ?? '').find(line => line.isDefault && !isOurs(line))
          return found ? [[list, found.line]] : []
        }),
      )
      if ((!owner || owner === SIGN_IN_ENTRY) && Object.keys(lines).length === 0) return null
      const text = JSON.stringify({ owner: owner === SIGN_IN_ENTRY ? null : owner, lines }, null, 2)
      fs.writeFileSync(file, text)
      return text
    },
    import(file) {
      const { lines } = JSON.parse(fs.readFileSync(file, 'utf8'))
      // A program that was uninstalled meanwhile gets no link to nowhere.
      replaceOurs(list => (typeof lines?.[list] === 'string' && entriesIn(lines[list]).some(name => entryText(name) !== null) ? lines[list] : null))
    },
    owner: text => ({ command: null, exe: JSON.parse(text).owner || null }),
    clear() {
      replaceOurs(() => null)
      dropEntry()
    },
    mustTake: true,
  }

  /** Why the browser's answer does not get here; `name` is the program that has the link. */
  const texts = {
    why: (name, german) =>
      name
        ? german ? `Dein System öffnet den Link aus dem Browser mit „${name}“.` : `Your system opens the link from the browser with "${name}".`
        : missing
          ? german ? 'Dafür fehlt auf diesem PC das Paket xdg-utils.' : 'The package xdg-utils is missing on this PC.'
          : german ? 'Void Code konnte den Link aus dem Browser auf diesem PC nicht einrichten.' : 'Void Code could not set up the link from the browser on this PC.',
  }
  return { registry, texts, oldLink: false }
}

module.exports = { linuxLinks, ENTRY, SIGN_IN_ENTRY }
