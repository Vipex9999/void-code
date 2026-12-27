// What a run did, read from its thread's projection: changed files, tasks, the table of its answer and how full the
// context window is. Pure functions without a line to Telegram or T3; the usage limits are in limits.mjs.
//
// What cannot be known is null, never a guess: its line is then missing on the picture.
import { safeLabel, safeRedact } from './redact.mjs'
import { stripMarkdown } from './render.mjs'
import { tablesOf } from './tables.mjs'

/** The slices (t3client.mjs PROJECTION_FIELDS) each part reads. */
export const FILE_FIELDS = Object.freeze(['runs', 'checkpoints'])
export const STEP_FIELDS = Object.freeze(['runs', 'plans'])
/** turnItems for the compactions: after one, the last reported usage describes a context that is gone. */
export const CONTEXT_FIELDS = Object.freeze(['runs', 'attempts', 'providerThreads', 'providerTurns', 'turnItems'])

const list = value => (Array.isArray(value) ? value.filter(Boolean) : [])
const count = value => (Number.isFinite(value) && value > 0 ? Math.round(value) : 0)
const same = (a, b) => a !== null && a !== undefined && String(a) === String(b)

// ---- files -------------------------------------------------------------------------------------------------------

// Written by a package manager: hundreds of lines nobody typed. They count, but are not worth a row.
const LOCK_FILES = new Set(['package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb', 'cargo.lock', 'uv.lock', 'poetry.lock', 'composer.lock', 'gemfile.lock', 'go.sum'])

/** Whether T3 has counted the run's files. It does so after the run has ended, with no fixed limit. */
export function filesReady(projection, runId) {
  return list(projection?.runs).some(r => same(r.id, runId) && Boolean(r.checkpointId))
}

/** A path as T3 gives it, relative to its repository, as { name, dir }; null when it is a full path or names a secret. */
function fileLabel(path) {
  const p = String(path ?? '').replace(/\\/g, '/')
  if (/^(?:\/|~|[A-Za-z]:|\.\.(?:\/|$))/.test(p)) return null
  // Once as a whole, so a secret spread over folder and name is seen too.
  if (!safeLabel(p)) return null
  const cut = p.lastIndexOf('/')
  const name = safeLabel(p.slice(cut + 1))
  if (!name || LOCK_FILES.has(name.toLowerCase())) return null
  return { name, dir: cut > 0 ? safeLabel(p.slice(0, cut)) ?? '' : '' }
}

/**
 * The files a run changed, over all its repositories, largest change first.
 *
 * null when that is not known: not counted yet, no Git, or one of the folders could not be counted (the sum would be
 * too small). Never 0 files either: an empty list can also mean that counting failed.
 * @returns {{ count: number, additions: number, deletions: number, partial: boolean,
 *   files: { name: string, dir: string, additions: number, deletions: number }[] } | null}
 *   count and sums cover every file; `files` leaves out lock files and names that hold a secret. partial: T3 sent only
 *   the first files of a long list, so the largest one may be missing.
 */
export function filesOfRun(projection, runId) {
  const checkpoints = list(projection?.checkpoints)
  const own = checkpoints.filter(c => c.runId !== null && same(c.runId, runId))
  // Folders without Git ("missing") have no list; the repositories inside such a folder still have theirs.
  if (own.some(c => c.status !== 'ready' && c.status !== 'missing')) return null
  const ready = own.filter(c => c.status === 'ready')
  const total = { count: 0, additions: 0, deletions: 0 }
  const files = []
  let partial = false
  for (const c of ready) {
    const changed = list(c.files)
    // Nothing was recorded before the run to compare with: it changed something here, but T3 cannot say what.
    if (!changed.length && checkpoints.some(b => b.status === 'missing' && b.scopeId === c.scopeId && b.ordinalWithinScope + 1 === c.ordinalWithinScope)) return null
    const sums = c.filesTotal ?? {
      count: changed.length,
      additions: changed.reduce((n, f) => n + count(f.additions), 0),
      deletions: changed.reduce((n, f) => n + count(f.deletions), 0),
    }
    for (const key of ['count', 'additions', 'deletions']) total[key] += count(sums[key])
    if (count(sums.count) > changed.length) partial = true
    for (const f of changed) {
      const label = fileLabel(f.path)
      if (label) files.push({ ...label, additions: count(f.additions), deletions: count(f.deletions) })
    }
  }
  if (!total.count) return null
  files.sort((a, b) => b.additions + b.deletions - (a.additions + a.deletions))
  return { ...total, files, partial }
}

// ---- tasks -------------------------------------------------------------------------------------------------------

const STEP_STATES = new Set(['completed', 'running'])

/** Todo lists with something on them; a run writes its list anew each time, the last one counts. */
const lastListOf = (projection, runId) => list(projection?.plans).findLast(p => p.kind === 'todo_list' && p.status !== 'superseded' && same(p.runId, runId) && list(p.steps).length)

/**
 * The tasks of this run alone, or null when it kept no list.
 *
 * Claude keeps one list for the whole thread, so the finished tasks of earlier runs stand in it. What the list before
 * this run already had as done is left out: the same id and the same text, because Codex, Antigravity and Claude's
 * older list only number their tasks. The texts still hold their secrets; whoever shows them hides those.
 * @returns {{ text: string, status: 'pending'|'running'|'completed' }[] | null}
 */
