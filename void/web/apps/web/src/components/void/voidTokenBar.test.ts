import { describe, expect, it } from "vite-plus/test";

import {
  type BarStatus,
  type BarView,
  chipsOf,
  clockLeft,
  compactTokens,
  figureFor,
  figurePose,
  leadingLimit,
  periodOf,
  pillChips,
  rankChips,
  resolveView,
  staleLimitsInstance,
  warningKey,
  warningOf,
  withLiveContext,
  withStartingQuality,
} from "./voidTokenBar";

const NOW = 1_800_000_000_000;

const claudeLimits = {
  kind: "limits" as const,
  family: "Claude",
  checkedAt: NOW - 60_000,
  windows: [
    { id: "fiveHour", kind: "session", mins: 300, pct: 12, resetsAt: NOW + 3_600_000 },
    { id: "week", kind: "weekly", mins: 10080, pct: 41, resetsAt: NOW + 86_400_000 },
  ],
};

const status: BarStatus = {
  ok: true,
  threads: {
    "thread-claude": {
      instance: "claudeAgent",
      provider: "Claude",
      model: "claude-opus-5-5",
      modelName: "Opus 5.5",
      scored: true,
      pose: "write",
      working: true,
      quality: { score: 86, grade: "A" },
      context: { pct: 26, tokens: 52_000, window: 200_000 },
      cache: { expiresAt: NOW + 52 * 60_000, lifetimeS: 3600 },
      limits: claudeLimits,
    },
  },
  models: {
    "Opus 5.5": {
      instance: "claudeAgent",
      slug: "claude-opus-5-5",
      provider: "Claude",
      limits: "claudeAgent:fiveHour,week",
    },
    "GPT-5.5": { instance: "codex", slug: "gpt-5.5", provider: "Codex", limits: "codex:none" },
    "Gemini 3 Pro": {
      instance: "antigravity",
      slug: "gemini-3-pro",
      provider: "Antigravity",
      limits: "antigravity:g",
    },
    "Claude Sonnet 5.5": {
      instance: "antigravity",
      slug: "claude-sonnet-5-5",
      provider: "Antigravity",
      limits: "antigravity:s",
    },
  },
  limitSets: {
    "claudeAgent:fiveHour,week": claudeLimits,
    "codex:none": { kind: "none" },
    "antigravity:g": {
      kind: "limits",
      family: "Gemini",
      checkedAt: NOW,
      windows: [{ id: "g", kind: "weekly", mins: 10080, pct: 27 }],
    },
    "antigravity:s": { kind: "limits", family: "Claude & GPT", checkedAt: NOW, windows: [] },
  },
  providers: {
    claudeAgent: { label: "Claude", driver: "claudeAgent" },
    codex: { label: "Codex", driver: "codex" },
    antigravity: { label: "Antigravity", driver: "antigravity" },
  },
};

const view = (patch: Partial<BarView> = {}): BarView => ({
  ...(resolveView(status, "thread-claude", null) as BarView),
  ...patch,
});

describe("resolveView", () => {
  it("describes the open thread as the service measured it", () => {
    const v = resolveView(status, "thread-claude", { instanceId: "codex", model: "gpt-5.5" });
    expect(v?.isNew).toBe(false);
    expect(v?.modelName).toBe("Opus 5.5");
    expect(v?.scored).toBe(true);
  });

  it("describes a new thread by the picked model, with that provider's limits", () => {
    const v = resolveView(status, "thread-new", { instanceId: "codex", model: "gpt-5.5" });
    expect(v).toMatchObject({
      isNew: true,
      instance: "codex",
      provider: "Codex",
      modelName: "GPT-5.5",
      scored: false,
    });
    expect(v?.limits.kind).toBe("none");
    const c = resolveView(status, null, { instanceId: "claudeAgent", model: "claude-opus-5-5" });
    expect(c?.scored).toBe(true);
    expect(c?.limits).toBe(claudeLimits);
  });

  it("prefers the model under the picked provider", () => {
    const shared: BarStatus = {
      ...status,
      models: {
        "Opus A": { instance: "antigravity", slug: "claude-opus-5-5", provider: "Antigravity" },
        "Opus 5.5": { instance: "claudeAgent", slug: "claude-opus-5-5", provider: "Claude" },
      },
    };
    expect(
      resolveView(shared, null, { instanceId: "claudeAgent", model: "claude-opus-5-5" })?.modelName,
    ).toBe("Opus 5.5");
    expect(
      resolveView(shared, null, { instanceId: "antigravity", model: "claude-opus-5-5" })?.modelName,
    ).toBe("Opus A");
  });

  it("falls back to the provider's own name and the slug for an unknown model", () => {
    const v = resolveView(status, null, { instanceId: "codex", model: "codex-mini" });
    expect(v).toMatchObject({ provider: "Codex", modelName: "codex-mini", scored: false });
  });

  it("shows nothing before the first figures", () => {
    expect(resolveView(null, "x", null)).toBeNull();
    expect(resolveView({ ok: true, enabled: false }, "x", null)).toBeNull();
  });
});

