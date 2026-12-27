// T3 Code's provider status caches (~/.void/caches/<instance id>.json), one per provider instance.
// T3 Code writes them itself; each holds the provider's name, its models and, when T3 Code can read them, its
// usage limits (usageLimits.windows: id, kind session|weekly|monthly|other, label, usedPercent, resetsAt,
// optionally modelIds/providerIds). Reading them covers every provider T3 Code knows, also ones added later.
import path from 'node:path'
import { ms, readJson, readdir } from './files.mjs'

/** Every provider instance with a cache file: instance id -> what the bar needs from it. */
export async function readProviderCaches(dir) {
  const out = new Map()
  for (const entry of await readdir(dir)) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue
    const cache = await readJson(path.join(dir, entry.name))
    if (!cache || typeof cache !== 'object') continue
    // Other files live here too (sign-in bindings, version probes): a provider cache names its driver.
    if (typeof cache.driver !== 'string' && typeof cache.displayName !== 'string') continue
    const instance = typeof cache.instanceId === 'string' ? cache.instanceId : entry.name.slice(0, -5)
    out.set(instance, {
      instance,
      driver: typeof cache.driver === 'string' ? cache.driver : instance,
      label: cache.displayName ?? instance,
      enabled: cache.enabled !== false,
      version: typeof cache.version === 'string' ? cache.version : null,
      models: Object.fromEntries((cache.models ?? []).filter(m => m?.slug).map(m => [m.slug, m.name ?? m.slug])),
      usage: cache.usageLimits && typeof cache.usageLimits === 'object' ? cache.usageLimits : null,
      compatibility: cache.compatibilityAdvisory ?? null,
    })
  }
  return out
}

// Label parts that only name the period ("Session", "Weekly", "5-hour", "Monthly credit limit"); the rest names
// what the window is for ("Gemini Models · 5-hour" -> "Gemini", "Weekly · Fable" -> "Fable").
const PERIOD = /^(session|weekly|monthly|daily|hourly|quota|\d+\s*-?\s*(hour|day|minute|week)s?|.*\blimit)$/i

/** What a window is for, from its label, or null for the provider's plain allowance. */
export function scopeOf(label) {
  const parts = String(label ?? '')
    .split('·')
    .map(p => p.trim())
    .filter(p => p && !PERIOD.test(p))
  return parts.length ? parts.join(' · ').replace(/\s+models?$/i, '') || null : null
}

const KIND_ORDER = { session: 0, weekly: 1, monthly: 2, other: 3 }

/** One limit window as the bar shows it. */
export function windowView(w) {
  const pct = Math.max(0, Math.min(100, Math.round(Number(w.usedPercent) || 0)))
  return {
    id: String(w.id),
    kind: KIND_ORDER[w.kind] === undefined ? 'other' : w.kind,
    label: w.label ?? String(w.id),
    scope: scopeOf(w.label),
    pct,
    resetsAt: ms(w.resetsAt),
    mins: typeof w.windowDurationMins === 'number' ? w.windowDurationMins : null,
  }
}

const scopeToken = name => name.toLowerCase().replace(/[^a-z0-9]+/g, '_')

/**
 * Whether a window limits this model. Follows T3 Code's own rules (packages/shared/src/usageLimits.ts,
 * exhaustedUsageWindow, and windowLimitsModel for Claude): modelIds/providerIds when given; Claude's
 * "seven_day_<model>" windows only for that model; Antigravity meters Gemini and Claude/GPT ("3p-") apart;
 * OpenCode's "go_" windows only for OpenCode Go models; Cursor's "Cursor Models" pool only for its own models.
 */
export function appliesTo(w, driver, model) {
  if (Array.isArray(w.modelIds) && model && !w.modelIds.includes(model)) return false
  if (Array.isArray(w.providerIds) && model && !w.providerIds.includes(model.split('/')[0] ?? '')) return false
  const id = String(w.id ?? '')
  switch (driver) {
    case 'claudeAgent':
      return !id.startsWith('seven_day_') || (!!model && scopeToken(model).includes(id.slice('seven_day_'.length)))
    case 'antigravity': {
      const pool = id.match(/^(gemini|3p)-/)?.[1]
      // A thread without a model yet runs Antigravity's default, a Gemini model.
      const family = model ? model.match(/^(gemini|claude|gpt)-/i)?.[1]?.toLowerCase() : 'gemini'
      return pool === undefined || family === undefined || (pool === 'gemini') === (family === 'gemini')
    }
    case 'opencode':
      return !id.startsWith('go_') || !!model?.startsWith('opencode-go/')
    case 'cursor':
      // Cursor's own models (Auto, Composer, Grok) draw on "Cursor Models" and then "Other Models"; every other
      // model only on "Other Models". "Overall" covers all of them.
      return id !== 'autoPercentUsed' || !model || /^(auto|default|grok|composer)/.test(model)
    default:
      return true
  }
}

/** The windows that limit one model of a provider instance, plain allowance first, then by period. */
export function windowsFor(entry, model) {
  const raw = Array.isArray(entry?.usage?.windows) ? entry.usage.windows : []
  return raw
    .filter(w => w && w.id != null && appliesTo(w, entry.driver, model))
    .map(windowView)
    .sort((a, b) => (a.scope ? 1 : 0) - (b.scope ? 1 : 0) || KIND_ORDER[a.kind] - KIND_ORDER[b.kind])
}

/** Why a provider shows no limits, in its own words when T3 Code has them; null when nothing is known. */
export function missingLimitsNote(entry) {
  if (!entry) return null
  const usage = entry.usage
  if (usage?.unavailable?.message) return usage.unavailable.message
  if (usage?.needsUsageAccess) return `Void Code needs your permission to read ${entry.label}'s limits (Settings → Agents → Providers).`
  if (usage?.unavailable?.reason === 'unsupported') return `${entry.label} does not report usage limits.`
  if (usage?.unavailable?.reason === 'probeFailed') return `Void Code could not read ${entry.label}'s limits.`
  if (usage) return null
  // No reading at all. Antigravity reports limits only from 1.5.22 on (`agy usage`, antigravityUsageLimits.ts).
  // Only Antigravity: for other providers an older version says nothing about whether they would report limits.
  if (entry.driver !== 'antigravity') return null
  if (entry.version && older(entry.version, ANTIGRAVITY_USAGE_MIN)) {
    return `Update Antigravity to ${ANTIGRAVITY_USAGE_MIN} or newer to see its limits; ${entry.version} is installed (Settings → Agents → Providers → Antigravity).`
  }
  const c = entry.compatibility
  if (c && c.status && c.status !== 'supported' && c.recommendedRange) {
    return `Update ${entry.label} to ${c.recommendedRange} to see its limits${entry.version ? `; ${entry.version} is installed` : ''}.`
  }
  return null
}

export const ANTIGRAVITY_USAGE_MIN = '1.5.22'
/** "1.5.16" older than "1.5.22". */
export function older(version, than) {
  const a = String(version).split(/[.+-]/).slice(0, 3).map(Number)
  const b = String(than).split('.').map(Number)
  for (let i = 0; i < 3; i++) if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) < (b[i] || 0)
  return false
}