export function stepsOfRun(projection, runId) {
  const own = lastListOf(projection, runId)
  if (!own) return null
  const runs = list(projection?.runs)
  const ordinal = Number(runs.find(r => same(r.id, runId))?.ordinal)
  const earlier = runs.filter(r => Number(r.ordinal) < ordinal).sort((a, b) => b.ordinal - a.ordinal)
  let before = null
  for (const r of earlier) if ((before = lastListOf(projection, r.id))) break
  const key = s => JSON.stringify([String(s.id ?? ''), String(s.text ?? '')])
  const done = new Set(list(before?.steps).filter(s => s.status === 'completed').map(key))
  const steps = list(own.steps).filter(s => !(s.status === 'completed' && done.has(key(s))))
  return steps.length ? steps.map(s => ({ text: String(s.text ?? ''), status: STEP_STATES.has(s.status) ? s.status : 'pending' })) : null
}

/**
 * What a run left undone, for a card: the first open task that may be shown, and how many more there are. A task that
 * holds a secret is not named, but it counts. null when nothing is open or nothing of it can be named.
 * @param {ReturnType<typeof stepsOfRun>} steps
 * @returns {{ text: string, more: number } | null}
 */
export function openTask(steps) {
  const open = list(steps).filter(s => s.status !== 'completed')
  const text = open.map(s => safeLabel(stripMarkdown(s.text))).find(Boolean)
  return text ? { text, more: open.length - 1 } : null
}

// ---- the table of an answer --------------------------------------------------------------------------------------

const TABLE_SOURCE_MAX = 200_000

/**
 * The one table of an answer, when it has exactly one (outside code blocks), it fits a picture and no cell holds a
 * secret. Missing cells are ''.
 * @param {unknown} markdown
 * @param {{ minColumns?: number, maxColumns?: number, maxRows?: number }} [limits]
 * @returns {{ header: string[], rows: string[][] } | null}
 */
export function tableOf(markdown, { minColumns = 2, maxColumns = 4, maxRows = 8 } = {}) {
  const text = String(markdown ?? '')
  if (!text.includes('|') || text.length > TABLE_SOURCE_MAX) return null
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const [found, ...others] = tablesOf(lines)
  if (!found || others.length) return null
  const width = found.header.length
  if (width < minColumns || width > maxColumns || found.rows.length < 1 || found.rows.length > maxRows) return null
  // As a whole: a value is a password because of the column it stands in.
  if (safeRedact(lines.slice(found.start, found.end).join('\n')).redacted) return null
  const plain = cell => stripMarkdown(cell).replace(/\s+/g, ' ').trim()
  const rows = found.rows.map(cells => Array.from({ length: width }, (_, c) => plain(cells[c] ?? '')))
  const header = found.header.map(plain)
  // Once more without the marks, which can part a name from its value.
  if (safeRedact([header, header.map(() => '---'), ...rows].map(r => `| ${r.join(' | ')} |`).join('\n')).redacted) return null
  return { header, rows }
}

// ---- the context window ------------------------------------------------------------------------------------------

const time = value => {
  const at = typeof value === 'number' ? value : Date.parse(value ?? '')
  return Number.isFinite(at) ? at : null
}

/**
 * How full the thread's context window is, by the rules of T3's own display (client-runtime contextWindow.ts): the
 * newest report of the active provider thread's turns, without the ones of rewound runs; else what the provider thread
 * itself says; and after a compaction what that one left.
 *
 * The bar above the composer can stand one percent beside it: it rounds twice, and for Claude it reads the transcript,
 * without the tokens of the last reply. T3's own number is the one taken here.
 * @returns {{ percent: number, usedTokens: number, maxTokens: number } | null}
 */
export function contextOf(projection) {
  const activeId = projection?.thread?.activeProviderThreadId
  const active = list(projection?.providerThreads).find(p => same(p.id, activeId)) ?? null
  const rewound = new Set(list(projection?.runs).filter(r => r.status === 'rolled_back').map(r => String(r.id)))
  const dropped = new Set(list(projection?.attempts).filter(a => rewound.has(String(a.runId))).map(a => String(a.id)))

  let usage = null
  let at = null
  for (const turn of list(projection?.providerTurns)) {
    if (!turn.tokenUsage || (active && !same(turn.providerThreadId, active.id))) continue
    if (turn.runAttemptId && dropped.has(String(turn.runAttemptId))) continue
    const reported = time(turn.tokenUsage.updatedAt) ?? 0
    if (usage && reported < at) continue
    usage = turn.tokenUsage
    at = reported
  }
  if (!usage && active?.contextUsage) {
    usage = active.contextUsage
    at = time(active.updatedAt) ?? 0
  }
  let used = usage?.usedTokens
  let max = usage?.maxTokens

  const compaction = list(projection?.turnItems).findLast(i => i.type === 'compaction' && i.status === 'completed' && !(active && i.providerThreadId && !same(i.providerThreadId, active.id)))
  if (compaction && (at === null || (time(compaction.completedAt ?? compaction.updatedAt) ?? 0) > at)) {
    used = compaction.afterTokenCount
    max ??= active?.contextUsage?.maxTokens
  }

  if (!(Number.isFinite(used) && used > 0 && Number.isFinite(max) && max > 0)) return null
  return { percent: Math.round(Math.min(100, (used / max) * 100)), usedTokens: used, maxTokens: max }
}
