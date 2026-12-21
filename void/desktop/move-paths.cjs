// Turning paths below the old data folder into paths below the new one, in the ways they are really stored: with
// either separator, any upper or lower case on Windows, on their own or inside a command line. The way a path is
// written stays as it was; only the part that moved changes. `.t3codes` or `.t3.codes` is never taken for `.t3`.
const path = require('node:path')

const isWindowsPath = p => /^[A-Za-z]:[\\/]/.test(p)
const segments = p => p.split(/[\\/]+/)
const trimEnd = p => p.replace(/(?<=[^\\/:])[\\/]+$/, '')
const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** The same folder, the way the file system sees it. */
function samePath(a, b) {
  if (!a || !b) return false
  const [x, y] = [a, b].map(p => trimEnd(isWindowsPath(p) ? path.win32.normalize(p) : path.normalize(p)))
  return isWindowsPath(x) || process.platform === 'win32' ? x.toLowerCase() === y.toLowerCase() : x === y
}

/** True for `parent` itself and everything below it. */
function isInside(parent, child) {
  if (!parent || !child) return false
  const p = isWindowsPath(parent) || process.platform === 'win32' ? path.win32 : path.posix
  const relative = p.relative(parent, child)
  return relative === '' || (relative !== '..' && !/^\.\.[\\/]/.test(relative) && !p.isAbsolute(relative))
}

/** `matched` (some spelling of rule.from) as rule.to: the start both share keeps its spelling, the rest its separator. */
function respell(matched, rule) {
  const parts = matched.split(/([\\/]+)/)
  const separator = parts.length > 1 ? parts[parts.length - 2] : path.sep
  const from = segments(rule.from)
  const to = segments(rule.to)
  let shared = 0
  while (shared < from.length && shared < to.length && from[shared] === to[shared]) shared++
  if (shared === from.length && shared === to.length) return matched
  const kept = parts.slice(0, shared * 2).join('')
  return kept + to.slice(shared).join(separator)
}

/**
 * rules: [{ from, to }]. The longest `from` wins, so a folder that stayed behind gets a rule onto itself.
 *   path(value)   value is a path (or starts with one): the new one, or the same value
 *   text(value)   every path inside a longer text (a command line, a list)
 *   deep(value)   text() on every string of a JSON value; returns the same object when nothing changed
 */
function createMapper(rules) {
  const list = rules
    .map(r => ({ from: trimEnd(r.from), to: trimEnd(r.to) }))
    .sort((a, b) => b.from.length - a.from.length)
  if (!list.length) return { path: v => v, text: v => v, deep: v => v, rules: list }
  const ignoreCase = list.some(r => isWindowsPath(r.from)) || process.platform === 'darwin'
  const flags = ignoreCase ? 'i' : ''
  const body = list.map(r => `(${segments(r.from).map(escape).join('[\\\\/]+')})`).join('|')
  // A drive letter may follow anything but a word (`--x=C:\`, `file:///C:/`, `\\?\C:\`); a POSIX path starts one.
  const before = isWindowsPath(list[0].from) ? '(?<![A-Za-z0-9_])' : '(?<![A-Za-z0-9_.~\\-\\\\/])'
  // `/C:/…` is how a path taken from a file:// link is stored (pictures Antigravity looked at).
  const whole = new RegExp(`^(\\\\\\\\\\?\\\\|/(?=[A-Za-z]:))?(?:${body})(?=[\\\\/]|$)`, flags)
  const inside = new RegExp(`${before}(?:${body})(?=[\\\\/]|$|["'\`\\s;,:)\\]}<>|&*?])`, `g${flags}`)
  const pick = groups => list[groups.findIndex(g => g !== undefined)]
  const mapPath = value => {
    if (typeof value !== 'string') return value
    const m = whole.exec(value)
    if (!m) return value
    const prefix = m[1] ?? ''
    return prefix + respell(m[0].slice(prefix.length), pick(m.slice(2, 2 + list.length))) + value.slice(m[0].length)
  }
  const mapText = value =>
    typeof value !== 'string'
      ? value
      : value.replace(inside, (matched, ...rest) => respell(matched, pick(rest.slice(0, list.length))))
  const deep = value => {
    if (typeof value === 'string') return mapText(value)
    if (Array.isArray(value)) {
      const next = value.map(deep)
      return next.some((v, i) => v !== value[i]) ? next : value
    }
    if (value && typeof value === 'object') {
      const entries = Object.entries(value).map(([k, v]) => [k, deep(v)])
      return entries.some(([k, v]) => v !== value[k]) ? Object.fromEntries(entries) : value
    }
    return value
  }
  return { path: mapPath, text: mapText, deep, rules: list }
}

/** The mapper that undoes `mapper`. */
const inverse = mapper => createMapper(mapper.rules.map(r => ({ from: r.to, to: r.from })))

/** `<home>/userdata/…`: where the user data and its database are. */
const DATABASES = ['statev2.sqlite', 'state.sqlite']

module.exports = { createMapper, inverse, samePath, isInside, isWindowsPath, DATABASES }
