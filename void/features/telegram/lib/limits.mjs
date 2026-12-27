// The usage limits a picture or an answer in the chat may show, taken from T3's own provider list (server.getConfig).
//
// Which windows count and how they are rounded comes from the readers of the bar above the composer
// (extensions/usage/t3-caches.mjs), so phone and PC show the same number. T3's own pages round what is left instead of
// what is used; that differs only on an exact half (84.5 % used: 85 % in the bar and here, 84 % there).
//
// The provider list also holds mail addresses, folders and settings. Only what is named in Account and Window below
// leaves this file; nothing of it is stored or logged.
import { appliesTo, windowView } from '../../../extensions/usage/t3-caches.mjs'
import { safeLabel } from './redact.mjs'

/** T3 reads limits on its own only while its window is in front; older than this is asked for again. */
export const LIMITS_MAX_AGE_MS = 5 * 60_000

const PROVIDERS = { claudeAgent: 'Claude', codex: 'Codex', antigravity: 'Antigravity', cursor: 'Cursor', opencode: 'OpenCode' }
const MAIL = /\S+@\S+/

/**
 * @typedef {object} Window
 * @property {'hours'|'day'|'week'|'month'|'other'} kind   what it covers; render.mjs limitName() words it
 * @property {number|null} hours     for kind hours: 5
 * @property {string|null} label     for kind other: the provider's own name of it
 * @property {string|null} group     whom it limits when a provider meters groups apart ("Gemini", "Claude and GPT")
 * @property {number} percent        used, a whole number from 0 to 100
 * @property {number|null} resetsAt  epoch milliseconds, always ahead of now
 * @property {number|null} minutes   the window's length
 * @property {number|null} elapsed   how much of its time is over, 0 to 1
 *
 * @typedef {object} Account
 * @property {string} instanceId     T3's provider instance, to match a thread with; not for showing
 * @property {string} driver
 * @property {string} provider       "Claude", "Codex", …
 * @property {string|null} account   the instance's own name, only when the provider has several and it is safe to show
 * @property {number|null} checkedAt epoch milliseconds
 * @property {Window[]} windows      never empty
 */

const list = value => (Array.isArray(value) ? value.filter(Boolean) : [])
const time = value => (typeof value === 'string' ? Date.parse(value) || null : null)

/** The provider instances whose limits may be read (as T3's providersWithLimits). */
const withLimits = config => list(config?.providers).filter(p => typeof p.instanceId === 'string' && p.enabled !== false && p.installed !== false && p.availability !== 'unavailable' && p.usageLimits)

const wanted = (config, instanceId) => withLimits(config).filter(p => !instanceId || p.instanceId === instanceId)

/** Whether a window belongs on a card: a plan's plain allowances, not the ones of a single model or of extra credits. */
function shown(driver, window, all) {
  const id = String(window.id)
  if (driver === 'claudeAgent') return id === 'five_hour' || id === 'seven_day'
  // Codex' credit cap says something only for a plan without windows of its own (T3's exhaustedUsageWindow).
  if (driver === 'codex' && id === 'individual') return !all.some(w => w.id === 'primary' || w.id === 'secondary')
  return true
}

/** What a window covers, by the rules of the bar (voidTokenBar.ts, periodOf). */
function periodOf(view) {
  if (view.kind === 'weekly') return { kind: 'week', hours: null }
  if (view.kind === 'monthly') return { kind: 'month', hours: null }
  const minutes = view.mins ?? (view.kind === 'session' ? 300 : null)
  if (minutes === 1440) return { kind: 'day', hours: null }
  if (minutes && minutes % 60 === 0 && minutes < 1440) return { kind: 'hours', hours: minutes / 60 }
  return { kind: 'other', hours: null }
}

const ORDER = ['hours', 'day', 'week', 'month', 'other']

/** The slug behind a model name: a saved default is an alias of the model the provider offers as its default. */
const slugOf = (provider, model) => list(provider.models).find(m => list(m.aliases).includes(model))?.slug ?? model

function windowsOf(provider, model, now) {
  const all = list(provider.usageLimits.windows).filter(w => w.id !== undefined && w.id !== null)
  const slug = model ? slugOf(provider, model) : null
  const out = []
  for (const w of all) {
    if (!shown(provider.driver, w, all)) continue
    // Without a model every group is listed (the overview); with one, only what limits that model.
    if (slug && !appliesTo(w, provider.driver, slug)) continue
    // No number is no line: windowView() would read it as 0 %.
    if (typeof w.usedPercent !== 'number' || !Number.isFinite(w.usedPercent)) continue
    const view = windowView(w)
    // Its time is over: the percent belongs to the window before, the new one was not read yet.
    if (view.resetsAt !== null && view.resetsAt <= now) continue
    const period = periodOf(view)
    const label = period.kind === 'other' ? safeLabel(view.label) : null
    if (period.kind === 'other' && !label) continue
    const length = view.mins ? view.mins * 60_000 : 0
    out.push({
      ...period,
      label,
      group: period.kind === 'other' || !view.scope ? null : safeLabel(view.scope),
      percent: view.pct,
      resetsAt: view.resetsAt,
      minutes: view.mins,
      elapsed: view.resetsAt !== null && length > 0 ? Math.max(0, Math.min(1, (length - (view.resetsAt - now)) / length)) : null,
    })
  }
  // An Antigravity model of an unknown family: which group it draws on would be a guess.
  if (slug && provider.driver === 'antigravity' && new Set(out.map(w => w.group)).size > 1) return []
  return out.sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || (a.hours ?? 0) - (b.hours ?? 0))
}

/**
 * The limits as the chat may show them.
 * @param {unknown} config            server.getConfig's answer
 * @param {{ instanceId?: string|null, model?: string|null, now?: number }} [o]  a thread's provider instance and model:
 *   only its account, and with Antigravity only the group its model draws on. Without them: every account and group.
 * @returns {Account[]}
 */
export function limitsOf(config, { instanceId = null, model = null, now = Date.now() } = {}) {
  const drivers = withLimits(config).map(p => p.driver)
  const out = []
  for (const p of wanted(config, instanceId)) {
    const windows = windowsOf(p, model, now)
    if (!windows.length) continue
    const name = typeof p.displayName === 'string' && !MAIL.test(p.displayName) ? safeLabel(p.displayName) : null
    const several = drivers.filter(d => d === p.driver).length > 1
    out.push({
      instanceId: p.instanceId,
      driver: String(p.driver),
      provider: PROVIDERS[p.driver] ?? name ?? safeLabel(p.driver) ?? '',
      account: several ? name : null,
      checkedAt: time(p.usageLimits.checkedAt),
      windows,
    })
  }
  return out
}

/** Whether asking the providers again can bring something newer: a reading is old, or a window has started anew since. */
export function limitsStale(config, { instanceId = null, now = Date.now(), maxAgeMs = LIMITS_MAX_AGE_MS } = {}) {
  return wanted(config, instanceId).some(p => {
    const usage = p.usageLimits
    // Not allowed or not offered: asking changes nothing.
    if (usage.needsUsageAccess || usage.unavailable?.reason === 'unsupported') return false
    const at = time(usage.checkedAt)
    return at === null || now - at > maxAgeMs || list(usage.windows).some(w => (time(w.resetsAt) ?? Infinity) <= now)
  })
}
