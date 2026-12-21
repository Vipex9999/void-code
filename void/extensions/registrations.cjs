// Where other programs know Void Code by its place on this computer: the Claude CLI's marketplace and Computer Use
// plugin, Codex's config.toml, the Gemini CLI's and Antigravity's settings. Each names the data folder or the
// executable, so each is wrong once one of them moves.
//
// They are changed as text, one string at a time, never through the programs themselves: `claude plugin marketplace
// remove` would uninstall Void Code's plugins and delete their data (Token Optimizer's whole history), and `add` refuses
// a name it knows. Everything around the string stays: the user's other entries, the order, the formatting, comments,
// line endings and a byte order mark.
//
// Used by the move to Void Code's own folder (void/desktop/move-steps.cjs; plain Node, so no import here but Node's own)
// and at every start of the extension host (host.mjs), which knows only where things are now.
'use strict'
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const MARKETPLACE = 'void-code'
const PLUGIN = 'void-computer'
const PLUGIN_SERVER = 'computer'
const EXE = 'void code.exe'
// What makes a path Void Code's: its place inside the data folder.
const MARKETPLACE_TAIL = ['void', 'marketplace']
const SCRIPT_TAIL = ['void', 'computer-use', 'mcp.mjs']
const LAUNCHER_TAIL = ['void', 'computer-use', 'void-computer-agents.cmd']
const CODEX_BLOCK = /# >>> Void Code computer use[\s\S]*?# <<< Void Code computer use/

// ---- paths ----

const isWindowsPath = p => /^[a-z]:[\\/]/i.test(p) || p.startsWith('\\\\')
/** Comparable form: one kind of slash, no trailing one, on Windows no case. */
const norm = p => {
  const plain = String(p).replace(/[\\/]+/g, '/').replace(/\/$/, '')
  return isWindowsPath(String(p)) ? plain.toLowerCase() : plain
}
const samePath = (a, b) => typeof a === 'string' && typeof b === 'string' && norm(a) === norm(b)
const endsWithTail = (p, tail) => typeof p === 'string' && norm(p).toLowerCase().endsWith(`/${tail.join('/')}`)
/** `root` joined with the tail, with the kind of slash the replaced path has. */
const place = (root, tail, like) => {
  const joined = (isWindowsPath(root) ? path.win32 : path.posix).join(root, ...tail)
  return isWindowsPath(root) && !like.includes('\\') ? joined.replace(/\\/g, '/') : joined
}

// ---- strings inside a JSON text ----

/**
 * Finds the string literals at the given places of a JSON text: `wanted(path)` for a path like ['a', 'b', 0]. Reads
 * comments and trailing commas too. Returns [{ path, start, end, value }] or null when the text is not JSON.
 */
