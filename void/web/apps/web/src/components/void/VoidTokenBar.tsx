// Void Code: the Token Optimizer's bar above the composer (C + D1 of the redesign). The figure of the model stands on
// the top edge of the composer stack, the value pill lies on that edge, a bubble speaks up only when something warns,
// and a tap on the figure or on the arrow opens the details above both. The service behind it is the Token
// Optimizer extension (voidTokenStatus.ts); the rules live in voidTokenBar.ts.
import { useNavigate } from "@tanstack/react-router";
import { useGT, useLocale } from "gt-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { observeResize } from "../../lib/observeResize";
import { VoidFigure } from "./VoidFigures";
import "./voidTokenBar.css";
import {
  type BarView,
  type Chip,
  type FigurePose,
  type Mood,
  type Period,
  type Tone,
  type Warning,
  CACHE_WARNING_MS,
  LIMITS_STALE_MS,
  cacheLeftMs,
  chipsOf,
  clockLeft,
  compactTokens,
  figureFor,
  figurePose,
  moodOf,
  periodOf,
  pillChips,
  resolveView,
  staleLimitsInstance,
  warningKey,
  warningOf,
  windowsOf,
} from "./voidTokenBar";
import { VOID_REFRESH_LIMITS_EVENT } from "./voidLimitsRefresh";
import { setPickedModel, usePickedModel, useTokenStatus } from "./voidTokenStatus";

// The values are in void-theme.css.
const TONE: Readonly<Record<Tone, string>> = {
  good: "var(--void-tone-good)",
  caution: "var(--void-tone-caution)",
  bad: "var(--void-tone-bad)",
  cold: "var(--void-tone-cold)",
  none: "var(--void-tone-none)",
};
const TRACK = "var(--void-tone-track)";
const BADGE_TEXT = "var(--void-tone-badge-text)";
const EDITOR = '[data-composer-rich-text="true"]';
// A tap on the bubble hides it for as long as that warning lasts (voidTokenBar.ts, warningKey); while the window is
// open, so another thread or a remount does not bring it back. Its going away takes as long as in voidTokenBar.css.
const hiddenWarnings = new Set<string>();
const BUBBLE_OUT_MS = 180;
type GT = ReturnType<typeof useGT>;

function Ring({ pct, tone, size = 17 }: { pct: number | null; tone: Tone; size?: number }) {
  const c = 2 * Math.PI * 6;
  const p = Math.max(0, Math.min(100, pct ?? 0));
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden className="shrink-0">
      <circle cx={8} cy={8} r={6} fill="none" stroke={TRACK} strokeWidth={2.6} />
      {p > 0 ? (
        <circle
          cx={8}
          cy={8}
          r={6}
          fill="none"
          stroke={TONE[tone]}
          strokeWidth={2.6}
          strokeLinecap="round"
          strokeDasharray={`${((c * p) / 100).toFixed(1)} ${c.toFixed(1)}`}
          transform="rotate(-90 8 8)"
        />
      ) : tone === "cold" ? (
        <circle cx={8} cy={8} r={6} fill="none" stroke={TONE.cold} strokeWidth={2.6} />
      ) : null}
    </svg>
  );
}

function Badge({ text, tone, size = 17 }: { text: string; tone: Tone; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden className="shrink-0">
      <rect x={0.5} y={0.5} width={15} height={15} rx={4} fill={TONE[tone]} />
      <text
        x={8}
        y={11.6}
        textAnchor="middle"
        fontSize={9.5}
        fontWeight={700}
        fill={BADGE_TEXT}
        fontFamily="Segoe UI,system-ui,sans-serif"
      >
        {text}
      </text>
    </svg>
  );
}

