// What tools/native-windows.mjs prepares, and how it judges what it saw. The judgements only look at what they are
// given, so void/tests/native-probes.test.mjs holds each of them against the fault it is there for.
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { execFileSync } from 'node:child_process'

export const THREAD = 'Release launch check'
export const CHECKPOINTS = 'refs/t3/orchestration-v2/checkpoints'
/** What somebody pastes: the line ends of Windows, an umlaut, spaces in front, an empty line on purpose, and an end. */
export const PASTE_END = 'last line'
export const PASTE = ['first line', '    indented: Grüße', '', 'after an empty line', PASTE_END].join('\r\n')

// ---- what is there before the app starts ----

/**
 * A project the way people have them on Windows: a space and an umlaut in its path, a git repository, and in it a file
 * called NUL, which some tools leave behind and Windows itself cannot open. `linked` is the file the thread names.
 */
export function makeProject(folder) {
  const linked = path.join(folder, 'Mit Leerzeichen', 'Grüße an alle.txt')
  fs.mkdirSync(path.dirname(linked), { recursive: true })
  fs.writeFileSync(linked, 'Hallo aus der Datei.\n')
  fs.writeFileSync(path.join(folder, 'README.md'), '# Test\n')
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'core.autocrlf=false', ...args], { cwd: folder, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
  git('init', '-q')
  git('add', '-A')
  git('commit', '-q', '-m', 'Start')
  fs.writeFileSync(nulFile(folder), 'left behind\n')
  return { folder, linked }
}
/** The path that reaches a file called NUL: any other one means the device. */
export const nulFile = folder => (process.platform === 'win32' ? `\\\\?\\${path.resolve(folder)}\\NUL` : path.join(folder, 'NUL'))

/** The ways an agent names a file with spaces that become a link: [what the link says, the Markdown]. */
export function linksTo(file) {
  const slashes = file.replaceAll('\\', '/')
  const url = `file:///${slashes.replace(/^\//, '').split('/').map((part, i) => (i === 0 && /^[A-Za-z]:$/.test(part) ? part : encodeURIComponent(part))).join('/')}`
  return [[path.win32.basename(file), `\`${file}\``], ['path', `[path](<${file}>)`], ['slashes', `[slashes](<${slashes}>)`], ['address', `[address](${url})`]]
}

/**
 * Turns the seed's database into this test's: its project lies in `folder` and starts new threads with `model`, and the
 * answer in its thread ends with links to `file`.
 */
export function prepareDatabase(file, { folder, linked, model }) {
  const SAID = 'The release opens and shows this thread.'
  const text = `${SAID}\n\n${linksTo(linked).map(([, link]) => link).join('\n\n')}`
  const db = new DatabaseSync(file)
  try {
    db.prepare('UPDATE projection_projects SET workspace_root = ?, default_model_selection_json = ?, default_thread_env_mode = ?').run(folder, JSON.stringify(model), 'local')
    let changed = db.prepare('UPDATE projection_thread_messages SET text = ? WHERE text = ?').run(text, SAID).changes
    for (const [table, id] of [['orchestration_v2_projection_messages', 'message_id'], ['orchestration_v2_projection_turn_items', 'turn_item_id']]) {
      for (const row of db.prepare(`SELECT ${id} AS id, payload_json FROM ${table}`).all()) {
        const payload = JSON.parse(row.payload_json)
        if (payload.text !== SAID) continue
        changed += db.prepare(`UPDATE ${table} SET payload_json = ? WHERE ${id} = ?`).run(JSON.stringify({ ...payload, text }), row.id).changes
      }
    }
    if (changed < 3) throw new Error(`the seed's thread looks different: only ${changed} places hold its answer`)
  } finally {
    db.close()
  }
}

// ---- judgements: a list of what is wrong, empty when nothing is ----