describe("withStartingQuality", () => {
  const start = { score: 100, grade: "S", start: true };
  const quality = (patch: Partial<BarView>) =>
    withStartingQuality(view({ quality: null, ...patch }))?.quality;

  it("starts a new Claude thread at 100, in green and without a warning", () => {
    const picked = resolveView(status, null, {
      instanceId: "claudeAgent",
      model: "claude-opus-5-5",
    });
    const v = withStartingQuality(picked);
    expect(v?.quality).toEqual(start);
    expect(chipsOf(v, NOW)[0]).toMatchObject({ id: "quality", tone: "good", pct: 100, grade: "S" });
    expect(warningOf(v, NOW)).toBeNull();
    const context = { pct: 5, tokens: 53_000, window: 1_000_000 };
    expect(quality({ context, details: { toolCalls: 1 } })).toEqual(start);
    expect(quality({ context: null, details: null })).toEqual(start);
  });

  it("does not hide that nothing measures", () => {
    const context = { pct: 5, tokens: 53_000, window: 1_000_000 };
    expect(quality({ context, details: { toolCalls: 10 } })).toBeNull();
    expect(quality({ context: { ...context, pct: 20 }, details: { toolCalls: 0 } })).toBeNull();
    // An old thread the service no longer lists.
    expect(quality({ isNew: true, context })).toBeNull();
  });

  it("leaves measured threads and other providers alone", () => {
    expect(withStartingQuality(view())?.quality).toEqual({ score: 86, grade: "A" });
    expect(quality({ scored: false, context: null })).toBeNull();
    expect(withStartingQuality(null)).toBeNull();
  });
});

describe("figures", () => {
  it("picks the figure by model, not by provider", () => {
    expect(figureFor({ modelName: "Claude Sonnet 5.5", model: "claude-sonnet-5-5" })).toBe("clawd");
    expect(figureFor({ modelName: "Fable 5.2", model: null })).toBe("clawd");
    expect(figureFor({ modelName: "GPT-5.5", model: "gpt-5.5" })).toBe("prompti");
    expect(figureFor({ modelName: null, model: "openai/o3" })).toBe("prompti");
    expect(figureFor({ modelName: "Codex Mini", model: null })).toBe("prompti");
    expect(figureFor({ modelName: "Gemini 3 Pro", model: "gemini-3-pro" })).toBe("funkel");
    expect(figureFor({ modelName: "Kimi K3", model: "venice/kimi-k3" })).toBe("voidf");
    expect(figureFor({ modelName: "Prompt Pro4", model: "pro4" })).toBe("voidf");
    expect(figureFor(null)).toBe("voidf");
  });

  it("folds Clawd's extra poses into the eight every figure draws", () => {
    expect(figurePose("write")).toBe("type");
    expect(figurePose("lift")).toBe("type");
    expect(figurePose("read")).toBe("think");
    expect(figurePose("compact")).toBe("think");
    expect(figurePose("wake")).toBe("idle");
    expect(figurePose("cold")).toBe("cold");
    expect(figurePose(undefined)).toBe("idle");
    expect(figurePose("dance")).toBe("idle");
  });
});