function ChevronUp() {
  return (
    <svg width={12} height={12} viewBox="0 0 12 12" aria-hidden>
      <path
        d="M3 7.5 6 4.5 9 7.5"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.6}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function useFormat() {
  const locale = useLocale();
  const percent = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0 });
  const when = new Intl.DateTimeFormat(locale, {
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
  return {
    pct: (n: number) => percent.format(Math.round(n) / 100),
    clock: (ms: number) => when.format(ms),
  };
}
type Format = ReturnType<typeof useFormat>;

/** 12 min, 1 h 5 min. */
function span(gt: GT, ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60000));
  return minutes < 60
    ? gt`${{ minutes }} min`
    : gt`${{ hours: Math.floor(minutes / 60) }} h ${{ minutes: minutes % 60 }} min`;
}

const money = (n: number | null | undefined) =>
  n == null ? "--" : `$${n >= 100 ? Math.round(n) : n.toFixed(2)}`;

function periodLabel(gt: GT, period: Period): string {
  switch (period.kind) {
    case "hours":
      return gt`${{ hours: period.hours }} h`;
    case "day":
      return gt`Day`;
    case "week":
      return gt`Week`;
    case "month":
      return gt`Month`;
    default:
      return period.label;
  }
}

function limitName(gt: GT, period: Period): string {
  switch (period.kind) {
    case "hours":
      return gt`${{ hours: period.hours }}-hour limit`;
    case "day":
      return gt`Daily limit`;
    case "week":
      return gt`Weekly limit`;
    case "month":
      return gt`Monthly limit`;
    default:
      return gt`${{ label: period.label }} limit`;
  }
}

/** "Weekly limit (Claude)": the window and whom it limits. */
function windowTitle(
  gt: GT,
  w: NonNullable<Chip["window"]>,
  family: string | null | undefined,
): string {
  const name = limitName(gt, periodOf(w));
  const scope = w.scope ?? family ?? null;
  return scope ? gt`${{ name }} (${{ scope }})` : name;
}

interface Worded {
  readonly icon: ReactNode;
  readonly value: string;
  readonly label: string;
  readonly explain: readonly string[];
  readonly source?: string;
}

