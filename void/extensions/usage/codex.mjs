// Codex's own session files: ~/.codex/sessions/YYYY/MM/DD/rollout-<time>-<session id>.jsonl.
// Every reply adds an event_msg of type token_count with the tokens (total_token_usage, last_token_usage:
// input_tokens incl. cached_input_tokens, output_tokens, reasoning_output_tokens, total_tokens), the model's
// context window and the account's rate limits (primary = 5 hours, secondary = week; used_percent,
// window_minutes, resets_at in Unix seconds). Used when T3 Code has no figures of its own: Codex switched off in
// T3 Code while the Codex CLI or app is in use, or a thread whose turns carry no token use.
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs/promises'
import { attempt, ms, readdir, tailJsonLines } from './files.mjs'

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
const SESSION_MINS = 5 * 60
const WEEK_MINS = 7 * 24 * 60
const MONTH_MINS = 30 * 24 * 60

export function codexHome(env = process.env) {
  return env.CODEX_HOME && path.isAbsolute(env.CODEX_HOME) ? env.CODEX_HOME : path.join(os.homedir(), '.codex')
}

const indexes = new Map()
/** Every rollout file, newest name first (names start with their date), refreshed every 30 s. */
async function rollouts(home) {
  const hit = indexes.get(home)
  if (hit && Date.now() - hit.at < 30_000) return hit.files
  const files = []
  const root = path.join(home, 'sessions')
  const desc = list => list.filter(e => e.isDirectory()).map(e => e.name).sort().reverse()
  for (const y of desc(await readdir(root)))
    for (const m of desc(await readdir(path.join(root, y))))
      for (const d of desc(await readdir(path.join(root, y, m))))
        for (const f of (await readdir(path.join(root, y, m, d))).map(e => e.name).sort().reverse())
          if (/^rollout-.*\.jsonl$/.test(f)) files.push({ file: path.join(root, y, m, d, f), id: f.match(UUID)?.[0]?.toLowerCase() ?? null })
  indexes.set(home, { at: Date.now(), files })
  return files
}

/** The rollout file of one Codex session, by any of the ids T3 Code keeps for the thread. */
export async function codexSessionFile(home, ids) {
  const wanted = new Set(ids.map(id => String(id).toLowerCase()))
  return (await rollouts(home)).find(r => r.id && wanted.has(r.id))?.file ?? null
}

/** The newest token figures (and rate limits) in a rollout file. */
export async function codexLastUsage(file) {
  const rows = (await tailJsonLines(file, 1024 * 1024)) ?? []
  let usage = null
  let limits = null
  let model = null
  for (let i = rows.length - 1; i >= 0 && (!usage || !limits || !model); i--) {
    const r = rows[i]
    const p = r?.payload
    if (!p) continue
    if (!model && r.type === 'turn_context' && typeof p.model === 'string') model = p.model
    if (r.type !== 'event_msg' || p.type !== 'token_count') continue
    if (!limits && p.rate_limits) limits = { rateLimits: p.rate_limits, at: ms(r.timestamp) }
    const last = p.info?.last_token_usage
    if (!usage && last) {
      const input = last.input_tokens ?? 0
      const output = last.output_tokens ?? 0
      usage = {
        inputTokens: input,
        cachedInputTokens: last.cached_input_tokens ?? 0,
        outputTokens: output,
        reasoningOutputTokens: last.reasoning_output_tokens ?? 0,
        usedTokens: last.total_tokens ?? input + output,
        maxTokens: typeof p.info.model_context_window === 'number' ? p.info.model_context_window : null,
        at: ms(r.timestamp),
      }
    }
  }
  return { usage, model, limits }
}

/**
 * The account's windows from a rate_limits record, shaped as T3 Code shapes Codex's (codexUsageLimits.ts):
 * ids primary/secondary, kind from the duration. A window whose reset has passed is left out: it has renewed
 * since, and what was used of it after that (Codex in the cloud or on another machine counts too) is unknown.
 * Older Codex versions wrote resets_in_seconds instead, counted from the record's time `at`; a window with
 * neither is left out once it is older than its own length.
 */
export function codexWindows(rateLimits, now = Date.now(), at = null) {
  if (!rateLimits || (rateLimits.limit_id && rateLimits.limit_id !== 'codex')) return []
  const monthlyPlan = rateLimits.plan_type === 'free' || rateLimits.plan_type === 'go'
  const out = []
  for (const [id, fallback] of [['primary', monthlyPlan ? MONTH_MINS : SESSION_MINS], ['secondary', WEEK_MINS]]) {
    const w = rateLimits[id]
    if (!w || !Number.isFinite(w.used_percent)) continue
    const mins = typeof w.window_minutes === 'number' ? w.window_minutes : fallback
    const kind = mins >= MONTH_MINS ? 'monthly' : mins >= WEEK_MINS ? 'weekly' : 'session'
    const resetsAt =
      typeof w.resets_at === 'number' && w.resets_at > 0 ? w.resets_at * 1000
      : typeof w.resets_in_seconds === 'number' && at ? at + w.resets_in_seconds * 1000
      : null
    if (resetsAt !== null ? resetsAt <= now : !!at && now - at > mins * 60_000) continue
    out.push({
      id,
      kind,
      label: kind === 'session' ? 'Session' : kind === 'weekly' ? 'Weekly' : 'Monthly',
      usedPercent: Math.max(0, Math.min(100, w.used_percent)),
      ...(resetsAt ? { resetsAt: new Date(resetsAt).toISOString() } : {}),
      windowDurationMins: mins,
    })
  }
  return out
}

/** The account's limits as the newest Codex reply on this machine saw them, or null. */
export async function codexLatestLimits(home, now = Date.now()) {
  // Newest by name first; a resumed older session can be newer by time, so the first few are compared.
  const candidates = (await rollouts(home)).slice(0, 8)
  const stamped = await Promise.all(candidates.map(async r => ({ ...r, mtimeMs: (await attempt(() => fs.stat(r.file), null))?.mtimeMs ?? 0 })))
  stamped.sort((a, b) => b.mtimeMs - a.mtimeMs)
  for (const r of stamped) {
    const { limits } = await codexLastUsage(r.file)
    if (!limits) continue
    const windows = codexWindows(limits.rateLimits, now, limits.at)
    if (!windows.length) continue
    return { checkedAt: limits.at ? new Date(limits.at).toISOString() : null, windows, plan: limits.rateLimits.plan_type ?? null }
  }
  return null
}