/** What a program in the terminal got from a paste, against what was pasted. */
export function pasteProblems(received, pasted) {
  const lines = text => text.replaceAll('\r\n', '\n').split('\n')
  const wanted = lines(pasted)
  // A terminal hands Enter to a program as \r, so \r\n and \r\r are two line ends.
  const got = received.replace(/\x1b\[20[01]~/g, '').split(/[\r\n]/)
  if (JSON.stringify(got) === JSON.stringify(wanted)) return []
  const seen = JSON.stringify(received).slice(0, 300)
  if (!received) return ['nothing arrived']
  if (got.filter(line => line === PASTE_END || line.startsWith(PASTE_END)).length > 1 || received.split(PASTE_END).length > 2) return [`it arrived more than once: ${seen}`]
  const empty = list => list.filter(line => !line).length
  if (empty(got) > empty(wanted)) return [`${empty(got) - empty(wanted)} empty lines too many: ${seen}`]
  return [`it arrived changed: ${seen}`]
}

const named = (program, ...wanted) => wanted.includes(program.name.toLowerCase())
/** Whether `program` was started by `root` or by something that was. The list holds programs that ended as well. */
export function belongsTo(list, program, root) {
  const seen = new Set()
  for (let p = program; p && !seen.has(p.pid); ) {
    if (p.pid === root) return true
    seen.add(p.pid)
    const { parent } = p
    p = list.find(other => other.pid === parent && !seen.has(other.pid))
    if (!p) return parent === root
  }
  return false
}
/** The PowerShells the app started between two moments; `list` comes from watchPrograms(). */
export const powershellsStarted = (list, root, from, to) => list.filter(p => named(p, 'powershell.exe', 'pwsh.exe') && p.born >= from && p.born <= to && belongsTo(list, p, root))
/** One look at the running programs through PowerShell may come at the wrong moment; a second one every second is the fault. */
export const POWERSHELLS_ALLOWED = 2

/**
 * What a closed terminal left behind: its shell, whatever ran in it, and the helpers Windows needs for a terminal.
 * `settled`: a helper younger than that may belong to something else the app does just now.
 */
export function leftByTerminal(list, root, shell, opened, settled = Infinity) {
  return list.filter(p => !p.gone && p.pid !== root && (belongsTo(list, p, shell)
    || (p.born >= opened && p.born <= settled && named(p, 'conhost.exe', 'openconsole.exe', 'winpty-agent.exe', 'powershell.exe', 'pwsh.exe', 'cmd.exe') && belongsTo(list, p, root))))
}

// One file has two names on Windows: GitHub's own temporary folder is given as C:\Users\RUNNER~1, Explorer says runneradmin.
const fullPath = file => { try { return fs.realpathSync.native(file) } catch { return path.win32.normalize(file) } }
const samePath = (a, b) => fullPath(a).toLowerCase() === fullPath(b).toLowerCase()
/** The links of the thread (FILE_LINKS) against the ways the file was named: each is one, and each leads to the file. */
export function linkProblems(links, file) {
  return linksTo(file).flatMap(([text, markdown]) => {
    const link = links.find(l => l.text === text)
    if (!link) return [`no link: ${markdown}`]
    return samePath(link.href ?? '', file) ? [] : [`${markdown} leads to ${link.href}`]
  })
}
/** The files on the clipboard against the one that was copied. */
export function clipboardProblems(files, wanted) {
  if (!files.length) return ['no file on the clipboard']
  if (files.length > 1) return [`${files.length} files on the clipboard: ${files.join(', ')}`]
  return samePath(files[0], wanted) ? [] : [`another file: ${files[0]}`]
}

/** Every version against the wanted one; a program that did not say one counts as wrong. */
export const versionProblems = (said, wanted) => Object.entries(wanted).filter(([name, version]) => said[name] !== version).map(([name, version]) => `${name} is ${said[name] ?? 'unknown'}, not ${version}`)

/** Main windows of the app: a menu, a hint and Chromium's hidden helpers have another kind, no title or no size. */
export const mainWindow = windows => windows.filter(w => w.kind === 'Chrome_WidgetWin_1' && w.title && (w.minimized || (w.right - w.left > 300 && w.bottom - w.top > 200))).sort((a, b) => Number(b.visible) - Number(a.visible))[0] ?? null

/** The checkpoints of a project that hold `file` with this text in it. */
export function checkpointsWith(folder, file, text) {
  const git = (...args) => execFileSync('git', args, { cwd: folder, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
  const refs = git('for-each-ref', '--format=%(refname)', CHECKPOINTS).split(/\r?\n/).filter(Boolean)
  return { refs, holding: refs.filter(ref => { try { return git('show', `${ref}:${file}`).includes(text) } catch { return false } }) }
}

/** Reads what a paste brings to a program in a terminal, sign by sign, and writes it down: node <this> <out file>. */
export const PASTE_READER = `import fs from 'node:fs'
const out = process.argv[2]
let got = '', timer
process.stdin.setRawMode(true)
process.stdin.setEncoding('utf8')
const end = () => { fs.writeFileSync(out + '.part', got); fs.renameSync(out + '.part', out); process.stdin.setRawMode(false); process.exit() }
process.stdin.on('data', text => { got += text; clearTimeout(timer); timer = setTimeout(end, 3000) })
fs.writeFileSync(out + '.ready', '')
setTimeout(end, 90000)
`