function wordChip(gt: GT, chip: Chip, view: BarView, f: Format, now: number, big = false): Worded {
  const { pct, clock } = f;
  const size = big ? 22 : 17;
  if (chip.id === "quality") {
    const q = view.quality ?? null;
    return {
      icon: <Badge text={chip.grade ?? "–"} tone={chip.tone} size={size} />,
      value: q ? String(q.score) : "--",
      label: gt`Quality`,
      explain: q
        ? [
            gt`Grade ${{ grade: chip.grade ?? "" }}, ${{ score: q.score }} of 100. How well the context is used right now; below 70 cleaning up or a new thread usually helps.`,
          ]
        : [gt`Not measured yet. Token Optimizer scores the session after a few turns.`],
      ...(q?.ageS && q.ageS > 300
        ? { source: gt`Measured ${{ span: span(gt, q.ageS * 1000) }} ago.` }
        : {}),
    };
  }
  if (chip.id === "context") {
    const cx = view.context ?? null;
    return {
      icon: <Ring pct={chip.pct} tone={chip.tone} size={size} />,
      value: cx ? pct(cx.pct) : "--",
      label: gt`Context`,
      explain: cx
        ? [
            cx.tokens && cx.window
              ? gt`${{ pct: pct(cx.pct) }} of the context window is filled (${{ used: compactTokens(cx.tokens) }} of ${{ size: compactTokens(cx.window) }} tokens). Above about 80% quality tends to drop.`
              : gt`${{ pct: pct(cx.pct) }} of the context window is filled. Above about 80% quality tends to drop.`,
          ]
        : [
            view.isNew
              ? gt`Nothing sent in this thread yet.`
              : gt`No context figures for this thread yet.`,
          ],
    };
  }
  if (chip.id === "cache") {
    const left = cacheLeftMs(view, now);
    const hit = view.cacheHit ?? null;
    const hitLine = hit
      ? gt`${{ pct: pct(hit.pct) }} of the last input came from the cache (${{ cached: compactTokens(hit.cached) }} of ${{ input: compactTokens(hit.input) }} tokens).`
      : null;
    if (left !== null) {
      return {
        icon: <Ring pct={chip.pct} tone={chip.tone} size={size} />,
        value: left <= 0 ? gt`cold` : left <= CACHE_WARNING_MS ? clockLeft(left) : span(gt, left),
        label: gt`Cache`,
        explain: [
          left > 0
            ? gt`The prompt cache stays warm for about ${{ span: span(gt, left) }} (estimated from the last reply).`
            : gt`The prompt cache has probably expired; the next message re-reads the whole context at full price.`,
          ...(hitLine ? [hitLine] : []),
        ],
        ...(left > 0 && view.cache
          ? { source: gt`Warm until ${{ when: clock(view.cache.expiresAt) }}.` }
          : {}),
      };
    }
    return {
      icon: <Ring pct={chip.pct} tone={chip.tone} size={size} />,
      value: hit ? pct(hit.pct) : "--",
      label: hit ? gt`Cache hit` : gt`Cache`,
      explain: hit
        ? [
            hitLine ?? "",
            gt`${{ provider: view.provider ?? view.modelName ?? "" }} does not report how long the cache stays warm.`,
          ]
        : [gt`The cache clock starts after the first reply.`],
    };
  }
  if (chip.id === "balance") {
    const b = view.limits.balance ?? null;
    return {
      icon: <Ring pct={null} tone={chip.tone} size={size} />,
      value: money(b?.usd),
      label: gt`Balance`,
      explain: [
        gt`Balance: ${{ money: money(b?.usd) }}.`,
        gt`Billed per token; there are no time limits.`,
      ],
      ...(b?.at ? { source: gt`Read ${{ when: clock(b.at) }}.` } : {}),
    };
  }
  const w = chip.window!;
  const lim = view.limits;
  const period = periodOf(w);
  const label =
    w.scope && w.scope !== lim.family
      ? `${periodLabel(gt, period)} · ${w.scope}`
      : periodLabel(gt, period);
  const stale = lim.checkedAt ? now - lim.checkedAt > LIMITS_STALE_MS : false;
  const source =
    lim.source === "codex-files"
      ? lim.checkedAt
        ? gt`From Codex's own session files, as of ${{ when: clock(lim.checkedAt) }}.`
        : gt`From Codex's own session files.`
      : lim.checkedAt
        ? `${gt`As of the limit check at ${{ when: clock(lim.checkedAt) }}.`}${stale ? ` ${gt`A fresh reading is on its way.`}` : ""}`
        : undefined;
  return {
    icon: <Ring pct={chip.pct} tone={chip.tone} size={size} />,
    value: chip.pct === null ? "--" : pct(chip.pct),
    label,
    explain:
      chip.pct === null
        ? [gt`${{ name: windowTitle(gt, w, lim.family) }}: not reported yet.`]
        : [
            gt`${{ name: windowTitle(gt, w, lim.family) }}: ${{ pct: pct(w.pct) }} used.`,
            ...(w.resetsAt ? [gt`Renews ${{ when: clock(w.resetsAt) }}.`] : []),
          ],
    ...(source ? { source } : {}),
  };
}