describe("values and warnings", () => {
  it("names a window by its length", () => {
    expect(periodOf({ id: "a", kind: "session", mins: 300, pct: 1 })).toEqual({
      kind: "hours",
      hours: 5,
    });
    expect(periodOf({ id: "b", kind: "weekly", pct: 1 })).toEqual({ kind: "week" });
    expect(periodOf({ id: "c", mins: 1440, pct: 1 })).toEqual({ kind: "day" });
    expect(periodOf({ id: "d", kind: "monthly", pct: 1 })).toEqual({ kind: "month" });
    expect(periodOf({ id: "e", label: "Premium", pct: 1 })).toEqual({
      kind: "label",
      label: "Premium",
    });
  });

  it("scores quality in Claude threads only", () => {
    expect(chipsOf(view(), NOW).map((c) => c.id)).toEqual([
      "quality",
      "context",
      "cache",
      "limit:fiveHour",
      "limit:week",
    ]);
    const codex = resolveView(status, null, { instanceId: "codex", model: "gpt-5.5" });
    expect(chipsOf(codex, NOW).map((c) => c.id)).toEqual(["context", "cache"]);
  });

  it("shows two empty windows while limits are coming", () => {
    const v = view({ limits: { kind: "limits", windows: [], pending: true } });
    expect(
      chipsOf(v, NOW)
        .filter((c) => c.id.startsWith("limit:"))
        .map((c) => c.pct),
    ).toEqual([null, null]);
  });

  it("is quiet when all is well", () => {
    expect(warningOf(view(), NOW)).toBeNull();
  });

  it("warns about a full limit first", () => {
    const v = view({
      quality: { score: 50 },
      limits: {
        ...claudeLimits,
        windows: [claudeLimits.windows[0]!, { ...claudeLimits.windows[1]!, pct: 91 }],
      },
    });
    expect(warningOf(v, NOW)).toMatchObject({ kind: "limit", focus: "limit:week" });
  });

  it("warns about slipped quality with a clean-up", () => {
    expect(warningOf(view({ quality: { score: 62, grade: "C" } }), NOW)).toMatchObject({
      kind: "quality",
      grade: "C",
      action: "clean",
    });
  });

  it("offers no clean-up after a rough compaction", () => {
    const quality = { score: 55, grade: "C", reason: { kind: "rough" } } as const;
    expect(warningOf(view({ quality }), NOW)).toMatchObject({ kind: "quality", action: null });
  });

  it("raises no alarm over a score of the older rules", () => {
    const v = view({ quality: { score: 59, grade: "C", old: true } });
    expect(warningOf(v, NOW)).toBeNull();
    expect(chipsOf(v, NOW)[0]).toMatchObject({ id: "quality", tone: "none", pct: 59, grade: "C" });
  });

  it("keeps a hidden bubble hidden for the same warning only", () => {
    const c = warningOf(view({ quality: { score: 62, grade: "C" } }), NOW)!;
    const d = warningOf(view({ quality: { score: 55, grade: "D" } }), NOW)!;
    expect(warningKey("t1", c)).toBe(warningKey("t1", { ...c }));
    expect(warningKey("t1", c)).not.toBe(warningKey("t1", d));
    expect(warningKey("t1", c)).not.toBe(warningKey("t2", c));
    expect(warningKey(null, c)).toBe("new|quality:C");
    const soon = { expiresAt: NOW + 3 * 60_000, lifetimeS: 3600 };
    const early = warningOf(view({ cache: soon, working: false }), NOW)!;
    const later = warningOf(view({ cache: soon, working: false }), NOW + 60_000)!;
    expect(warningKey("t1", early)).toBe(warningKey("t1", later));
    const near = view({
      limits: { ...claudeLimits, windows: [{ ...claudeLimits.windows[0]!, pct: 91 }] },
    });
    const full = view({
      limits: { ...claudeLimits, windows: [{ ...claudeLimits.windows[0]!, pct: 100 }] },
    });
    expect(warningKey("t1", warningOf(near, NOW)!)).not.toBe(
      warningKey("t1", warningOf(full, NOW)!),
    );
  });

  it("warns about the cache only while the agent rests", () => {
    const soon = { expiresAt: NOW + 3 * 60_000, lifetimeS: 3600 };
    expect(warningOf(view({ cache: soon }), NOW)).toBeNull();
    expect(warningOf(view({ cache: soon, working: false }), NOW)).toMatchObject({
      kind: "cacheSoon",
      stake: 52_000,
    });
    expect(
      warningOf(view({ cache: { expiresAt: NOW - 1, lifetimeS: 3600 }, working: false }), NOW),
    ).toMatchObject({
      kind: "cold",
      action: "clean",
    });
    expect(
      warningOf(view({ cache: { expiresAt: NOW - 1 }, working: false, scored: false }), NOW),
    ).toMatchObject({ kind: "cold", action: null });
  });

  it("passes on a provider's update note", () => {
    const v = view({
      limits: {
        kind: "none",
        note: "Update Antigravity to 1.5.22 or newer; it reports limits (since 1.5.22)",
      },
    });
    expect(warningOf(v, NOW)).toEqual({
      kind: "update",
      tone: "caution",
      note: "Update Antigravity to 1.5.22 or newer.",
    });
  });

  it("warns about a low balance", () => {
    const v = view({ scored: false, limits: { kind: "balance", balance: { usd: 0.4 } } });
    expect(warningOf(v, NOW)).toMatchObject({ kind: "balance", tone: "caution", focus: "balance" });
  });
});

