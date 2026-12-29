// Void Code: the rules of the token bar above the composer (VoidTokenBar.tsx), taken over from the old injected bar.js
// of the Token Optimizer extension: which thread the service's figures describe, which values the pill shows in which
// order, what warns and which figure stands on the edge. No texts here; the component words everything.

export const QUALITY_FLOOR = 70;
export const LIMIT_WARN = 90;
/** From here on a limit is close enough to its end to matter more than the 5-hour one. */
export const LIMIT_NEAR = 80;
export const CACHE_WARNING_MS = 5 * 60_000;
/** T3 Code reads limits only every 5 minutes and only while its window is in front; older than this: ask again. */
export const LIMITS_STALE_MS = 5 * 60_000;

export type Tone = "good" | "caution" | "bad" | "cold" | "none";
export type FigureKind = "clawd" | "prompti" | "funkel" | "voidf";
/** The eight poses every figure can act out; Clawd's extra poses fold into these. */
export type FigurePose = "idle" | "think" | "type" | "ask" | "done" | "cold" | "sleep" | "error";
export type Mood = "calm" | "worried" | "panic";

export interface LimitWindow {
  readonly id: string;
  readonly kind?: string | null;
  readonly mins?: number | null;
  readonly scope?: string | null;
  readonly label?: string | null;
  readonly pct: number;
  readonly resetsAt?: number | null;
}

export interface BarLimits {
  readonly kind?: "limits" | "balance" | "none";
  readonly windows?: readonly LimitWindow[];
  readonly family?: string | null;
  readonly source?: string | null;
  readonly checkedAt?: number | null;
  readonly note?: string | null;
  readonly pending?: boolean;
  readonly balance?: {
    readonly usd?: number | null;
    readonly diem?: number | null;
    readonly at?: number | null;
  } | null;
}

/** What decides the quality score most: nothing to name, compactions that went well, one not judged yet, a rough one, a
 * full context, or much in it that is no longer used. */
export interface QualityReason {
  readonly kind: "fine" | "compacted" | "judging" | "rough" | "full" | "unused";
  readonly count?: number;
}

export interface BarQuality {
  readonly score: number;
  readonly grade?: string | null;
  readonly ageS?: number | null;
  /** Measured by the rules before the current ones, which counted every compaction: no reason to act. */
  readonly old?: boolean;
  /** Not measured yet: the full score every new thread starts with. */
  readonly start?: boolean;
  readonly reason?: QualityReason | null;
}

export interface BarThread {
  readonly threadId?: string;
  readonly instance?: string | null;
  readonly driver?: string | null;
  readonly provider?: string | null;
  readonly model?: string | null;
  readonly modelName?: string | null;
  readonly scored?: boolean;
  readonly pose?: string | null;
  readonly mood?: string | null;
  readonly working?: boolean;
  readonly quality?: BarQuality | null;
  readonly context?: {
    readonly pct: number;
    readonly tokens?: number | null;
    readonly window?: number | null;
  } | null;
  readonly cache?: { readonly expiresAt: number; readonly lifetimeS?: number | null } | null;
  readonly cacheHit?: {
    readonly pct: number;
    readonly cached: number;
    readonly input: number;
  } | null;
  readonly tokens?: {
    readonly input: number;
    readonly output?: number | null;
    readonly cached?: number | null;
    readonly reasoning?: number | null;
  } | null;
  readonly limits?: BarLimits | null;
  readonly details?: {
    readonly startedAt?: number | null;
    readonly toolCalls?: number | null;
    readonly compactions?: number | null;
    readonly checkpointAt?: number | null;
  } | null;
}

export interface BarStatus {
  readonly ok?: boolean;
  readonly enabled?: boolean;
  readonly threads?: Readonly<Record<string, BarThread | null>>;
  readonly models?: Readonly<
    Record<
      string,
      {
        readonly instance?: string;
        readonly slug?: string;
        readonly provider?: string;
        readonly limits?: string;
      }
    >
  >;
  readonly limitSets?: Readonly<Record<string, BarLimits>>;
  readonly providers?: Readonly<
    Record<string, { readonly label?: string; readonly driver?: string }>
  >;
  readonly providerLimits?: Readonly<Record<string, BarLimits | undefined>>;
}

