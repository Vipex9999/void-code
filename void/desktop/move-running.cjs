// Who has the data right now: an app that runs on the old or half-moved folders, or the steps that move them. Never
// both. While the move is unfinished each of them holds one lock for as long as it lives, before it touches anything:
//
//   <LOCALAPPDATA>/void-code-backup/data.sqlite   the lock, an open exclusive transaction
//   <LOCALAPPDATA>/void-code-backup/data.json     who holds it: { kind: 'app' | 'steps', pid, VOIDCODE_HOME, VOIDCODE_PROFILE }
//
// The lock alone decides. The system drops it with the process, so a crash, a restart of the computer or a process
// number that is somebody else's by now can never keep the data locked; the note only tells what the holder is.
// The server's own lock (server-owner.sqlite) is not enough: it comes seconds after the app's start.
const fs = require('node:fs')
const path = require('node:path')

const near = name => require(`./${path.basename(__filename).startsWith('void-') ? 'void-' : ''}${name}.cjs`)
const { backupRoot, readJson, sleep, takeLock, writeJson } = near('move-journal')

const lockFile = localAppData => path.join(backupRoot(localAppData), 'data.sqlite')
const noteFile = localAppData => path.join(backupRoot(localAppData), 'data.json')

// Kept here for the life of the process: a handle nobody refers to is closed some day, and the lock with it.
let held = null

const alive = pid => {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code === 'EPERM'
  }
}

/** Takes the lock within `ms`; false when somebody else has it. */
function takeData(localAppData, ms = 0) {
  held ??= takeLock(lockFile(localAppData), ms)
  return held !== null
}

const holdsData = () => held !== null

/** Tells the others who has the lock; only its holder writes this. */
const signData = (localAppData, note) => writeJson(noteFile(localAppData), { ...note, pid: process.pid, at: new Date().toISOString() })

function releaseData() {
  held?.release()
  held = null
}

/** The note of another process that has the data now, null when nobody has. */
function whoHasData(localAppData) {
  // Without the file nothing ever moved here: the start of a new user does not even load SQLite.
  if (held || !fs.existsSync(lockFile(localAppData))) return null
  const { isLocked } = near('move-db')
  // Right after the lock the note is still the one before: wait for the holder's own.
  for (const end = Date.now() + 2000; isLocked(lockFile(localAppData)); sleep(50)) {
    const note = readJson(noteFile(localAppData))
    if (alive(note?.pid)) return note
    // It could not write one. The steps cannot work without writing there, so it is an app.
    if (Date.now() >= end) return { kind: 'app' }
  }
  return null
}

module.exports = { holdsData, releaseData, signData, takeData, whoHasData }
