// "New in Void Code": what each version brings, shown once in a window after an update.
//
// void/whats-new.json holds the texts. New ones go under "next" while they are being built; the release run moves
// them under "released" with the version it builds (tools/whats-new.mjs stamp) and writes "current", the version
// of the app that carries the file. The extension host answers GET /v1/whats-new with the entries the user has
// not seen yet and POST /v1/whats-new/seen when the window is closed.
//
// A point may name the extension it is about ("extension"). The window offers that extension's switch only to
// someone for whom it is new: never switched on, never set up or used. For everyone else the point is plain news
// about something they already have.
import fs from 'node:fs'
import path from 'node:path'

/** "0.1.13-void.10" -> [0, 1, 13, 10]; plain T3 versions count as void.0. */
function parts(version) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-void\.(\d+))?$/.exec(String(version ?? '').trim())
  return match ? match.slice(1).map(n => Number(n ?? 0)) : null
}

/** Below zero when a is older than b, zero when equal, above zero when newer. Unknown shapes sort first. */
export function compareVersions(a, b) {
  const x = parts(a)
  const y = parts(b)
  if (!x || !y) return (x ? 1 : 0) - (y ? 1 : 0)
  for (let i = 0; i < 4; i++) if (x[i] !== y[i]) return x[i] - y[i]
  return 0
}

const textOf = value =>
  value && typeof value === 'object' && typeof value.en === 'string'
    ? { en: value.en, ...(typeof value.de === 'string' ? { de: value.de } : {}) }
    : null

function itemOf(value) {
  const title = textOf(value?.title)
  if (!title) return null
  return {
    title,
    text: textOf(value?.text),
    extension: typeof value?.extension === 'string' ? value.extension : null,
  }
}

/** The entries a user who last saw `seen` has not seen yet, newest first. Without `seen` only the current one. */
export function unseenEntries(data, seen) {
  const current = typeof data?.current === 'string' ? data.current : null
  if (!current) return []
  return (Array.isArray(data?.released) ? data.released : [])
    .filter(entry => typeof entry?.version === 'string' && compareVersions(entry.version, current) <= 0)
    .filter(entry => (seen ? compareVersions(entry.version, seen) > 0 : entry.version === current))
    .map(entry => ({
      version: entry.version,
      upstream: typeof entry.upstream === 'string' ? entry.upstream : null,
      items: (Array.isArray(entry.items) ? entry.items : []).map(itemOf).filter(Boolean),
    }))
    .filter(entry => entry.items.length > 0)
    .sort((a, b) => compareVersions(b.version, a.version))
}

/**
 * Keeps an item's extension (the window offers its switch) only where `isNew(id)` says the extension is new to this
 * user; the item itself always stays. Asks once per extension.
 */
export async function offerOnlyNew(entries, isNew) {
  const ids = [...new Set(entries.flatMap(entry => entry.items.map(item => item.extension).filter(Boolean)))]
  const fresh = new Set()
  for (const id of ids) {
    try {
      if ((await isNew?.(id)) === true) fresh.add(id)
    } catch {
      // Unknown: better plain news than a switch for something the user may have had for weeks.
    }
  }
  return entries.map(entry => ({
    ...entry,
    items: entry.items.map(item => (item.extension && !fresh.has(item.extension) ? { ...item, extension: null } : item)),
  }))
}

const readJson = (file, fallback) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return fallback
  }
}

/**
 * The host side: file = the whats-new.json shipped in the app, seenFile = what this user has seen,
 * isNewExtension(id) = whether an extension is new to this user (the host knows; see offerOnlyNew).
 */
export function createWhatsNew({ file, seenFile, isNewExtension = null }) {
  return {
    async view() {
      const data = readJson(file, null)
      const seen = readJson(seenFile, {})?.seen ?? null
      return { ok: true, current: data?.current ?? null, entries: await offerOnlyNew(unseenEntries(data, seen), isNewExtension) }
    },
    /** The current version's points again, for "New in Void Code" on the page About Void Code: no switches. */
    current() {
      const data = readJson(file, null)
      const entries = unseenEntries(data, null).map(entry => ({
        ...entry,
        items: entry.items.map(item => ({ ...item, extension: null })),
      }))
      return { ok: true, current: data?.current ?? null, entries }
    },
    markSeen() {
      const current = readJson(file, null)?.current
      if (typeof current !== 'string') return { ok: true }
      fs.mkdirSync(path.dirname(seenFile), { recursive: true })
      fs.writeFileSync(seenFile, JSON.stringify({ seen: current }, null, 2))
      return { ok: true }
    },
  }
}