/** What the bar describes: the open thread as the service measured it, or a new thread from the model picker. */
export interface BarView extends BarThread {
  readonly isNew: boolean;
  readonly instance: string | null;
  readonly provider: string | null;
  readonly modelName: string | null;
  readonly scored: boolean;
  readonly limits: BarLimits;
}

export interface BarSelection {
  readonly instanceId?: string | null;
  readonly model?: string | null;
}

/** What T3 Code itself counts for the open thread; the card beside the chat shows the same figures. */
export interface LiveContext {
  readonly usedTokens: number | null;
  readonly maxTokens: number | null;
}

/**
 * The context as T3 Code counts it, so the bar and the card beside the chat never differ: the service reads the last
 * finished reply, which is behind while a reply runs and right after the thread was compacted.
 */
export function withLiveContext(view: BarView | null, live: LiveContext): BarView | null {
  const { usedTokens, maxTokens } = live;
  if (!view || usedTokens === null || maxTokens === null || maxTokens <= 0) return view;
  return {
    ...view,
    context: {
      pct: Math.min(100, (usedTokens / maxTokens) * 100),
      tokens: usedTokens,
      window: maxTokens,
    },
  };
}

/** From here on a thread is no longer new: if nothing measured it by now, the bar says so instead of showing 100. */
const START_TOOL_CALLS = 10;
const START_CONTEXT_PCT = 20;

/**
 * A new Claude thread starts at 100: nothing has used up its context yet. Token Optimizer measures with the first tool
 * call. A thread that runs on without a score has none (Token Optimizer is not set up, or fails), which 100 would hide.
 */
export function withStartingQuality(view: BarView | null): BarView | null {
  if (!view?.scored || view.quality) return view;
  const fresh = view.isNew
    ? !view.context
    : (view.details?.toolCalls ?? 0) < START_TOOL_CALLS &&
      (view.context?.pct ?? 0) < START_CONTEXT_PCT;
  return fresh ? { ...view, quality: { score: 100, grade: "S", start: true } } : view;
}

/** The open thread, else a new one with the picker's model: that provider's limits, nothing measured yet. */
export function resolveView(
  status: BarStatus | null,
  threadId: string | null,
  selection: BarSelection | null,
): BarView | null {
  if (!status?.threads) return null;
  const measured = threadId ? (status.threads[threadId] ?? null) : null;
  if (measured) {
    return {
      ...measured,
      isNew: false,
      instance: measured.instance ?? null,
      provider: measured.provider ?? null,
      modelName: measured.modelName ?? measured.model ?? null,
      scored: measured.scored === true,
      limits: measured.limits ?? { kind: "none" },
    };
  }
  const instance = selection?.instanceId ?? null;
  const slug = selection?.model ?? null;
  let name: string | null = null;
  let entry: { instance?: string; slug?: string; provider?: string; limits?: string } | null = null;
  for (const [modelName, m] of Object.entries(status.models ?? {})) {
    if (m.slug !== slug || slug === null) continue;
    // The same model under the picked provider wins over one of the same name elsewhere.
    if (entry === null || (m.instance === instance && entry.instance !== instance)) {
      entry = m;
      name = modelName;
    }
  }
  const own = instance ?? entry?.instance ?? null;
  const limits = (entry?.limits ? status.limitSets?.[entry.limits] : undefined) ??
    (own ? status.providerLimits?.[own] : undefined) ?? { kind: "none" as const };
  const driver = (own ? status.providers?.[own]?.driver : undefined) ?? own;
  return {
    isNew: true,
    instance: own,
    provider: entry?.provider ?? (own ? status.providers?.[own]?.label : undefined) ?? own,
    model: slug,
    modelName: name ?? slug,
    scored: driver === "claudeAgent",
    pose: "idle",
    mood: "calm",
    working: false,
    quality: null,
    context: null,
    cache: null,
    limits,
    details: null,
  };
}

export function windowsOf(limits: BarLimits | null | undefined): readonly LimitWindow[] {
  return limits?.kind === "limits" && Array.isArray(limits.windows) ? limits.windows : [];
}

