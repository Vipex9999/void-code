// Usage figures for every provider: context, prompt cache and limits, read from what the providers and T3 Code
// already write to disk. Plain Node, no dependencies, read-only. Used by the Token Optimizer bar
// (void/features/token-optimizer/service.mjs); kept apart from it so it can serve other parts of Void Code too.
//
//   t3-caches.mjs   T3 Code's provider caches: limits for every provider T3 Code reads limits for
//   codex.mjs       Codex's session files: tokens and limits when T3 Code has none
//   gemini-cli.mjs  Gemini CLI's session files: tokens and cache for threads run through Gemini CLI
import { codexHome, codexLatestLimits } from './codex.mjs'
import { readProviderCaches } from './t3-caches.mjs'

export { readProviderCaches, windowsFor, windowView, appliesTo, scopeOf, missingLimitsNote } from './t3-caches.mjs'
export { codexHome, codexSessionFile, codexLastUsage, codexLatestLimits, codexWindows } from './codex.mjs'
export { geminiHome, geminiSessionFile, geminiLastUsage, geminiWindow } from './gemini-cli.mjs'

/** Share of the input served from the prompt cache, in percent (input counts the cached tokens too). */
export function hitPct(usage) {
  const input = usage?.inputTokens
  const hit = usage?.cachedInputTokens
  if (typeof input !== 'number' || typeof hit !== 'number' || input <= 0) return null
  return Math.max(0, Math.min(100, Math.round((hit / input) * 100)))
}

/**
 * Every provider instance T3 Code has a cache for, plus Codex from its own files when T3 Code reads no Codex
 * limits (Codex switched off in T3 Code, or never probed). Each entry: instance, driver, label, enabled, models,
 * usage {checkedAt, windows[]}, source ('t3-cache' | 'codex-files').
 */
export async function collectProviders({ cachesDir, codex = codexHome(), now = Date.now() }) {
  const providers = await readProviderCaches(cachesDir)
  for (const p of providers.values()) p.source = 't3-cache'
  const t3Codex = [...providers.values()].find(p => p.driver === 'codex' && p.usage?.windows?.length)
  if (!t3Codex) {
    const files = await codexLatestLimits(codex, now)
    if (files) {
      const entry = [...providers.values()].find(p => p.driver === 'codex') ?? { instance: 'codex', driver: 'codex', label: 'Codex', enabled: false, version: null, models: {}, compatibility: null, virtual: true }
      providers.set(entry.instance, { ...entry, usage: { checkedAt: files.checkedAt, windows: files.windows }, plan: files.plan, source: 'codex-files' })
    }
  }
  return providers
}

/**
 * T3 Code's "HTTP quota source" answer (HttpQuotaResponse v1, packages/contracts/src/providerUsageLimits.ts):
 * only the limits T3 Code cannot read itself, so nothing shows twice.
 */
export function quotaResponse(providers) {
  const accounts = []
  for (const p of providers.values()) {
    if (p.source === 't3-cache' || !p.usage?.windows?.length) continue
    accounts.push({
      id: `void-${p.instance}-${p.source}`,
      label: `${p.label} (${p.source === 'codex-files' ? 'from Codex sessions' : p.source})`,
      ...(p.virtual ? {} : { providerInstanceId: p.instance }),
      windows: p.usage.windows.map(w => ({ id: w.id, kind: w.kind, label: w.label, usedPercent: w.usedPercent, ...(w.resetsAt ? { resetsAt: w.resetsAt } : {}) })),
    })
  }
  return { version: 1, accounts }
}