function wordWarning(gt: GT, warning: Warning, f: Format): { text: string; action: string | null } {
  const { pct, clock } = f;
  const stake = (n: number | null) =>
    n ? gt`${{ tokens: compactTokens(n) }} tokens` : gt`the whole context`;
  switch (warning.kind) {
    case "limit": {
      const name = windowTitle(gt, warning.window, warning.family);
      const head =
        warning.window.pct >= 100
          ? gt`${{ name }} reached.`
          : gt`${{ name }}: ${{ pct: pct(warning.window.pct) }} used.`;
      const renews = warning.window.resetsAt
        ? ` ${gt`Renews ${{ when: clock(warning.window.resetsAt) }}.`}`
        : "";
      return { text: `${head}${renews}`, action: null };
    }
    case "balance":
      return { text: gt`Balance: ${{ money: money(warning.usd) }} left.`, action: null };
    case "quality":
      return {
        text: gt`Quality slipped to ${{ grade: warning.grade }}. Cleaning up (/compact) usually helps.`,
        action: gt`Clean up`,
      };
    case "cold":
      return {
        text: `${gt`Cache is cold. The next message re-reads ${{ what: stake(warning.stake) }} at full price.`}${
          warning.action ? ` ${gt`Cleaning up first makes later messages cheaper.`}` : ""
        }`,
        action: warning.action ? gt`Clean up first` : null,
      };
    case "cacheSoon":
      return {
        text: gt`Cache drops in ${{ when: clockLeft(warning.leftMs) }}. Then the next message re-reads ${{ what: stake(warning.stake) }} at full price.`,
        action: null,
      };
    case "update":
      return { text: warning.note, action: null };
  }
}

const WARN_MARK: Readonly<Record<Warning["tone"], string>> = { bad: "●", caution: "◷", cold: "❄" };

const FIGURE_NAME = { clawd: "Clawd", prompti: "Prompti", funkel: "Funkel" } as const;

