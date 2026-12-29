// Skills & Plugins: the list of skills known to be harmful. It beats everything else: what is on it cannot be looked at,
// installed, updated or switched on, and a skill that is there already is switched off (change.mjs, revoke).
//
//   revoked/revoked.json   { version, at, about, repos: ["owner/name"], skills: ["owner/name/path"], sums: [<folder's checksum>] }
//
// One list comes with the app, a newer one from the net once a day (daily.mjs). Both count together: a list from the
// net can add to the one of the app, but never take anything from it.
import fs from 'node:fs'
import path from 'node:path'

const DAY = 24 * 60 * 60_000
const list = (value, form) => (Array.isArray(value) ? value.filter(item => typeof item === 'string' && item.length < 400 && form.test(item)).map(item => item.toLowerCase()) : [])

/** The list in the form it is used in, or null when it is none. One from tomorrow would never be replaced again. */
export function readRevoked(value, now = Date.now()) {
  if (typeof value !== 'object' || value === null || value.version !== 1 || !Number.isSafeInteger(value.at) || value.at > now + DAY || !Array.isArray(value.repos)) return null
  return { at: value.at, repos: list(value.repos, /^[\w.-]+\/[\w.-]+$/), skills: list(value.skills, /^[\w.-]+\/[\w.-]+\/[^\\]+$/), sums: list(value.sums, /^[0-9a-f]{64}$/i) }
}

export const shippedRevoked = () => readRevoked(JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'revoked', 'revoked.json'), 'utf8')), Infinity)

/** Several lists as one question: is this skill, { repo, path, hash }, on any of them? */
export function revokedBy(...lists) {
  const all = field => new Set(lists.flatMap(entry => entry?.[field] ?? []))
  const [repos, skills, sums] = [all('repos'), all('skills'), all('sums')]
  return ({ repo = null, path: folder = null, hash = null }) => {
    const name = repo?.toLowerCase()
    return Boolean((name && repos.has(name)) || (name && folder && skills.has(`${name}/${folder.toLowerCase()}`)) || (hash && sums.has(hash)))
  }
}
