// Cloud Sync: the folders on this PC that another program keeps in sync with a cloud, so that the setup can offer them
// by name instead of asking for a path. Only looked for where these programs say or are known to put them, never
// searched for: what is not found here, the user picks.
import fs from 'node:fs'
import path from 'node:path'
import { samePath } from './paths.mjs'

const isFolder = async folder => (await fs.promises.stat(folder).catch(() => null))?.isDirectory() === true
const namesIn = folder => fs.promises.readdir(folder).catch(() => [])
/** Clients whose folder lies in the home folder, some with the account behind the name ("Nextcloud2", "ownCloud - ada"). */
const AT_HOME = [[/^OneDrive( - .+)?$/, 'OneDrive'], [/^Dropbox( \(.+\))?$/, 'Dropbox'], [/^iCloudDrive$/i, 'iCloud Drive'], [/^Nextcloud\d*$/i, 'Nextcloud'], [/^ownCloud\d*$/i, 'ownCloud'], [/^pCloud ?Drive$/i, 'pCloud'], [/^MEGA(sync)?$/i, 'MEGA'], [/^(Google Drive|My Drive|Meine Ablage)$/, 'Google Drive']]
/** Google Drive makes a drive of its own, by itself G:. */
const GOOGLE = ['My Drive', 'Meine Ablage']
const LETTERS = 'GHIJKLMNOPQRSTUVWXYZDEF'

/** A drive in the network that is gone answers after a long time only. What was found until then is enough. */
const PATIENCE_MS = 3000

/**
 * @param {object} from
 * @param {Record<string, string|undefined>} from.env
 * @param {string} from.home
 * @param {string[]} [from.drives]    for tests: the roots Google Drive may have made
 * @param {number} [from.patienceMs]  for tests
 * @param {typeof isFolder} [from.look]  for tests
 * @returns {Promise<{ name: string, folder: string }[]>}  several folders of the same cloud keep their own names
 */
export async function findCloudFolders({ env, home, drives = [...LETTERS].map(letter => `${letter}:\\`), patienceMs = PATIENCE_MS, look = isFolder }) {
  const found = []
  let late = false
  const add = async (name, folder) => {
    if (late || typeof folder !== 'string' || !path.isAbsolute(folder) || found.some(entry => samePath(entry.folder, folder)) || !await look(folder)) return
    found.push({ name, folder: path.resolve(folder) })
  }
  const search = async () => {
    // For work and for home it is another folder; the plain one is one of the two.
    for (const name of ['OneDriveConsumer', 'OneDriveCommercial', 'OneDrive']) await add('OneDrive', env[name])
    // On Linux it is a hidden folder in the home folder.
    for (const base of [...[env.APPDATA, env.LOCALAPPDATA].filter(Boolean).map(base => path.join(base, 'Dropbox')), path.join(home, '.dropbox')]) {
      try {
        const accounts = JSON.parse(await fs.promises.readFile(path.join(base, 'info.json'), 'utf8'))
        for (const account of Object.values(accounts)) await add('Dropbox', account?.path)
      } catch {}
    }
    const names = await namesIn(home)
    for (const [pattern, cloud] of AT_HOME) for (const name of names) if (pattern.test(name)) await add(cloud, path.join(home, name))
    if (names.includes('Proton Drive')) for (const account of await namesIn(path.join(home, 'Proton Drive'))) await add('Proton Drive', path.join(home, 'Proton Drive', account, 'My files'))
    // Last, and one after the other: one that does not answer holds up nothing else.
    for (const drive of drives) for (const name of GOOGLE) await add('Google Drive', path.join(drive, name))
  }
  let timer
  await Promise.race([search(), new Promise(resolve => { timer = setTimeout(resolve, patienceMs) })])
  clearTimeout(timer)
  late = true

  return found.map(({ name, folder }) => {
    const alone = found.filter(entry => entry.name === name).length === 1, own = path.basename(folder)
    // "OneDrive - Example Ltd" is "OneDrive (Example Ltd)"; a folder of any other name is told apart by that name.
    const rest = own.startsWith(name) ? own.slice(name.length).replace(/^[\s-]*\(?|\)$/g, '') : own
    return { name: alone || !rest ? name : `${name} (${rest})`, folder }
  })
}