function jsonStrings(text, wanted) {
  const found = new Map()
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0
  const bad = () => {
    throw new SyntaxError(`not JSON at ${i}`)
  }
  const space = () => {
    for (;;) {
      while (/\s/.test(text[i] ?? '')) i++
      if (text.startsWith('//', i)) i = text.indexOf('\n', i) < 0 ? text.length : text.indexOf('\n', i)
      else if (text.startsWith('/*', i)) {
        const end = text.indexOf('*/', i + 2)
        if (end < 0) bad()
        i = end + 2
      } else return
    }
  }
  const string = () => {
    const start = i
    if (text[i] !== '"') bad()
    for (i++; text[i] !== '"'; i++) {
      if (i >= text.length || text[i] === '\n') bad()
      if (text[i] === '\\') i++
    }
    i++
    return { start, end: i, value: JSON.parse(text.slice(start, i)) }
  }
  const value = at => {
    space()
    const c = text[i]
    if (c === '{') {
      i++
      for (space(); text[i] !== '}'; space()) {
        const key = string().value
        space()
        if (text[i++] !== ':') bad()
        // A key that stands twice: the last one counts, as for JSON.parse, so what an earlier one held is forgotten.
        const inside = JSON.stringify([...at, key]).slice(0, -1)
        for (const known of found.keys()) if (known === `${inside}]` || known.startsWith(`${inside},`)) found.delete(known)
        value([...at, key])
        space()
        if (text[i] === ',') i++
        else if (text[i] !== '}') bad()
      }
      i++
    } else if (c === '[') {
      i++
      let n = 0
      for (space(); text[i] !== ']'; space()) {
        value([...at, n++])
        space()
        if (text[i] === ',') i++
        else if (text[i] !== ']') bad()
      }
      i++
    } else if (c === '"') {
      const literal = string()
      if (wanted(at)) found.set(JSON.stringify(at), { path: at, ...literal })
    } else {
      const word = /^(?:true|false|null|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(text.slice(i, i + 64))
      if (!word) bad()
      i += word[0].length
    }
  }
  try {
    value([])
    space()
    if (i < text.length) bad()
  } catch (error) {
    if (error instanceof SyntaxError) return null
    throw error
  }
  return [...found.values()]
}

/** The text with new strings at some places: edits are [{ start, end, value }]. */
function splice(text, edits) {
  let out = text
  for (const edit of [...edits].sort((a, b) => b.start - a.start)) out = out.slice(0, edit.start) + JSON.stringify(edit.value) + out.slice(edit.end)
  return out
}

/** Edits a JSON text: `change(get)` returns [[path, new value]] for strings that are there; null when nothing changes. */
function editJson(text, change) {
  const strings = jsonStrings(text, () => true)
  if (!strings) return { error: 'not plain JSON' }
  const at = where => strings.find(s => JSON.stringify(s.path) === JSON.stringify(where))
  const edits = []
  for (const [where, value] of change(where => at(where)?.value)) {
    const literal = at(where)
    if (literal && literal.value !== value) edits.push({ start: literal.start, end: literal.end, value })
  }
  return edits.length ? { text: splice(text, edits) } : null
}

// ---- files ----

const pauseSync = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
const isLock = error => ['EPERM', 'EBUSY', 'EACCES'].includes(error?.code)

function versionOf(file) {
  const s = fs.statSync(file)
  return { id: `${s.ino}:${s.size}:${s.mtimeMs}`, mode: s.mode & 0o777, readOnly: (s.mode & 0o200) === 0 }
}

/**
 * Changes one text file in one step: read, change, look whether someone else saved meanwhile (a running Claude does),
 * rename over it. `save(file)` runs once before the first write and may keep a copy; its error stops everything.
 * Returns whether the file changed; an error text goes to `log` and the file stays as it is.
 */
function editFile(file, edit, { save, log }) {
  let target
  try {
    // The target of a symlinked file, so the link stays.
    target = fs.realpathSync(file)
  } catch {
    return false
  }
  let saved = false
  let last = null
  for (let attempt = 0; attempt < 20; attempt++) {
    let tmp = null
    let version
    let next
    try {
      version = versionOf(target)
      const raw = fs.readFileSync(target)
      const text = raw.toString('utf8')
      // Not UTF-8 (an editor's own encoding): writing it back would change more than the path.
      if (!Buffer.from(text, 'utf8').equals(raw)) {
        log(`${file}: not UTF-8, left alone`)
        return false
      }
      const result = edit(text)
      if (!result) return false
      if (result.error) {
        log(`${file}: ${result.error}, left alone`)
        return false
      }
      next = result.text
    } catch (error) {
      if (error?.code === 'ENOENT') return false
      last = error
      if (!isLock(error)) break
      pauseSync(100)
      continue
    }
    if (!saved) {
      save(target)
      saved = true
    }
    try {
      tmp = path.join(path.dirname(target), `${path.basename(target)}.void-${process.pid}-${attempt}.tmp`)
      // Owner-only as before: these files can hold keys.
      fs.writeFileSync(tmp, next, { mode: version.mode, flush: true })
      if (process.platform !== 'win32') fs.chmodSync(tmp, version.mode)
      if (versionOf(target).id !== version.id) {
        fs.unlinkSync(tmp)
        continue
      }
      fs.renameSync(tmp, target)
      return true
    } catch (error) {
      last = error
      try {
        // Not rmSync: in Node 24.13 it silently leaves files whose path has an umlaut.
        if (tmp) fs.unlinkSync(tmp)
      } catch {}
      if (!isLock(error) || version.readOnly) break
      pauseSync(100)
    }
  }
  log(`${file}: ${last?.message ?? last ?? 'it kept changing'}`)
  return false
}

/** Real folders below `dir`; links and junctions are not followed. */
function folders(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => path.join(dir, e.name))
  } catch {
    return []
  }
}

