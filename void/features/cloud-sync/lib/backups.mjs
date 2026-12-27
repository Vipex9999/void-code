// Cloud Sync: a copy of T3 Code's database before threads from another PC come into it for the first time. Nothing here
// needs it; it is for the user, should something nobody thought of go wrong. Two at most are kept, for two weeks.
import fs from 'node:fs'
import path from 'node:path'
import { fail } from './crypto.mjs'

const FOLDER = 'backups'
const NAME = /^state-(\d{4}-\d{2}-\d{2})-(\d{2})(\d{2})(\d{2})\.sqlite$/
export const KEEP_BACKUPS = 2
const KEEP_MS = 14 * 24 * 60 * 60_000
/** The disk must not be full afterwards: the server, and what comes in now, need some of it too. */
const SPARE_BYTES = 512 * 1024 * 1024

async function list(dir) {
  const folder = path.join(dir, FOLDER)
  const names = await fs.promises.readdir(folder).catch(error => error.code === 'ENOENT' ? [] : Promise.reject(error))
  return names.filter(name => NAME.test(name)).sort().reverse().map(name => path.join(folder, name))
}

/** Clears away what is too much or too old, and what a stop in the middle left behind. */
export async function tidyBackups(dir, now, keep = KEEP_BACKUPS) {
  const files = await list(dir)
  for (const [index, file] of files.entries()) {
    const [, day, hour, minute, second] = NAME.exec(path.basename(file))
    if (index >= keep || now - Date.parse(`${day}T${hour}:${minute}:${second}Z`) > KEEP_MS) await fs.promises.rm(file, { force: true })
  }
  const folder = path.join(dir, FOLDER)
  for (const name of await fs.promises.readdir(folder).catch(() => [])) if (name.endsWith('.part') || name.endsWith('.part-journal')) await fs.promises.rm(path.join(folder, name), { force: true })
}

/**
 * @param {{ databaseSize: () => Promise<number>, backup: (options: object) => Promise<void> }} bridge
 * @returns {Promise<string>} the file. Throws `no_space_for_backup`, and then nothing was written
 */
export async function backUp(bridge, dir, { now, signal, statfs = fs.promises.statfs }) {
  const folder = path.join(dir, FOLDER)
  await fs.promises.mkdir(folder, { recursive: true, mode: 0o700 })
  // One goes before the new one comes: three of them could be what does not fit.
  await tidyBackups(dir, now, KEEP_BACKUPS - 1)
  const { bavail, bsize } = await statfs(folder)
  if (bavail * bsize < await bridge.databaseSize() + SPARE_BYTES) fail('no_space_for_backup', 'there is not enough space for a copy of the database')
  const file = path.join(folder, `state-${new Date(now).toISOString().slice(0, 19).replace('T', '-').replaceAll(':', '')}.sqlite`)
  const part = `${file}.part`
  try {
    await bridge.backup({ file: part, ...(signal ? { signal } : {}) })
    await fs.promises.rename(part, file)
  } finally {
    await fs.promises.rm(part, { force: true }).catch(() => {})
  }
  return file
}
