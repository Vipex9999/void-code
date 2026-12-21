// Links on the desktop and the taskbar that lead into the old data folder or to the old program. Only Electron can
// read and write them, so the window of the move does it, or the app at a later start.
const fs = require('node:fs')
const path = require('node:path')

const near = name => require(`./${path.basename(__filename).startsWith('void-') ? 'void-' : ''}${name}.cjs`)
const { createMapper, samePath } = near('move-paths')
const { exists, guard, readJson, readPointer, updatePointer } = near('move-journal')

const APP_ID = 'dev.vpex.voidcode'

/** What of a link changes; null when it leads somewhere else. */
function changeOf(link, { map, oldExe, newExe }) {
  const change = {}
  if (oldExe && samePath(link.target, oldExe)) {
    // The window joins the pinned button by this id; without it the taskbar shows a second one.
    Object.assign(change, { target: newExe, appUserModelId: APP_ID })
    if (link.cwd && samePath(link.cwd, path.win32.dirname(oldExe))) change.cwd = path.win32.dirname(newExe)
  } else if (map.path(link.target ?? '') !== (link.target ?? '')) change.target = map.path(link.target)
  if (!change.cwd && link.cwd && map.path(link.cwd) !== link.cwd) change.cwd = map.path(link.cwd)
  if (link.args && map.text(link.args) !== link.args) change.args = map.text(link.args)
  if (link.icon) {
    const icon = oldExe && samePath(link.icon, oldExe) ? newExe : map.path(link.icon)
    if (icon !== link.icon) Object.assign(change, { icon, iconIndex: link.iconIndex ?? 0 })
  }
  return Object.keys(change).length ? change : null
}

function fixShortcuts({ shell, folders, keep, map, oldExe, newExe, log = () => {} }) {
  let changed = 0
  for (const folder of folders) {
    let names = []
    try {
      names = fs.readdirSync(folder).filter(name => /\.lnk$/i.test(name))
    } catch {}
    for (const name of names) {
      const file = path.join(folder, name)
      try {
        const change = changeOf(shell.readShortcutLink(file), { map, oldExe, newExe })
        if (!change) continue
        guard(file)
        fs.mkdirSync(keep, { recursive: true })
        if (!exists(path.join(keep, name))) fs.copyFileSync(file, path.join(keep, name))
        if (!shell.writeShortcutLink(file, 'update', change)) throw new Error('Windows did not write it')
        changed++
        log(`link ${file} now leads to ${change.target ?? 'the new place'}`)
      } catch (error) {
        // A broken link of the user's is not ours to mend.
        log(`link ${file}: ${error.message}`)
      }
    }
  }
  return changed
}

/** The job 'shortcuts' of a finished move, ticked off afterwards. */
function finishShortcuts({ app, shell, localAppData }) {
  const pointer = readPointer(localAppData)
  if (!pointer?.pending?.includes('shortcuts')) return
  const plan = readJson(path.join(pointer.dir ?? '', 'plan.json'))
  if (plan && process.platform === 'win32') {
    const journal = readJson(path.join(pointer.dir, 'journal.json')) ?? {}
    const stayed = [...(journal.leftovers ?? []).map(l => l.from), ...(journal.kept ?? [])].map(from => ({ from, to: from }))
    const pinned = path.join(plan.appData, 'Microsoft', 'Internet Explorer', 'Quick Launch', 'User Pinned')
    fixShortcuts({
      shell,
      folders: [
        process.env.VOID_MOVE_TEST ? path.join(plan.home, 'Desktop') : app.getPath('desktop'),
        path.join(pinned, 'TaskBar'), path.join(pinned, 'StartMenu'), path.join(plan.appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup'),
      ],
      keep: path.join(pointer.dir, 'shortcuts'),
      map: createMapper(plan.mode === 'custom' ? [] : [{ from: plan.from, to: plan.to }, ...stayed]),
      oldExe: path.join(journal.oldDir ?? path.join(plan.localAppData, 'Programs', 't3code'), 'Void Code.exe'),
      newExe: plan.newExe,
      log: text => fs.appendFileSync(path.join(pointer.dir, 'move.log'), `${new Date().toISOString()} ${text}\n`),
    })
  }
  const pending = readPointer(localAppData).pending.filter(job => job !== 'shortcuts')
  updatePointer(localAppData, { pending, state: pending.length ? 'committed' : 'done' })
}

module.exports = { APP_ID, changeOf, fixShortcuts, finishShortcuts }