/** What a window covers: hours, a day, a week, a month, or its own label. */
export type Period =
  | { readonly kind: "hours"; readonly hours: number }
  | { readonly kind: "day" | "week" | "month" }
  | { readonly kind: "label"; readonly label: string };

export function periodOf(w: LimitWindow): Period {
  if (w.kind === "weekly") return { kind: "week" };
  if (w.kind === "monthly") return { kind: "month" };
  const mins = w.mins ?? (w.kind === "session" ? 300 : null);
  if (mins === 1440) return { kind: "day" };
  if (mins && mins % 60 === 0 && mins < 1440) return { kind: "hours", hours: mins / 60 };
  return { kind: "label", label: String(w.label ?? w.id) };
}

/** By model, not by provider: Claude in Antigravity shows Clawd, GPT in Cursor shows Prompti. */
export function figureFor(view: Pick<BarView, "modelName" | "model"> | null): FigureKind {
  const text = `${view?.model ?? ""} ${view?.modelName ?? ""}`.toLowerCase();
  if (/claude|opus|sonnet|haiku|fable/.test(text)) return "clawd";
  if (/gpt|codex|openai|(^|[\s/_-])o\d/.test(text)) return "prompti";
  if (/gemini/.test(text)) return "funkel";
  return "voidf";
}

const POSE_MAP: Readonly<Record<string, FigurePose>> = {
  idle: "idle",
  wake: "idle",
  stop: "idle",
  think: "think",
  read: "think",
  compact: "think",
  type: "type",
  write: "type",
  lift: "type",
  ask: "ask",
  done: "done",
  cold: "cold",
  sleep: "sleep",
  error: "error",
};

/** The service's pose (Clawd knows fourteen) as one of the eight every figure draws. */
export function figurePose(pose: string | null | undefined): FigurePose {
  return POSE_MAP[pose ?? ""] ?? "idle";
}

export function moodOf(mood: string | null | undefined): Mood {
  return mood === "worried" || mood === "panic" ? mood : "calm";
}

export type ChipId = "quality" | "context" | "cache" | "balance" | `limit:${string}`;

export interface Chip {
  readonly id: ChipId;
  /** What the value is about: its place in the pill and, for all but the leading limit, its rank. */
  readonly slot: "context" | "week" | "cache" | "quality" | "five";
  readonly tone: Tone;
  /** The ring's fill, 0–100, or a grade badge for quality. */
  readonly pct: number | null;
  readonly grade?: string | null;
  readonly window?: LimitWindow;
}

export const pctTone = (p: number | null | undefined, warn = 60, bad = 80): Tone =>
  p == null ? "none" : p >= bad ? "bad" : p >= warn ? "caution" : "good";

export const gradeOf = (s: number): string =>
  s >= 90 ? "S" : s >= 80 ? "A" : s >= 70 ? "B" : s >= 55 ? "C" : s >= 40 ? "D" : "F";

export function qualityTone(score: number): Tone {
  return score >= 80 ? "good" : score >= QUALITY_FLOOR ? "caution" : "bad";
}

/** Minutes the prompt cache stays warm, or 0 once cold; null without a cache clock. */
export function cacheLeftMs(view: BarView | null, now: number): number | null {
  return view?.cache ? Math.max(0, view.cache.expiresAt - now) : null;
}

export function cacheTone(view: BarView | null, now: number): Tone {
  const left = cacheLeftMs(view, now);
  if (left === null)
    return view?.cacheHit ? (view.cacheHit.pct >= 50 ? "good" : "caution") : "none";
  return left <= 0 ? "cold" : left <= CACHE_WARNING_MS ? "caution" : "good";
}

