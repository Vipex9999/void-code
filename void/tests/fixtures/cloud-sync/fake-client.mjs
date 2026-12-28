// The program of a cloud on one PC (OneDrive, Google Drive, Dropbox), between the folder there and the server all PCs
// share: it takes one file after the other in any order, may stop anywhere, shows a file before it is whole, and puts
// its own beside the server's when both changed ("vault-Laptop.json").
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const hash = bytes => bytes ? crypto.createHash('sha256').update(bytes).digest('hex') : null
// Cloud Sync works at the same moment: what was listed may be gone.
const unlessGone = work => {
  try {
    return work()
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
}
const below = folder => fs.readdirSync(folder, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? below(path.join(folder, entry.name)) : [path.join(folder, entry.name)])

/**
 * @param {object} how
 * @param {string} how.name
 * @param {string} how.folder
 * @param {Map<string, Buffer>} how.server   path → bytes, the same for every PC
 * @param {() => number} how.random
 */
export function createClient({ name, folder, server, random }) {
  fs.mkdirSync(folder, { recursive: true })
  /** What the file was like when both had the same. */
  const agreed = new Map()
  const client = {
    folder, conflicts: 0,
    /** Carries up to `most` files; without a limit all of them, and each whole. */
    carry(most = Infinity) {
      const here = new Map(below(folder).filter(file => !path.basename(file).startsWith('~')).map(file => [path.relative(folder, file).replaceAll('\\', '/'), unlessGone(() => fs.readFileSync(file))]))
      const places = [...new Set([...here.keys(), ...server.keys(), ...agreed.keys()])].map(place => [random(), place]).sort(([a], [b]) => a - b)
      for (const [, place] of places) {
        const [own, theirs] = [here.get(place), server.get(place)], [ownHash, theirHash] = [hash(own), hash(theirs)]
        const before = agreed.get(place) ?? null, file = path.join(folder, ...place.split('/'))
        const agree = value => value ? agreed.set(place, value) : agreed.delete(place)
        if (ownHash === theirHash) {
          agree(ownHash)
          continue
        }
        if (most-- <= 0) return
        const bring = () => {
          if (!theirs) fs.rmSync(file, { force: true })
          else {
            const part = most !== Infinity && random() < 0.15 ? theirs.subarray(0, Math.floor(theirs.length * random())) : theirs
            fs.mkdirSync(path.dirname(file), { recursive: true })
            fs.writeFileSync(file, part)
            return agree(hash(part))
          }
          agree(null)
        }
        if (ownHash === before) bring()
        else if (theirHash === before || (!theirs && own)) {
          if (own) server.set(place, own)
          else server.delete(place)
          agree(ownHash)
        } else {
          if (own) {
            const { dir, name: base, ext } = path.parse(file)
            unlessGone(() => fs.renameSync(file, path.join(dir, `${base}-${name}${ext}`)))
            client.conflicts++
          }
          bring()
        }
      }
    },
  }
  return client
}
