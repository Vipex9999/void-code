// Token Optimizer bar for T3 Code: drawn above the prompt box, laid out like the desktop band.
// Loaded by a small inline loader in T3 Code's index.html (local patch), served by bridge.mjs.
// Clawd acts out what the session does. The title line says the most urgent thing, with at most
// one button (Clean up / Clean up first). Click a mark for its details; ▾ unfolds the session
// facts; – folds the bar to one small marker. No hover pop-ups.
;(() => {
  if (window.__toT3Bar) return
  window.__toT3Bar = true

  // A test copy of Void Code hands its own ports to the window (void/desktop/ports.cjs); every normal start uses 24861.
  const BASE = 'http://127.0.0.1:' + ((window.voidPorts && window.voidPorts.bar) || 24861)
  const COMPOSER = '[data-chat-composer-main-surface="true"]'
  const EDITOR = '[data-composer-rich-text="true"]'
  const FOLD_KEY = 'token-optimizer-t3-bar-collapsed'
  const SHEET_KEY = 'token-optimizer-t3-bar-details'
  const POLL_MS = 3000
  const QUALITY_FLOOR = 70
  const LIMIT_WARN = 90
  const CACHE_WARNING_MS = 5 * 60_000
  // T3 Code reads limits again only every 5 minutes and only while its window is in front, so they stand still
  // while agents work in the background. Older than this while the bar is on screen: ask for a fresh read.
  const LIMITS_STALE_MS = 5 * 60_000

  let data = null
  let pictures = null
  let openCard = null
  let note = null
  let busy = null // 'dashboard' | 'clean' | null
  const stored = (key, fallback) => {
    try {
      return localStorage.getItem(key) ?? fallback
    } catch {
      return fallback
    }
  }
  const store = (key, value) => {
    try {
      localStorage.setItem(key, value)
    } catch {}
  }
  let collapsed = stored(FOLD_KEY, 'no') === 'yes'
  let sheetOpen = stored(SHEET_KEY, 'no') === 'yes'

  const css = `
#to-t3-bar{box-sizing:border-box;margin:0 0 8px 0;padding:8px 12px 8px 10px;border:1px solid var(--border,rgba(127,127,127,.25));border-radius:12px;
  background:var(--card,rgba(127,127,127,.06));color:var(--foreground,inherit);font:13px/1.35 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;
  display:flex;align-items:center;gap:12px;position:relative;min-width:0;user-select:none}
#to-t3-bar.to-folded{display:inline-flex;padding:2px 10px 2px 6px;gap:6px;border-radius:999px;font-size:12px}
#to-t3-bar .to-left{flex:none;display:flex;align-items:center;gap:8px}
#to-t3-bar .to-clawd{flex:none;width:72px;height:57px}
#to-t3-bar.to-folded .to-clawd{width:24px;height:19px}
#to-t3-bar .to-clawd svg{width:100%;height:100%;display:block}
#to-t3-bar .to-ctl-row{display:flex;gap:6px}
#to-t3-bar .to-body{display:flex;flex-direction:column;gap:6px;min-width:0;flex:1}
#to-t3-bar.to-folded .to-body{flex:none}
#to-t3-bar .to-head,#to-t3-bar .to-row{display:flex;align-items:center;gap:8px;flex-wrap:nowrap;min-width:0}
#to-t3-bar .to-say{display:flex;align-items:center;gap:6px;min-width:0;flex:1;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
#to-t3-bar .to-say svg{flex:none}
#to-t3-bar .to-lose{color:#d1453b;font-weight:700}
#to-t3-bar button{all:unset;cursor:pointer;border-radius:6px;padding:1px 5px;display:inline-flex;align-items:center;gap:5px;white-space:nowrap}
#to-t3-bar button:focus-visible{outline:2px solid var(--ring,#818cf8)}
#to-t3-bar .to-ctl{width:22px;height:22px;justify-content:center;padding:0;border-radius:6px;background:rgba(127,127,127,.22);font-size:11px}
#to-t3-bar .to-ctl:hover,#to-t3-bar .to-unfold:hover,#to-t3-bar .to-dash:hover,#to-t3-bar .to-mark:hover{background:rgba(127,127,127,.3)}
#to-t3-bar .to-action{flex:none;margin-left:auto;padding:4px 12px;border-radius:8px;background:var(--foreground,#f3f1ea);color:var(--background,#111);font-weight:600}
#to-t3-bar .to-action:hover{opacity:.9}
#to-t3-bar .to-title{font-weight:700;white-space:nowrap;flex:none}
#to-t3-bar .to-marks{display:flex;align-items:center;gap:2px 6px;flex-wrap:wrap;min-width:0;overflow:hidden}
#to-t3-bar .to-mark{padding:1px 3px}
#to-t3-bar .to-mark b{font-weight:700}
#to-t3-bar .to-mark span{opacity:.8}
#to-t3-bar .to-mark.to-open{background:rgba(127,127,127,.2)}
#to-t3-bar .to-dash{margin-left:auto;flex:none;opacity:.9}
#to-t3-bar .to-facts{display:flex;gap:16px;flex-wrap:wrap;opacity:.8}
#to-t3-bar .to-card{position:absolute;bottom:calc(100% + 6px);z-index:50;width:290px;padding:8px 10px;border-radius:10px;
  border:1px solid var(--border,rgba(127,127,127,.3));background:var(--popover,var(--card,#1b1b1b));color:var(--popover-foreground,inherit);
  box-shadow:0 6px 24px rgba(0,0,0,.25);white-space:normal;user-select:text;font-size:12px}
#to-t3-bar .to-card h4{margin:0 0 4px 0;font-size:12px;font-weight:600}
#to-t3-bar .to-card p{margin:3px 0;opacity:.85}
#to-t3-bar .to-dim{opacity:.6}
`
  const style = document.createElement('style')
  style.textContent = css
  document.head.appendChild(style)

  const chevron = d => `<svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="${d}" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`
  const CHEVRON_UP = chevron('M3 7.5 6 4.5 9 7.5')
  const TONE = { good: '#2f9e55', caution: '#c98a1b', bad: '#d1453b', cold: '#4f8fd0', none: 'rgba(127,127,127,.6)' }
  const pctTone = (p, warn = 60, bad = 80) => (p == null ? 'none' : p >= bad ? 'bad' : p >= warn ? 'caution' : 'good')

  function ring(pct, tone) {
    const c = 2 * Math.PI * 6
    const p = Math.max(0, Math.min(100, pct ?? 0))
    return `<svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6" fill="none" stroke="rgba(127,127,127,.3)" stroke-width="2.6"/>${
      p > 0 ? `<circle cx="8" cy="8" r="6" fill="none" stroke="${TONE[tone]}" stroke-width="2.6" stroke-linecap="round" stroke-dasharray="${((c * p) / 100).toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 8 8)"/>` : ''
    }</svg>`
  }
  const badge = (text, tone) =>
    `<svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true"><rect x="0.5" y="0.5" width="15" height="15" rx="4" fill="${TONE[tone]}"/><text x="8" y="11.6" text-anchor="middle" font-size="9.5" font-weight="700" fill="#fff" font-family="system-ui,sans-serif">${text}</text></svg>`
  const icon = (name, tone) => {
    const svg = pictures?.[`icon-${name}`]
    return svg ? `<span style="color:${TONE[tone] ?? 'currentColor'};display:inline-flex">${svg.replace(/<title>[\s\S]*?<\/title>/, '')}</span>` : ''
  }
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
  const clock = ms => (ms ? new Date(ms).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' }) : '—')
  const minutesLeft = ms => Math.max(0, Math.round((ms - Date.now()) / 60000))
  const span = ms => {
    const m = Math.max(0, Math.round(ms / 60000))
    return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${m % 60}m`
  }
  const tokens = n => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}K` : String(n))
  const gradeOf = s => (s >= 90 ? 'S' : s >= 80 ? 'A' : s >= 70 ? 'B' : s >= 55 ? 'C' : s >= 40 ? 'D' : 'F')
  const money = n => (n == null ? '--' : `$${n >= 100 ? Math.round(n) : n.toFixed(2)}`)

  // ---- limit windows, whatever the provider ----

  /** The windows of a thread's limits; an earlier service sent only fiveHour and week. */
  function windowsOf(lim) {
    if (lim?.kind !== 'limits') return []
    if (Array.isArray(lim.windows)) return lim.windows
    return [
      lim.fiveHour && { id: 'fiveHour', kind: 'session', mins: 300, scope: null, ...lim.fiveHour },
      lim.week && { id: 'week', kind: 'weekly', mins: 10080, scope: null, ...lim.week },
    ].filter(Boolean)
  }
  /** "5h"/"5-hour", "week"/"Weekly", … from the window's kind and length. */
  function periodOf(w) {
    if (w.kind === 'weekly') return { short: 'week', long: 'Weekly' }
    if (w.kind === 'monthly') return { short: 'month', long: 'Monthly' }
    const m = w.mins ?? (w.kind === 'session' ? 300 : null)
    if (m === 1440) return { short: 'day', long: 'Daily' }
    if (m && m % 60 === 0 && m < 1440) return { short: `${m / 60}h`, long: `${m / 60}-hour` }
    const label = String(w.label ?? w.id)
    return { short: label.length > 14 ? 'limit' : label.toLowerCase(), long: label }
  }
  /** "Claude 5-hour", "Gemini Weekly", "Fable Weekly": what the window is for, then its period. */
  const windowName = (lim, w) => `${w.scope ?? lim.family ?? ''} ${periodOf(w).long}`.trim()

  // ---- which thread the window shows ----

  /**
   * The thread open in T3 Code (its id is in the address, /<environment>/<thread>), described by
   * the service for whatever provider it runs on. On a new thread: the model picker's choice,
   * with that provider's limits and nothing measured yet.
   */
  function view() {
    const d = data
    if (!d) return null
    if (!d.threads) {
      // An older service: one Claude session at the top level.
      return { instance: 'claudeAgent', provider: 'Claude', modelName: d.model, scored: true, pose: d.pose, mood: d.mood, working: d.working, quality: d.quality, context: d.context, cache: d.cache, limits: { kind: 'limits', ...(d.limits ?? {}), family: 'Claude' }, details: d.details }
    }
    let href = location.href
    try {
      href = decodeURIComponent(href)
    } catch {}
    for (const [id, t] of Object.entries(d.threads)) if (t && href.includes(id)) return t
    const picker = (document.querySelector('[data-chat-provider-model-picker]')?.textContent ?? '').replace(/\s+/g, ' ').trim()
    let best = null
    for (const [name, m] of Object.entries(d.models ?? {})) {
      for (const key of [name, name.replace(/^Claude /, '')]) if (picker && picker.startsWith(key) && (!best || key.length > best.key.length)) best = { key, name, ...m }
    }
    const instance = best?.instance ?? 'claudeAgent'
    const pl = d.providerLimits ?? {}
    // Since service version 3 every model names its set of limits; earlier services knew three providers.
    const limits =
      best?.limits && d.limitSets?.[best.limits] ? d.limitSets[best.limits]
      : instance === 'claudeAgent' ? pl.claudeAgent
      : instance === 'antigravity' ? (/^(claude|gpt)/i.test(best?.slug ?? '') ? pl.antigravityShared : pl.antigravityGemini)
      : /^venice\//.test(best?.slug ?? '') ? pl.venice
      : { kind: 'none' }
    const provider = best?.provider ?? d.providers?.[instance]?.label ?? { claudeAgent: 'Claude', antigravity: 'Antigravity', opencode: 'OpenCode' }[instance] ?? instance
    const scored = (d.providers?.[instance]?.driver ?? instance) === 'claudeAgent'
    return { isNew: true, instance, provider, modelName: best?.name ?? (picker || null), scored, pose: 'idle', mood: 'calm', working: false, quality: null, context: null, cache: null, limits: limits ?? { kind: 'none' }, details: null }
  }

  // ---- the sentence (as Token Optimizer's ladder: first match wins, at most one button) ----

  function sentence() {
    if (busy === 'clean') return { icon: 'compact', tone: 'good', html: 'Cleaning up.' }
    if (busy === 'dashboard') return { icon: 'gauge', tone: 'good', html: 'Opening the dashboard.' }
    if (note) return { icon: 'ask', tone: 'caution', html: esc(note) }
    const d = view()
    if (!d) return { icon: 'check', tone: 'good', html: 'Waiting for the first figures.' }
    const wins = windowsOf(d.limits)
    const limitSay = l => {
      const name = esc(l.scope ? `${l.scope} ${periodOf(l).long.toLowerCase()}` : periodOf(l).long)
      const head = l.pct >= 100 ? `${name} limit reached.` : `${name} limit ${l.pct}% used.`
      return { icon: 'gauge', tone: 'bad', html: `${head}${l.resetsAt ? ` Renews ${esc(clock(l.resetsAt))}.` : ''}` }
    }
    const full = wins.find(l => l.pct >= 100) ?? wins.find(l => l.pct >= LIMIT_WARN)
    if (full) return limitSay(full)
    const bal = d.limits?.kind === 'balance' ? d.limits.balance : null
    if (bal && bal.usd != null && bal.usd < 1 && !(bal.diem > 0)) return { icon: 'gauge', tone: bal.usd <= 0 ? 'bad' : 'caution', html: `Venice balance ${esc(money(bal.usd))} left.` }
    const q = d.scored ? d.quality : null
    if (q && q.score < QUALITY_FLOOR) return { icon: 'slip', tone: 'bad', html: `Quality slipped to ${esc(q.grade ?? gradeOf(q.score))}.`, action: { id: 'clean', label: 'Clean up' } }
    if (!d.working && d.cache) {
      const left = d.cache.expiresAt - Date.now()
      const stake = d.context?.tokens
      if (left <= 0) {
        const what = stake ? `<span class="to-lose">${tokens(stake)} tokens</span>` : 'the whole context'
        return d.scored
          ? { icon: 'cold', tone: 'cold', html: `Cache is cold. Next message re-reads ${what} at full price. Cleaning up first makes later messages cheaper.`, action: { id: 'clean', label: 'Clean up first' } }
          : { icon: 'cold', tone: 'cold', html: `Cache is cold. Next message re-reads ${what} at full price.` }
      }
      if (left <= CACHE_WARNING_MS) {
        const s = Math.ceil(left / 1000)
        const when = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
        const what = stake ? `<span class="to-lose">${tokens(stake)} tokens</span>` : 'the whole context'
        return { icon: 'hourglass', tone: 'caution', html: `Cache drops in ${when}. Then the next message re-reads ${what}.` }
      }
    }
    // A provider that could show limits after an update says so (e.g. Antigravity before 1.5.22).
    if (d.limits?.kind === 'none' && /^Update /.test(d.limits.note ?? '')) return { icon: 'gauge', tone: 'caution', html: esc(d.limits.note.split(/[;(]/)[0].trim().replace(/\.?$/, '.')) }
    const model = esc(d.modelName ?? d.provider ?? 'Another model')
    if (d.isNew && !d.scored) return { icon: 'check', tone: 'good', html: `New thread · ${model} · quality is scored for Claude only.` }
    if (d.isNew) return { icon: 'check', tone: 'good', html: `New thread · ${model}.` }
    if (!d.scored) return { icon: 'check', tone: 'good', html: `${model} via ${esc(d.provider)} · quality is scored for Claude only.` }
    const n = d.details?.compactions ?? 0
    return { icon: 'check', tone: 'good', html: n > 0 ? `Compacts:${n} (observing).` : 'All clear.' }
  }

  // ---- Clawd ----

  let shownClawd = null
  function drawClawd(el) {
    if (!pictures) return
    const v = view()
    const pose = busy === 'clean' ? 'compact' : v?.pose ?? 'idle'
    // Always the light palette, as the desktop band does ("Clawd keeps his light palette, which
    // reads on both"): the dark palette's paler orange looked washed out in T3 Code's dark theme.
    const key = `light-${pose}-${v?.mood ?? 'calm'}`
    // Only a new pose is redrawn, so his animation keeps running between polls.
    if (key === shownClawd && el.firstChild) return
    const svg = pictures[key] ?? pictures['light-idle-calm']
    if (!svg) return
    el.innerHTML = svg.replace(/<title>[\s\S]*?<\/title>/, '') // no <title>: it would show as a hover tooltip
    shownClawd = key
  }

  // ---- marks and cards ----

  function marks() {
    const d = view()
    const out = []
    const q = d?.scored ? d.quality : null
    const who = esc(`${d?.modelName ?? 'This model'}${d?.provider ? ` via ${d.provider}` : ''}`)
    out.push({
      id: 'quality',
      icon: q ? badge(esc(q.grade ?? gradeOf(q.score)), q.score >= 80 ? 'good' : q.score >= QUALITY_FLOOR ? 'caution' : 'bad') : badge('–', 'none'),
      value: q ? String(q.score) : '--',
      label: 'quality',
      card: q
        ? [`Grade ${esc(q.grade ?? gradeOf(q.score))}, score ${q.score} of 100.`, 'How well the context is being used right now. Below 70 a clean-up (/compact) or a fresh start usually helps.', q.ageS > 300 ? `Measured ${Math.round(q.ageS / 60)} min ago.` : '']
        : d && !d.scored
          ? [`${who}.`, 'Token Optimizer scores Claude sessions only, so there is no quality grade for this model.']
          : ['Not measured yet for this session.', 'Token Optimizer scores the session after a few turns.'],
    })
    const cx = d?.context
    out.push({
      id: 'context',
      icon: ring(cx?.pct, pctTone(cx?.pct)),
      value: cx ? `${Math.round(cx.pct)}%` : '--',
      label: 'context',
      card: cx
        ? [`${Math.round(cx.pct)}% of the context window is filled${cx.tokens ? ` (${tokens(cx.tokens)} of ${tokens(cx.window)} tokens)` : ''}.`, 'Above about 80% quality tends to drop; clean up or start fresh.']
        : [d?.isNew ? 'Nothing sent in this thread yet.' : 'No context figures reported for this thread yet.'],
    })
    const ca = d?.cache
    const left = ca ? minutesLeft(ca.expiresAt) : null
    // Hit rate: how much of the last reply's input came from the cache (every provider that reports it).
    const hit = d?.cacheHit
    const hitLine = hit ? `${hit.pct}% of the last reply's input came from the cache (${tokens(hit.cached)} of ${tokens(hit.input)} tokens); that part is billed at the cheap cached price.` : ''
    out.push({
      id: 'cache',
      icon: ca
        ? ring((left / (ca.lifetimeS / 60)) * 100, left > 5 ? 'good' : left > 0 ? 'caution' : 'bad')
        : ring(hit?.pct ?? 0, hit ? (hit.pct >= 50 ? 'good' : 'caution') : 'none'),
      value: ca ? (left > 0 ? `${left}m` : 'cold') : hit ? `${hit.pct}%` : '--',
      label: ca && hit ? `cache · ${hit.pct}% hit` : hit ? 'cache hit' : 'cache',
      card: ca
        ? [left > 0 ? `The prompt cache stays warm for about ${left} more minutes (an estimate from the last reply).` : 'The prompt cache has probably expired; the next message re-reads the whole context at full price.', `Warm until ${esc(clock(ca.expiresAt))}.`, hitLine]
        : hit
          ? [hitLine, `${who} does not report how long the cache stays warm.`]
          : [d && !d.scored && !d.isNew ? `${who} does not report a cache clock.` : 'The cache clock starts after the first reply.'],
    })
    const lim = d?.limits
    if (lim?.kind === 'balance') {
      // Pay-as-you-go (Venice through OpenCode): the account balance instead of time limits.
      const b = lim.balance
      out.push({
        id: 'balance',
        icon: icon('saved', b?.usd != null && b.usd < 1 ? 'caution' : 'good'),
        value: money(b?.usd),
        label: 'balance',
        card: b
          ? [`Venice balance: ${esc(money(b.usd))}${b.diem ? `, ${b.diem.toFixed(2)} DIEM` : ''}.`, 'Venice bills this model per token; there are no 5-hour or weekly limits.', b.at ? `Read ${esc(clock(b.at))}.` : '']
          : ['Venice balance could not be read.'],
      })
      return out
    }
    const wins = windowsOf(lim)
    const from =
      lim?.source === 'codex-files'
        ? `From Codex's own session files, as its last reply on this PC saw them${lim.checkedAt ? `, ${esc(clock(lim.checkedAt))}` : ''}.`
        : lim?.checkedAt
          ? `As T3 Code's limit tracker last read it, ${esc(clock(lim.checkedAt))}${Date.now() - lim.checkedAt > LIMITS_STALE_MS ? ` (${span(Date.now() - lim.checkedAt)} ago; a fresh reading is on its way)` : ''}.`
          : ''
    // Every window that limits this model (Claude: 5h and week; Antigravity: Gemini or Claude & GPT; Codex,
    // Cursor and others as T3 Code reports them), at most four.
    for (const w of wins.slice(0, 4)) {
      const p = periodOf(w)
      out.push({
        id: `limit:${w.id}`,
        icon: ring(w.pct, pctTone(w.pct, 75, 90)),
        value: `${w.pct}%`,
        // Plain text: the mark shows it as is, the card's heading escapes it.
        label: w.scope && w.scope !== lim.family ? `${p.short} · ${String(w.scope).replace(/[&<>"]/g, '')}` : p.short.replace(/[&<>"]/g, ''),
        card: [`${esc(windowName(lim, w))} limit: ${w.pct}% used.`, w.resetsAt ? `Renews ${esc(clock(w.resetsAt))}.` : '', from],
      })
    }
    if (!wins.length) {
      // No readings: say why in the provider's own words (e.g. "Update Antigravity to 1.5.22 or newer").
      const placeholders = (lim?.kind === 'limits' || lim?.pending) && !lim?.note ? [['5h', '5-hour'], ['week', 'Weekly']] : [['limits', null]]
      for (const [label, name] of placeholders) {
        const family = lim?.family ? `${esc(lim.family)} ` : ''
        out.push({
          id: `limit:${label}`,
          icon: ring(null, 'none'),
          value: '--',
          label,
          card: lim?.note
            ? [`${family}limits: not available.`, esc(lim.note)]
            : name
              ? [`${family}${name} limit: not reported yet.`]
              : [`${who} reports no usage limits.`],
        })
      }
    }
    return out
  }

  function facts() {
    const v = view()
    const f = v?.details
    const model = v?.modelName ? esc(`${v.modelName}${v.provider ? ` · ${v.provider}` : ''}`) : ''
    if (!f) return `<span class="to-dim">No session yet.</span>${model ? `<span>${model}</span>` : ''}`
    const parts = []
    if (f.startedAt) parts.push(`${icon('clock')} Session ${span(Date.now() - f.startedAt)}`)
    parts.push(`${icon('tool')} ${f.toolCalls} tool call${f.toolCalls === 1 ? '' : 's'}`)
    if (f.compactions > 0) parts.push(`${icon('compact')} compacted ${f.compactions}×`)
    if (f.checkpointAt) parts.push(`${icon('bookmark')} checkpoint ${span(Date.now() - f.checkpointAt)} ago`)
    const tk = v?.tokens
    if (tk) {
      const extra = [tk.cached ? `${tokens(tk.cached)} cached` : '', tk.reasoning ? `${tokens(tk.reasoning)} thinking` : ''].filter(Boolean).join(', ')
      parts.push(`Last reply ${tokens(tk.input)} in${extra ? ` (${extra})` : ''}, ${tokens(tk.output ?? 0)} out`)
    }
    if (model) parts.push(model)
    return parts.map(p => `<span style="display:inline-flex;align-items:center;gap:5px">${p}</span>`).join('')
  }

  // ---- drawing ----

  let clawdEl = null
  let ctlEl = null
  let bodyEl = null
  function render(bar) {
    bar.classList.toggle('to-folded', collapsed)
    drawClawd(clawdEl)
    if (collapsed) {
      ctlEl.innerHTML = ''
      const v = view()
      const q = v?.scored ? v.quality : null
      bodyEl.innerHTML = `<button class="to-unfold" title="Show the Token Optimizer bar">${CHEVRON_UP} Token Optimizer${q ? ` <span class="to-dim">${esc(q.grade ?? '')}</span>` : ''}</button>`
      return
    }
    ctlEl.innerHTML =
      `<button class="to-ctl to-sheet" title="${sheetOpen ? 'Hide' : 'Show'} the session facts">${sheetOpen ? '▴' : '▾'}</button>` +
      `<button class="to-ctl to-fold" title="Fold the bar away">–</button>`
    const say = sentence()
    const list = marks()
    const card = list.find(m => m.id === openCard)
    bodyEl.innerHTML =
      `<div class="to-head"><span class="to-title">Token Optimizer</span><span class="to-say">${icon(say.icon, say.tone)}<span>${say.html}</span></span>` +
      (say.action ? `<button class="to-action" data-action="${say.action.id}">${esc(say.action.label)}</button>` : '') +
      `</div>` +
      `<div class="to-row"><div class="to-marks">${list
        .map(m => `<button class="to-mark${m.id === openCard ? ' to-open' : ''}" data-mark="${m.id}">${m.icon}<b>${m.value}</b><span>${m.label}</span></button>`)
        .join('')}</div><button class="to-dash" title="Open Token Optimizer's dashboard in the browser">Dashboard ↗</button></div>` +
      (sheetOpen ? `<div class="to-facts">${facts()}</div>` : '') +
      (card ? `<div class="to-card"><h4>${esc(card.label)}</h4>${card.card.filter(Boolean).map(t => `<p>${t}</p>`).join('')}</div>` : '')
    if (card) {
      const btn = bar.querySelector(`[data-mark="${card.id}"]`)
      const el = bar.querySelector('.to-card')
      if (btn && el) el.style.left = `${Math.max(0, Math.min(btn.getBoundingClientRect().left - bar.getBoundingClientRect().left, bar.clientWidth - 300))}px`
    }
  }

  function flash(bar, text) {
    note = text
    render(bar)
    setTimeout(() => {
      if (note === text) note = null
      render(bar)
    }, 4000)
  }

  async function openDashboard(bar) {
    if (busy) return
    busy = 'dashboard'
    render(bar)
    let ok = false
    try {
      const r = await fetch(`${BASE}/dashboard`, { method: 'POST' })
      ok = r.ok && (await r.json()).ok === true
    } catch {}
    busy = null
    if (!ok) flash(bar, 'Could not open the dashboard.')
    else render(bar)
  }

  /** Clean up = /compact in this thread: typed into the empty prompt box and sent, as if by hand. */
  async function cleanUp(bar) {
    if (busy) return
    const editor = document.querySelector(EDITOR)
    if (!editor) return flash(bar, 'No prompt box found.')
    if ((editor.textContent ?? '').trim() !== '') return flash(bar, 'Empty the prompt box first, then press Clean up.')
    busy = 'clean'
    render(bar)
    editor.focus()
    document.execCommand('insertText', false, '/compact')
    const enter = () => editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }))
    // The first Enter may only pick /compact from the command list; a second one sends it.
    for (let i = 0; i < 2; i++) {
      await new Promise(r => setTimeout(r, 250))
      if ((editor.textContent ?? '').trim() === '') break
      enter()
    }
    await new Promise(r => setTimeout(r, 400))
    if ((editor.textContent ?? '').trim() !== '') flash(bar, '/compact is in the prompt box: press Enter to send it.')
    setTimeout(() => {
      busy = null
      render(bar)
    }, 3000)
  }

  function onClick(e) {
    const bar = e.currentTarget
    const t = e.target.closest('button')
    if (!t) return
    e.preventDefault()
    e.stopPropagation()
    if (t.classList.contains('to-fold') || t.classList.contains('to-unfold')) {
      collapsed = !collapsed
      openCard = null
      store(FOLD_KEY, collapsed ? 'yes' : 'no')
    } else if (t.classList.contains('to-sheet')) {
      sheetOpen = !sheetOpen
      store(SHEET_KEY, sheetOpen ? 'yes' : 'no')
    } else if (t.classList.contains('to-dash')) {
      return void openDashboard(bar)
    } else if (t.dataset.action) {
      return void cleanUp(bar)
    } else if (t.dataset.mark) {
      openCard = openCard === t.dataset.mark ? null : t.dataset.mark
    }
    render(bar)
  }

  function makeBar() {
    const bar = document.createElement('div')
    bar.id = 'to-t3-bar'
    const left = document.createElement('div')
    left.className = 'to-left'
    clawdEl = document.createElement('div')
    clawdEl.className = 'to-clawd'
    ctlEl = document.createElement('div')
    ctlEl.className = 'to-ctl-row'
    left.append(clawdEl, ctlEl)
    bodyEl = document.createElement('div')
    bodyEl.className = 'to-body'
    bar.append(left, bodyEl)
    bar.addEventListener('click', onClick)
    // Keep T3 Code's own pointer handlers on the prompt from reacting to the bar.
    bar.addEventListener('mousedown', e => e.stopPropagation())
    render(bar)
    return bar
  }

  let bar = null
  // Settings → Extensions switches the bar off; the service then answers { enabled: false }.
  const switchedOff = () => data?.enabled === false
  function place() {
    if (switchedOff()) {
      bar?.remove()
      return
    }
    const surface = document.querySelector(COMPOSER)
    if (!surface) return
    // The bar sits just above the prompt box's frame, outside it. The frame is the outermost of the
    // surface's nearest ancestors that draws a border (on itself or its ::before/::after layer);
    // from there up through wrappers of the same height, so the bar lands beside the whole box.
    const bordered = el =>
      [getComputedStyle(el), getComputedStyle(el, '::before'), getComputedStyle(el, '::after')].some(
        cs => parseFloat(cs.borderTopWidth) > 0 && cs.borderTopStyle !== 'none',
      )
    let frame = null
    for (let el = surface, i = 0; el && i < 8; el = el.parentElement, i++) if (bordered(el)) frame = el
    frame = frame ?? surface.parentElement
    const height = el => el.getBoundingClientRect().height
    while (frame?.parentElement && frame.parentElement !== document.body && Math.abs(height(frame.parentElement) - height(frame)) < 1) frame = frame.parentElement
    if (!frame || !frame.parentElement) return
    if (!bar) bar = makeBar()
    if (bar.nextElementSibling !== frame) frame.parentElement.insertBefore(bar, frame)
  }

  // A click anywhere else closes an open card.
  document.addEventListener('click', e => {
    if (openCard && bar && !bar.contains(e.target)) {
      openCard = null
      render(bar)
    }
  })

  let queued = false
  let shownFor = ''
  new MutationObserver(() => {
    if (queued) return
    queued = true
    requestAnimationFrame(() => {
      queued = false
      place()
      // Another thread opened, or another model picked: redraw at once, not at the next poll.
      const now = `${location.href}|${document.querySelector('[data-chat-provider-model-picker]')?.textContent ?? ''}`
      if (bar && now !== shownFor) {
        shownFor = now
        render(bar)
      }
    })
  }).observe(document.body, { childList: true, subtree: true, characterData: true })

  async function loadPictures() {
    try {
      const r = await fetch(`${BASE}/clawd.json`, { cache: 'no-store' })
      if (r.ok) pictures = await r.json()
    } catch {}
    if (bar) render(bar)
  }
  /**
   * The limits on screen are older than LIMITS_STALE_MS (or not read yet): ask T3 Code to read them again.
   * VoidLimitsRefresh (void/web) hears the event and calls T3 Code's own limit refresh, the one its usage page
   * uses; it also keeps the asks for one provider at least a few minutes apart. Codex limits read from Codex's
   * own files are not T3 Code's to refresh.
   */
  function askForFreshLimits() {
    if (!bar?.isConnected || document.visibilityState !== 'visible') return
    const v = view()
    const lim = v?.limits
    if (!v?.instance || !lim || lim.source === 'codex-files') return
    const stale = lim.kind === 'limits' ? !lim.checkedAt || Date.now() - lim.checkedAt > LIMITS_STALE_MS : lim.pending === true
    if (stale) window.dispatchEvent(new CustomEvent('void:refresh-limits', { detail: { instance: v.instance } }))
  }
  async function poll() {
    try {
      const r = await fetch(`${BASE}/status`, { cache: 'no-store' })
      if (r.ok) data = await r.json()
    } catch {}
    place()
    if (bar?.isConnected) render(bar)
    if (!pictures && !switchedOff()) loadPictures()
    askForFreshLimits()
  }
  loadPictures()
  place()
  poll()
  setInterval(poll, POLL_MS)
  // Back at the window after a while: fresh figures at once, not at the next poll.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') poll()
  })
})()