/** Every value of the view, in the order of the details (quality, context, cache, then the limits). */
export function chipsOf(view: BarView | null, now: number): Chip[] {
  if (!view) return [];
  const out: Chip[] = [];
  if (view.scored) {
    const q = view.quality ?? null;
    out.push({
      id: "quality",
      slot: "quality",
      tone: q && !q.old ? qualityTone(q.score) : "none",
      pct: q ? q.score : null,
      grade: q ? (q.grade ?? gradeOf(q.score)) : null,
    });
  }
  const cx = view.context ?? null;
  out.push({ id: "context", slot: "context", tone: pctTone(cx?.pct), pct: cx ? cx.pct : null });
  const left = cacheLeftMs(view, now);
  const lifetime = (view.cache?.lifetimeS ?? 3600) * 1000;
  out.push({
    id: "cache",
    slot: "cache",
    tone: cacheTone(view, now),
    pct: left !== null ? (left / lifetime) * 100 : (view.cacheHit?.pct ?? null),
  });
  const lim = view.limits;
  if (lim.kind === "balance") {
    const usd = lim.balance?.usd ?? null;
    out.push({
      id: "balance",
      slot: "week",
      tone: usd != null && usd < 1 ? "caution" : "good",
      pct: null,
    });
    return out;
  }
  const wins = windowsOf(lim);
  for (const w of wins.slice(0, 4)) {
    out.push({
      id: `limit:${w.id}`,
      slot: periodOf(w).kind === "week" ? "week" : "five",
      tone: pctTone(w.pct, 75, LIMIT_WARN),
      pct: w.pct,
      window: w,
    });
  }
  if (wins.length === 0 && (lim.kind === "limits" || lim.pending) && !lim.note) {
    // Limits are coming but not read yet: the two usual windows, empty.
    out.push({
      id: "limit:fiveHour",
      slot: "five",
      tone: "none",
      pct: null,
      window: { id: "fiveHour", kind: "session", mins: 300, pct: 0 },
    });
    out.push({
      id: "limit:week",
      slot: "week",
      tone: "none",
      pct: null,
      window: { id: "week", kind: "weekly", mins: 10080, pct: 0 },
    });
  }
  return out;
}

export type Warning =
  | {
      readonly kind: "limit";
      readonly tone: "bad";
      readonly window: LimitWindow;
      readonly family: string | null;
      readonly focus: ChipId;
    }
  | {
      readonly kind: "balance";
      readonly tone: "bad" | "caution";
      readonly usd: number;
      readonly focus: ChipId;
    }
  | {
      readonly kind: "quality";
      readonly tone: "bad";
      readonly grade: string;
      readonly focus: ChipId;
      /** Null after a rough compaction: another one would not bring back what got lost. */
      readonly action: "clean" | null;
    }
  | {
      readonly kind: "cold";
      readonly tone: "cold";
      readonly stake: number | null;
      readonly focus: ChipId;
      readonly action: "clean" | null;
    }
  | {
      readonly kind: "cacheSoon";
      readonly tone: "caution";
      readonly leftMs: number;
      readonly stake: number | null;
      readonly focus: ChipId;
    }
  | { readonly kind: "update"; readonly tone: "caution"; readonly note: string };