function Figure({
  view,
  pose,
  rawPose,
  mood,
  pictures,
}: {
  view: BarView;
  pose: FigurePose;
  rawPose: string;
  mood: Mood;
  pictures: Readonly<Record<string, string>> | null;
}) {
  const gt = useGT();
  const kind = figureFor(view);
  if (kind === "clawd") {
    // Always the light palette, as on the desktop band: it reads on both themes.
    const svg = pictures
      ? (pictures[`light-${rawPose}-${mood}`] ??
        pictures[`light-idle-${mood}`] ??
        pictures["light-idle-calm"])
      : undefined;
    if (!svg) return null;
    // No <title>: it would show as a hover tooltip.
    const src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg.replace(/<title>[\s\S]*?<\/title>/, ""))}`;
    return <img src={src} alt={FIGURE_NAME.clawd} data-void-figure="clawd" draggable={false} />;
  }
  return (
    <VoidFigure
      kind={kind}
      pose={pose}
      mood={mood}
      label={kind === "voidf" ? gt`Void figure` : FIGURE_NAME[kind]}
    />
  );
}

export function VoidTokenBar({
  threadId,
  instanceId,
  model,
}: {
  readonly threadId: string | null;
  readonly instanceId: string | null;
  readonly model: string | null;
}) {
  const gt = useGT();
  const f = useFormat();
  const navigate = useNavigate();
  const { status, pictures, at: now } = useTokenStatus();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [leaving, setLeaving] = useState<string | null>(null);
  const [, setHiddenCount] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const pillRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const enabled = status !== null && status.enabled !== false;
  const view = enabled ? resolveView(status, threadId, { instanceId, model }) : null;
  const warning = warningOf(view, now);

  // The start screen has no picker of its own: it shows the model this composer holds.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands the picker's model to the start screen, which T3 Code renders outside this composer
  useEffect(() => {
    setPickedModel({ instanceId, model });
  }, [instanceId, model]);
  const chips = chipsOf(view, now);
  const pill = pillChips(chips, warning);
  // What the pill says, so it is fitted again whenever a value or a word changes.
  const pillKey = view
    ? pill
        .map((chip) => {
          const w = wordChip(gt, chip, view, f, now);
          return `${chip.prio}:${w.value}:${w.label}`;
        })
        .join("|")
    : "";
  // While the limits stay old, ask again each minute; VoidLimitsRefresh spaces the asks out further.
  const staleAsk = (() => {
    const instance = staleLimitsInstance(view, now);
    return instance === null ? null : `${instance}|${Math.floor(now / 60_000)}`;
  })();

  // Old limits on screen: ask T3 Code for a fresh reading.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells T3 Code's limit refresh, outside React, that the limits shown are old
  useEffect(() => {
    if (staleAsk === null || document.visibilityState !== "visible") return;
    const instance = staleAsk.split("|")[0];
    window.dispatchEvent(new CustomEvent(VOID_REFRESH_LIMITS_EVENT, { detail: { instance } }));
  }, [staleAsk]);

  // Values fit whole or not at all: past the width steps, the least important goes first.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the pill in the DOM after the width steps
  useLayoutEffect(() => {
    const el = pillRef.current;
    if (!el || pillKey === "") return;
    const fit = () => {
      const items = Array.from(el.querySelectorAll<HTMLElement>("[data-prio]"));
      for (const item of items) item.removeAttribute("data-squeezed");
      const byRank = items
        .filter((item) => getComputedStyle(item).display !== "none")
        .sort((a, b) => Number(b.dataset.prio) - Number(a.dataset.prio));
      for (const item of byRank) {
        if (el.scrollWidth <= el.clientWidth + 0.5) break;
        item.setAttribute("data-squeezed", "");
      }
    };
    fit();
    return el.parentElement ? observeResize(el.parentElement, fit) : undefined;
  }, [pillKey]);

  // Escape or a click elsewhere closes the details.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens on the document while the details are open
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      triggerRef.current?.focus();
    };
    const onDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onDown);
    };
  }, [open]);

  if (!view) return null;

  const flash = (text: string) => {
    setNote(text);
    window.setTimeout(() => setNote((current) => (current === text ? null : current)), 4000);
  };

  /** Clean up = /compact in this thread: typed into the empty prompt box and sent, as if by hand. */
  const cleanUp = async () => {
    if (busy) return;
    const editor = rootRef.current?.closest("form")?.querySelector<HTMLElement>(EDITOR) ?? null;
    if (!editor) return flash(gt`No prompt box found.`);
    if ((editor.textContent ?? "").trim() !== "")
      return flash(gt`Empty the prompt box first, then press Clean up.`);
    setBusy(true);
    setOpen(false);
    editor.focus();
    document.execCommand("insertText", false, "/compact");
    const wait = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));
    // The first Enter may only pick /compact from the command list; a second one sends it.
    for (let i = 0; i < 2; i++) {
      await wait(250);
      if ((editor.textContent ?? "").trim() === "") break;
      editor.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          code: "Enter",
          keyCode: 13,
          bubbles: true,
          cancelable: true,
        }),
      );
    }
    await wait(400);
    if ((editor.textContent ?? "").trim() !== "")
      flash(gt`/compact is in the prompt box: press Enter to send it.`);
    window.setTimeout(() => setBusy(false), 3000);
  };

  const rawPose = busy ? "compact" : (view.pose ?? "idle");
  const pose = figurePose(rawPose);
  const mood = moodOf(view.mood);
  const worded = warning ? wordWarning(gt, warning, f) : null;
  const warnKey = warning ? warningKey(threadId, warning) : null;
  const bubble = worded !== null && !open && !(warnKey !== null && hiddenWarnings.has(warnKey));
  const hideBubble = (target: EventTarget) => {
    if (warnKey === null || leaving === warnKey) return;
    if (target instanceof Element && target.closest('[data-vtb="action"]')) return;
    setLeaving(warnKey);
    window.setTimeout(() => {
      hiddenWarnings.add(warnKey);
      setLeaving(null);
      setHiddenCount((count) => count + 1);
    }, BUBBLE_OUT_MS);
  };
  const action = worded?.action ?? null;
  const toggle = () => setOpen((value) => !value);

  const say = busy
    ? gt`Cleaning up.`
    : (note ??
      worded?.text ??
      (view.isNew
        ? view.scored
          ? gt`New thread · ${{ model: view.modelName ?? view.provider ?? "" }}.`
          : `${gt`New thread · ${{ model: view.modelName ?? view.provider ?? "" }}.`} ${gt`Quality is scored for Claude only.`}`
        : !view.scored
          ? `${gt`${{ model: view.modelName ?? "" }} via ${{ provider: view.provider ?? "" }}.`} ${gt`Quality is scored for Claude only.`}`
          : (view.details?.compactions ?? 0) > 0
            ? `${gt`All clear.`} ${gt`Compacted ${{ count: view.details?.compactions ?? 0 }}× so far.`}`
            : gt`All clear.`));

  const actionButton = action ? (
    <button
      type="button"
      data-vtb="action"
      data-void-token-action="clean"
      aria-disabled={busy}
      onClick={() => void cleanUp()}
    >
      {action}
    </button>
  ) : null;

  const facts = (() => {
    const d = view.details;
    const parts: string[] = [];
    if (d?.startedAt) parts.push(gt`Session for ${{ span: span(gt, now - d.startedAt) }}`);
    if (d?.toolCalls != null) parts.push(gt`${{ count: d.toolCalls }} tool calls`);
    if (d?.compactions) parts.push(gt`Compacted ${{ count: d.compactions }}×`);
    if (d?.checkpointAt) parts.push(gt`Checkpoint ${{ span: span(gt, now - d.checkpointAt) }} ago`);
    const tk = view.tokens;
    if (tk) {
      parts.push(
        gt`Last reply: ${{ input: compactTokens(tk.input) }} in, ${{ output: compactTokens(tk.output ?? 0) }} out`,
      );
    }
    return parts.length ? parts.join(" · ") : gt`No session yet.`;
  })();

  const limitsNote =
    view.limits.kind === "none"
      ? (view.limits.note ?? gt`This provider reports no usage limits.`)
      : view.limits.kind === "limits" && !view.limits.windows?.length && view.limits.note
        ? view.limits.note
        : null;

  return (
    <div
      ref={rootRef}
      data-void-token-bar="true"
      data-bubble={bubble ? "true" : undefined}
      data-void-token-figure-kind={figureFor(view)}
      role="region"
      aria-label={gt`Token usage`}
      // Keep the composer's own pointer handling from reacting to the bar.
      onMouseDown={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
    >
      {open ? (
        <div
          data-vtb="details"
          data-void-token-details="true"
          role="dialog"
          aria-label={gt`Token details`}
        >
          <div data-vtb="in">
            <div data-vtb="head">
              <div data-vtb="big">
                <Figure view={view} pose={pose} rawPose={rawPose} mood={mood} pictures={pictures} />
              </div>
              <div className="min-w-0">
                <div data-vtb="who">
                  {view.modelName ?? view.provider ?? ""}
                  {view.provider && view.modelName ? <span> · {view.provider}</span> : null}
                </div>
                <div data-vtb="say">{say}</div>
              </div>
              {actionButton}
            </div>
            <div data-vtb="grid">
              {chips.map((chip) => {
                const w = wordChip(gt, chip, view, f, now, true);
                return (
                  <div key={chip.id} data-vtb="tile" data-void-token-tile={chip.id}>
                    <div className="shrink-0 pt-0.5">{w.icon}</div>
                    <div className="min-w-0">
                      <b>{w.value}</b>
                      <span data-vtb="label">{w.label}</span>
                      {w.explain.filter(Boolean).map((text) => (
                        <p key={text}>{text}</p>
                      ))}
                      {w.source ? <p data-vtb="src">{w.source}</p> : null}
                    </div>
                  </div>
                );
              })}
            </div>
            {limitsNote ? <p data-vtb="facts">{limitsNote}</p> : null}
            <div data-vtb="facts">{facts}</div>
            <div data-vtb="foot">
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  triggerRef.current?.focus();
                }}
              >
                {gt`Close`}
              </button>
              <button
                type="button"
                data-void-token-settings="true"
                onClick={() => {
                  setOpen(false);
                  void navigate({ to: "/settings/token-optimizer" });
                }}
              >
                {gt`Token Optimizer in settings`}
              </button>
            </div>
          </div>
        </div>
      ) : null}
      {bubble && worded && warning ? (
        <div
          key={warnKey}
          data-vtb="bubble"
          data-tone={warning.tone}
          data-void-token-warning={warning.kind}
          data-leaving={leaving === warnKey ? "true" : undefined}
          onClick={(event) => hideBubble(event.target)}
        >
          <div data-vtb="warn">
            <span data-vtb="say" role="status">
              <span data-vtb="mark" aria-hidden>
                {WARN_MARK[warning.tone]}
              </span>
              {note ?? (busy ? gt`Cleaning up.` : worded.text)}
            </span>
            {actionButton}
          </div>
        </div>
      ) : null}
      <button
        ref={triggerRef}
        type="button"
        data-vtb="figure"
        data-void-token-open="figure"
        aria-expanded={open}
        aria-label={open ? gt`Hide token details` : gt`Show token details`}
        onClick={toggle}
      >
        <Figure view={view} pose={pose} rawPose={rawPose} mood={mood} pictures={pictures} />
      </button>
      <div data-vtb="lane">
        <div ref={pillRef} data-vtb="pill" data-void-token-pill="true">
          {pill.map((chip) => {
            const w = wordChip(gt, chip, view, f, now);
            return (
              <button
                key={chip.id}
                type="button"
                data-vtb="chip"
                data-tone={chip.tone}
                data-prio={chip.prio}
                data-void-token-chip={chip.id}
                onClick={toggle}
              >
                {w.icon}
                <b>{w.value}</b>
                <span data-vtb="label">{w.label}</span>
              </button>
            );
          })}
          <button
            type="button"
            data-vtb="more"
            data-void-token-open="arrow"
            aria-expanded={open}
            aria-label={open ? gt`Hide token details` : gt`Show token details`}
            onClick={toggle}
          >
            <ChevronUp />
          </button>
        </div>
      </div>
    </div>
  );
}

/** V11: the figure of the picked model above the start screen's question (DraftHeroHeadline). */
export function VoidStartFigure() {
  const { status, pictures } = useTokenStatus();
  const picked = usePickedModel();
  const view =
    status !== null && status.enabled !== false ? resolveView(status, null, picked) : null;
  // The marker stays while the extension is off; it tells the bar to stay away from the start screen.
  return (
    <div data-void-start="figure">
      {view ? (
        <div data-vtb="start-figure">
          <Figure view={view} pose="idle" rawPose="idle" mood="calm" pictures={pictures} />
        </div>
      ) : null}
    </div>
  );
}

/** V11: one quiet line with the picked model's limits below the start screen's composer. */
export function VoidStartLimits() {
  const gt = useGT();
  const f = useFormat();
  const { status } = useTokenStatus();
  const picked = usePickedModel();
  const view =
    status !== null && status.enabled !== false ? resolveView(status, null, picked) : null;
  if (!view) return null;
  const parts: string[] = view.provider ? [view.provider] : [];
  const lim = view.limits;
  const wins = windowsOf(lim);
  if (lim.kind === "balance") {
    parts.push(`${gt`Balance`} ${money(lim.balance?.usd)}`);
  } else if (wins.length > 0) {
    for (const w of wins.slice(0, 4)) parts.push(`${periodLabel(gt, periodOf(w))} ${f.pct(w.pct)}`);
    // The renewal of the fullest window: the one that would stop the work first.
    const fullest = wins.reduce((a, b) => (b.pct > a.pct ? b : a));
    if (fullest.resetsAt) parts.push(gt`renews ${{ when: f.clock(fullest.resetsAt) }}`);
  } else if (lim.kind === "limits" || lim.pending) {
    parts.push(gt`Limits are being read`);
  } else {
    // The service's own notes (sign-in, updates) are long and English; the details and the notices above say them.
    parts.push(gt`This provider reports no usage limits.`);
  }
  return <p data-void-start="limits">{parts.join(" · ")}</p>;
}