// ---- the registrations ----

/**
 * Makes every registration of Void Code name the data folder `to` and the program `newExe`.
 *
 * With `from` and `oldExe` (the move) only entries that name exactly these change, so the same call with the two pairs
 * swapped takes it back. Without them (every start) each entry that is recognisably Void Code's is brought up to date,
 * whatever it named, but only towards files that are there. Entries of anyone else stay, whatever they are called.
 *
 * @param {object} o
 * @param {string} o.home       the user's home folder
 * @param {string|null} [o.from]  the data folder until now
 * @param {string} o.to         the data folder from now on
 * @param {string|null} [o.oldExe]
 * @param {string|null} [o.newExe]
 * @param {Record<string, string|undefined>} [o.env]  CLAUDE_CONFIG_DIR and CODEX_HOME are honoured
 * @param {(file: string) => void} [o.save]  called once per file, before it changes
 * @param {(line: string) => void} [o.log]
 * @param {'marketplace'[]} [o.only]  only the marketplace (ensureClaudeMarketplace)
 * @returns {{ changed: string[] }}
 */
function rewriteRegistrations({ home = os.homedir(), from = null, to, oldExe = null, newExe = null, env = process.env, save = () => {}, log = () => {}, only = null }) {
  if (typeof to !== 'string' || !to) throw new TypeError('rewriteRegistrations needs the data folder (to)')
  const absolute = name => (env[name] && path.isAbsolute(env[name]) ? env[name] : null)
  const claude = absolute('CLAUDE_CONFIG_DIR') ?? path.join(home, '.claude')
  const codex = absolute('CODEX_HOME') ?? path.join(home, '.codex')
  const changed = []
  const edit = (file, change) => {
    if (editFile(file, change, { save, log })) changed.push(file)
  }

  const ready = new Map()
  /** Without `from`, nothing is pointed at a file that is not there (a data folder that is still empty). */
  const targetThere = (tail, ...below) => {
    if (from) return true
    const file = path.join(to, ...tail, ...below)
    if (!ready.has(file)) ready.set(file, fs.existsSync(file))
    return ready.get(file)
  }
  /** The new form of a path inside the data folder; the same when it is not Void Code's, or not the one that moved. */
  const moved = (value, tail, ...below) => {
    if (!endsWithTail(value, tail) || !targetThere(tail, ...below)) return value
    const next = place(to, tail, value)
    if (samePath(value, next)) return value
    return from && !samePath(value, place(from, tail, value)) ? value : next
  }
  const movedMarketplace = value => moved(value, MARKETPLACE_TAIL, '.claude-plugin', 'marketplace.json')
  /** The program next to a script of ours: ours too, whatever its folder. */
  const movedExe = value => {
    if (!newExe || typeof value !== 'string' || samePath(value, newExe)) return value
    if (oldExe) return samePath(value, oldExe) ? newExe : value
    // At a start: an earlier place of Void Code, or a program that is gone.
    return norm(value).toLowerCase().endsWith(`/${EXE}`) || (path.isAbsolute(value) && !fs.existsSync(value)) ? newExe : value
  }

  // 1. The Claude CLI: where the marketplace is, in both of its files.
  edit(path.join(claude, 'plugins', 'known_marketplaces.json'), text =>
    editJson(text, get => {
      if (get([MARKETPLACE, 'source', 'source']) !== 'directory') return []
      return [[MARKETPLACE, 'source', 'path'], [MARKETPLACE, 'installLocation']].filter(where => get(where) !== undefined).map(where => [where, movedMarketplace(get(where))])
    }),
  )
  edit(path.join(claude, 'settings.json'), text =>
    editJson(text, get => {
      const entry = ['extraKnownMarketplaces', MARKETPLACE, 'source']
      return get([...entry, 'source']) === 'directory' && get([...entry, 'path']) !== undefined ? [[[...entry, 'path'], movedMarketplace(get([...entry, 'path']))]] : []
    }),
  )
  if (only?.includes('marketplace')) return { changed }

  // 2. The Computer Use plugin: what starts it. Some versions of the CLI read the marketplace's copy, some their own.
  const pluginConfig = text =>
    editJson(text, get => {
      const server = ['mcpServers', PLUGIN_SERVER]
      const script = get([...server, 'args', 0])
      if (!endsWithTail(script, SCRIPT_TAIL)) return []
      const next = moved(script, SCRIPT_TAIL)
      // An entry of another data folder than the ones asked for keeps its program too.
      if (!samePath(next, place(to, SCRIPT_TAIL, next))) return []
      return [[[...server, 'args', 0], next], [[...server, 'command'], movedExe(get([...server, 'command']))]]
    })
  const roots = [to, ...(from && !samePath(from, to) ? [from] : [])]
  for (const root of roots) edit(path.join(root, ...MARKETPLACE_TAIL, 'plugins', PLUGIN, '.mcp.json'), pluginConfig)
  for (const version of folders(path.join(claude, 'plugins', 'cache', MARKETPLACE, PLUGIN))) edit(path.join(version, '.mcp.json'), pluginConfig)

  // 3. Codex: the block Void Code writes, and only inside it.
  edit(path.join(codex, 'config.toml'), text => {
    const block = CODEX_BLOCK.exec(text)
    if (!block) return null
    const next = codexBlock(block[0], { moved, movedExe, to })
    return next === block[0] ? null : { text: text.slice(0, block.index) + next + text.slice(block.index + block[0].length) }
  })

  // 4. The Gemini CLI and Antigravity, and the copies Antigravity's own profiles hold until their next start.
  const agentConfig = text =>
    editJson(text, get => {
      const edits = []
      for (let i = 0; get(['mcpServers', PLUGIN, 'args', i]) !== undefined; i++) edits.push([['mcpServers', PLUGIN, 'args', i], moved(get(['mcpServers', PLUGIN, 'args', i]), LAUNCHER_TAIL)])
      return edits
    })
  const agentFile = file => {
    // The CLI leaves an empty file before there is any server.
    try {
      if (fs.statSync(file).size === 0) return
    } catch {
      return
    }
    edit(file, agentConfig)
  }
  agentFile(path.join(home, '.gemini', 'config', 'mcp_config.json'))
  agentFile(path.join(home, '.gemini', 'settings.json'))
  for (const root of roots) for (const profile of folders(path.join(root, 'userdata', 'providers', 'antigravity'))) agentFile(path.join(profile, 'config', 'mcp_config.json'))

  return { changed }
}