export function warningOf(view: BarView | null, now: number): Warning | null {
  if (!view) return null;
  const wins = windowsOf(view.limits);
  const full = wins.find((w) => w.pct >= 100) ?? wins.find((w) => w.pct >= LIMIT_WARN);
  if (full)
    return {
      kind: "limit",
      tone: "bad",
      window: full,
      family: view.limits.family ?? null,
      focus: `limit:${full.id}`,
    };
  const bal = view.limits.kind === "balance" ? view.limits.balance : null;
  if (bal && bal.usd != null && bal.usd < 1 && !((bal.diem ?? 0) > 0)) {
    return {
      kind: "balance",
      tone: bal.usd <= 0 ? "bad" : "caution",
      usd: bal.usd,
      focus: "balance",
    };
  }
  const q = view.scored ? (view.quality ?? null) : null;
  if (q && !q.old && q.score < QUALITY_FLOOR) {
    return {
      kind: "quality",
      tone: "bad",
      grade: q.grade ?? gradeOf(q.score),
      focus: "quality",
      action: q.reason?.kind === "rough" ? null : "clean",
    };
  }
  const left = cacheLeftMs(view, now);
  if (!view.working && left !== null) {
    const stake = view.context?.tokens ?? null;
    if (left <= 0)
      return {
        kind: "cold",
        tone: "cold",
        stake,
        focus: "cache",
        action: view.scored ? "clean" : null,
      };
    if (left <= CACHE_WARNING_MS)
      return { kind: "cacheSoon", tone: "caution", leftMs: left, stake, focus: "cache" };
  }
  // A provider that could show limits after an update says so (e.g. Antigravity before 1.5.22).
  const note = view.limits.kind === "none" ? (view.limits.note ?? "") : "";
  if (/^Update /.test(note)) {
    return {
      kind: "update",
      tone: "caution",
      note: note.split(/[;(]/)[0]!.trim().replace(/\.?$/, "."),
    };
  }
  return null;
}

/**
 * What a hidden bubble stays hidden for: the same warning in the same thread. A new kind, a lower grade, a window that
 * runs full or another thread speaks up again; the countdown of the cache does not.
 */
export function warningKey(threadId: string | null, warning: Warning): string {
  const what = (() => {
    switch (warning.kind) {
      case "limit":
        return `limit:${warning.window.id}:${warning.window.pct >= 100 ? "full" : "near"}`;
      case "balance":
        return `balance:${warning.tone}`;
      case "quality":
        return `quality:${warning.grade}`;
      case "update":
        return `update:${warning.note}`;
      default:
        return warning.kind;
    }
  })();
  return `${threadId ?? "new"}|${what}`;
}

const SLOT_RANK = ["context", "cache", "week", "five", "quality"] as const;
const DISPLAY_RANK = ["quality", "context", "cache", "five", "week"] as const;

/**
 * The limit that stays in view however narrow the window gets: the 5-hour one, or the fullest as soon as any limit has
 * reached LIMIT_NEAR. Without a 5-hour limit the fullest one, or the balance.
 */
export function leadingLimit(chips: readonly Chip[]): ChipId | null {
  const limits = chips.filter((c) => c.window !== undefined || c.id === "balance");
  const fullest = limits.toSorted((a, b) => (b.pct ?? -1) - (a.pct ?? -1))[0] ?? null;
  if (fullest === null || (fullest.pct ?? 0) >= LIMIT_NEAR) return fullest?.id ?? null;
  const session = limits
    .filter((c) => c.slot === "five")
    .toSorted((a, b) => (b.pct ?? -1) - (a.pct ?? -1))[0];
  return (session ?? fullest).id;
}

/**
 * Importance: the leading limit, then what warns (its bubble has the words), then context, cache, the other limits and
 * quality; among windows of one kind the fuller one first. The pill shows at most five and hides from the last one up
 * as it gets narrow.
 */
export function rankChips(chips: readonly Chip[], warning: Warning | null): Chip[] {
  const focus = warning && "focus" in warning ? warning.focus : null;
  const lead = leadingLimit(chips);
  return [...chips].sort(
    (a, b) =>
      Number(b.id === lead) - Number(a.id === lead) ||
      Number(b.id === focus) - Number(a.id === focus) ||
      SLOT_RANK.indexOf(a.slot) - SLOT_RANK.indexOf(b.slot) ||
      (b.pct ?? -1) - (a.pct ?? -1),
  );
}

export interface PillChip extends Chip {
  /** 1 = most important; the pill hides from 5 down as it gets narrow. */
  readonly prio: number;
}

/** The pill's values: the five most important, shown in the steady order quality, context, cache, 5 h, week. */
export function pillChips(chips: readonly Chip[], warning: Warning | null): PillChip[] {
  return rankChips(chips, warning)
    .slice(0, 5)
    .map((chip, i) => ({ ...chip, prio: i + 1 }))
    .sort((a, b) => DISPLAY_RANK.indexOf(a.slot) - DISPLAY_RANK.indexOf(b.slot) || a.prio - b.prio);
}

/** The limits on screen are old (or not read yet): the instance to ask T3 Code to read again, else null. */
export function staleLimitsInstance(view: BarView | null, now: number): string | null {
  const lim = view?.limits;
  if (!view?.instance || !lim || lim.source === "codex-files") return null;
  const stale =
    lim.kind === "limits"
      ? !lim.checkedAt || now - lim.checkedAt > LIMITS_STALE_MS
      : lim.pending === true;
  return stale ? view.instance : null;
}

/** 1.2M, 1M, 52K, 900. */
export function compactTokens(n: number): string {
  return n >= 1e6
    ? `${Number((n / 1e6).toFixed(1))}M`
    : n >= 1000
      ? `${Math.round(n / 1000)}K`
      : String(n);
}

/** m:ss for the last minutes of the cache. */
export function clockLeft(ms: number): string {
  const s = Math.ceil(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