describe("the context of the open thread", () => {
  it("is what T3 Code counts, so the bar and the card beside the chat say the same", () => {
    const v = withLiveContext(view(), { usedTokens: 250_000, maxTokens: 1_000_000 });
    expect(v?.context).toEqual({ pct: 25, tokens: 250_000, window: 1_000_000 });
    // The warning about a cold cache counts the same tokens.
    const cold = { ...v!, working: false, cache: { expiresAt: NOW - 1 } };
    expect(warningOf(cold, NOW)).toMatchObject({ kind: "cold", stake: 250_000 });
  });

  it("stays the service's while T3 Code has none", () => {
    const v = view();
    expect(withLiveContext(v, { usedTokens: null, maxTokens: null })).toBe(v);
    expect(withLiveContext(v, { usedTokens: 34_000, maxTokens: null })).toBe(v);
    expect(withLiveContext(null, { usedTokens: 1, maxTokens: 2 })).toBeNull();
  });
});

const withLimits = (five: number | null, week: number) =>
  view({
    limits: {
      ...claudeLimits,
      windows: [
        ...(five === null ? [] : [{ id: "fiveHour", kind: "session", mins: 300, pct: five }]),
        { id: "week", kind: "weekly", mins: 10080, pct: week },
      ],
    },
  });

describe("the limit that always stays", () => {
  it.each([
    [12, 41, "limit:fiveHour"],
    [12, 79, "limit:fiveHour"],
    [12, 80, "limit:week"],
    [85, 82, "limit:fiveHour"],
    [82, 85, "limit:week"],
    [null, 10, "limit:week"],
  ])("5 h at %s, week at %s: %s", (five, week, id) => {
    const v = withLimits(five, week);
    const chips = chipsOf(v, NOW);
    expect(leadingLimit(chips)).toBe(id);
    expect(rankChips(chips, warningOf(v, NOW))[0]?.id).toBe(id);
  });

  it("is the balance where there are no limits, and nothing where nobody reports any", () => {
    const paid = view({ limits: { kind: "balance", balance: { usd: 4 } } });
    expect(leadingLimit(chipsOf(paid, NOW))).toBe("balance");
    expect(leadingLimit(chipsOf(view({ limits: { kind: "none" } }), NOW))).toBeNull();
  });
});

describe("rank and width", () => {
  it("ranks the leading limit, context, cache, week, quality when nothing warns", () => {
    expect(rankChips(chipsOf(view(), NOW), null).map((c) => c.id)).toEqual([
      "limit:fiveHour",
      "context",
      "cache",
      "limit:week",
      "quality",
    ]);
  });

  it("puts what warns right after the leading limit", () => {
    const v = view({ quality: { score: 62 } });
    const ranked = rankChips(chipsOf(v, NOW), warningOf(v, NOW));
    expect(ranked.map((c) => c.id).slice(0, 2)).toEqual(["limit:fiveHour", "quality"]);
    const pill = pillChips(chipsOf(v, NOW), warningOf(v, NOW));
    expect(pill.find((c) => c.id === "quality")?.prio).toBe(2);
  });

  it("shows the pill in the steady order quality, context, cache, 5 h, week", () => {
    expect(pillChips(chipsOf(view(), NOW), null).map((c) => [c.id, c.prio])).toEqual([
      ["quality", 5],
      ["context", 2],
      ["cache", 3],
      ["limit:fiveHour", 1],
      ["limit:week", 4],
    ]);
  });

  it("keeps at most five values in the pill", () => {
    const many = view({
      limits: {
        kind: "limits",
        windows: [1, 2, 3, 4].map((i) => ({
          id: `w${i}`,
          kind: "session",
          mins: 300,
          pct: i * 10,
        })),
      },
    });
    expect(pillChips(chipsOf(many, NOW), null)).toHaveLength(5);
  });
});

describe("helpers", () => {
  it("asks for fresh limits only when they are old", () => {
    expect(staleLimitsInstance(view(), NOW)).toBeNull();
    expect(
      staleLimitsInstance(view({ limits: { ...claudeLimits, checkedAt: NOW - 6 * 60_000 } }), NOW),
    ).toBe("claudeAgent");
    expect(
      staleLimitsInstance(
        view({ limits: { ...claudeLimits, source: "codex-files", checkedAt: 0 } }),
        NOW,
      ),
    ).toBeNull();
    expect(staleLimitsInstance(view({ limits: { kind: "none", pending: true } }), NOW)).toBe(
      "claudeAgent",
    );
  });

  it("writes tokens and the last minutes short", () => {
    expect([900, 52_000, 1_000_000, 1_250_000].map(compactTokens)).toEqual([
      "900",
      "52K",
      "1M",
      "1.3M",
    ]);
    expect(clockLeft(192_000)).toBe("3:12");
  });
});