/** Void Code's block of Codex's config.toml with the script and the program where they are now. */
function codexBlock(block, { moved, movedExe, to }) {
  // TOML strings as Void Code writes them ("...", the same escapes as JSON) and as a TOML editor may ('...').
  const literal = `("(?:[^"\\\\\\r\\n]|\\\\.)*"|'[^'\\r\\n]*')`
  const read = raw => {
    if (raw.startsWith("'")) return raw.slice(1, -1)
    try {
      return JSON.parse(raw)
    } catch {
      return null
    }
  }
  const args = new RegExp(`^(\\s*args\\s*=\\s*\\[\\s*)${literal}`, 'm').exec(block)
  const script = args ? read(args[2]) : null
  if (!endsWithTail(script, SCRIPT_TAIL)) return block
  const next = moved(script, SCRIPT_TAIL)
  if (!samePath(next, place(to, SCRIPT_TAIL, next))) return block
  const put = (text, pattern, change) =>
    text.replace(pattern, (whole, before, raw) => {
      const value = read(raw)
      const wanted = value === null ? value : change(value)
      return wanted === value ? whole : before + JSON.stringify(wanted)
    })
  const withScript = put(block, new RegExp(`^(\\s*args\\s*=\\s*\\[\\s*)${literal}`, 'm'), () => next)
  return put(withScript, new RegExp(`^(\\s*command\\s*=\\s*)${literal}`, 'm'), movedExe)
}

module.exports = { rewriteRegistrations, jsonStrings, MARKETPLACE }
