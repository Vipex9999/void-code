// Skills & Plugins, Antigravity's side: ~/.gemini/config/skills.json names folders with skills. Antigravity reads the
// library only through an entry there (T3 Code copies the file into the profile its Antigravity threads run with):
//
//   { "entries": [{ "path": "<library>", "exclude": ["<folder>"] }, { "path": "<folder a library link leads to>" }] }
//
// `exclude` takes the exact folder names, no patterns (tried with agy: "^name$" and "name-*" match nothing). A link
// inside the library is overlooked on Windows, so each of those gets an entry of its own. The file is only written where
// Antigravity's config folder is, and only our own entries in it: state.json ("antigravity") says which those are.
import path from 'node:path'
import { paths } from '../runtime.mjs'
import { SkillsError } from './state.mjs'

const isObject = value => typeof value === 'object' && value !== null && !Array.isArray(value)

export function createAntigravity({ store, places }) {
  const config = path.dirname(places.antigravity)
  const file = path.join(config, 'skills.json')
  const key = place => {
    const full = path.resolve(config, place.replace(/^~(?=[\\/])/, paths.home))
    return process.platform === 'win32' ? full.toLowerCase() : full
  }
  const pathOf = entry => (typeof entry === 'string' ? entry : typeof entry?.path === 'string' ? entry.path : null)

  return {
    file,

    /**
     * Brings our entries in line with the library: `skills` is what library.mjs found there. Works from the state on
     * disk alone, so running it again finishes what an ended run left.
     */
    async sync(skills) {
      if (!(await store.there(config))) return false
      const state = await store.load()
      const kept = isObject(state.antigravity) ? state.antigravity : {}
      const mine = new Set((Array.isArray(kept.entries) ? kept.entries : []).filter(entry => typeof entry === 'string').map(key))
      const myExclude = new Set(Array.isArray(kept.exclude) ? kept.exclude : [])

      if (skills.length === 0 && mine.size === 0) return false
      const active = skills.filter(skill => skill.on)
      const shared = active.filter(skill => skill.shared)
      const wanted = new Map()
      if (shared.length > 0) wanted.set(key(places.library), { path: places.library })
      for (const skill of shared) if (skill.link) wanted.set(key(skill.real), { path: skill.real })
      const exclude = shared.length > 0 ? active.filter(skill => !skill.shared).map(skill => skill.name) : []

      const change = value => {
        const entries = value.entries ?? []
        if (!Array.isArray(entries)) throw new SkillsError('settings-unreadable', file)
        const before = JSON.stringify(entries)
        const isMine = entry => pathOf(entry) !== null && mine.has(key(pathOf(entry)))
        const left = new Map(wanted)
        // Whoever has put the same folder there himself keeps his entry as it is.
        for (const entry of entries) if (pathOf(entry) !== null && !isMine(entry)) left.delete(key(pathOf(entry)))
        const next = []
        for (const entry of entries) {
          if (!isMine(entry)) {
            next.push(entry)
            continue
          }
          const place = key(pathOf(entry))
          if (!left.has(place)) continue
          left.delete(place)
          next.push(withExclude(isObject(entry) ? entry : { path: entry }, place))
        }
        for (const [place, entry] of left) next.push(withExclude(entry, place))
        if (JSON.stringify(next) === before) return false
        value.entries = next
        return true
      }
      const withExclude = (entry, place) => {
        if (place !== key(places.library)) return entry
        // What the user added to the list himself stays on it.
        const own = (Array.isArray(entry.exclude) ? entry.exclude : []).filter(name => !myExclude.has(name) && !exclude.includes(name))
        const { exclude: _, ...rest } = entry
        return own.length + exclude.length > 0 ? { ...rest, exclude: [...own, ...exclude] } : rest
      }

      // Which entries will be ours goes into the record first: ended in between, they would otherwise be a stranger's.
      const foreign = new Set((await entriesNow()).map(pathOf).filter(place => place !== null && !mine.has(key(place))).map(key))
      const ours = [...wanted].filter(([place]) => !foreign.has(place)).map(([, entry]) => entry.path)
      const fresh = !(await store.there(file))
      const record = { entries: ours, exclude, created: kept.created === true || fresh }
      const remember = async next => {
        if (JSON.stringify(next) === JSON.stringify(state.antigravity)) return
        if (next.entries.length > 0) state.antigravity = next
        else delete state.antigravity
        await store.save(state)
      }
      if (fresh && ours.length === 0) {
        await remember(record)
        return false
      }
      await remember({ ...record, entries: [...new Set([...(kept.entries ?? []), ...ours])], exclude: [...new Set([...myExclude, ...exclude])] })
      const written = await store.editJson(file, change, { name: 'antigravity-skills.json' })
      if (record.created && ours.length === 0) await removeEmpty()
      await remember(record)
      return written
    },
  }

  async function entriesNow() {
    try {
      const value = JSON.parse((await store.fs.readFile(file, 'utf8')).replace(/^\uFEFF/, ''))
      return Array.isArray(value?.entries) ? value.entries : []
    } catch {
      return []
    }
  }

  /** The file Void Code made, once nothing is in it any more. */
  async function removeEmpty() {
    const text = await store.fs.readFile(file, 'utf8').catch(() => null)
    if (text !== null && text.replace(/\s/g, '') === '{"entries":[]}') await store.fs.unlink(file)
  }
}
