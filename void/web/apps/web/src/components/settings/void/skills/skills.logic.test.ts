import { describe, expect, it } from "vite-plus/test";

import fixtures from "./fixtures/skills.json";
import {
  isCounting,
  isKeptOutOfClaude,
  pollDelay,
  roughTokens,
  SKILL_SOURCES,
  skillsSummary,
  sortPlugins,
  sortProblems,
  sourcesOf,
  unusedOf,
  usageOf,
  visibleSkills,
  withNewVersion,
  whenOf,
  type Skill,
  type SkillsView,
} from "./skills.logic";
import { skillErrorText, skillProblemText, splitSkillId, usageLines } from "./skillTexts";

const view = fixtures["GET /v1/skills"] as unknown as SkillsView;
const running = fixtures[
  "GET /v1/skills (counting, while skills are being taken over)"
] as unknown as SkillsView;
const uncounted = fixtures[
  "GET /v1/skills (the uses could not be counted, after a take-over of which one failed)"
] as unknown as SkillsView;
const skill = (id: string): Skill => view.skills.find((entry) => entry.id === id)!;
const names = (skills: readonly Skill[]) => skills.map((entry) => entry.name);
const all = { query: "", source: "all", sort: "used" } as const;

describe("the skill list", () => {
  it("puts the most used first, unknown uses last and equal ones by name", () => {
    const shown = visibleSkills(view.skills, all, "en");
    expect(shown).toHaveLength(view.skills.length);
    expect(names(shown).slice(0, 4)).toEqual([
      "bread-baking",
      "docx",
      "club-newsletter",
      "robot-arm",
    ]);
    const uses = shown.map((entry) => entry.uses ?? -1);
    expect(uses).toEqual(uses.toSorted((a, b) => b - a));
    expect(names(shown.filter((entry) => entry.uses === 0)).slice(0, 2)).toEqual([
      "find-skills",
      "garden-planner",
    ]);
  });

  it("sorts by last use, name and tokens", () => {
    const first = (sort: "recent" | "name" | "tokens") =>
      visibleSkills(view.skills, { ...all, sort }, "en")[0]?.name;
    expect(first("recent")).toBe("bread-baking");
    expect(first("name")).toBe("bird-calls");
    expect(first("tokens")).toBe("garden-planner");
  });

  it("finds words in the name and the description, in any order", () => {
    const find = (query: string) => names(visibleSkills(view.skills, { ...all, query }, "en"));
    expect(find("  Sourdough BREAD ")).toEqual(["bread-baking"]);
    expect(find("widget phones")).toEqual(["phone-widget-builder"]);
    expect(find("no such thing")).toEqual([]);
  });

  it("offers every source that has skills, and shows only its own", () => {
    const sources = sourcesOf(view.skills);
    expect(sources.map(({ source }) => source)).toEqual([...SKILL_SOURCES]);
    expect(sources.reduce((sum, { count }) => sum + count, 0)).toBe(view.skills.length);
    for (const { source, count } of sources) {
      const shown = visibleSkills(view.skills, { ...all, source }, "en");
      expect(shown).toHaveLength(count);
      expect(shown.every((entry) => entry.source === source)).toBe(true);
    }
    expect(sourcesOf(running.skills)).toEqual([{ source: "library", count: 3 }]);
  });

  it("counts only the tokens a new Claude thread in Void Code gets", () => {
    const totals = fixtures["GET /v1/skills"].totals;
    expect(skillsSummary(view.skills)).toEqual({
      total: totals.skills,
      on: totals.on,
      tokens: totals.tokens,
    });
    // What Void Code hides comes off, what Claude never loads changes nothing.
    const hidden = new Set(["claude-cloud:docx", "codex:changelog-writer"]);
    expect(skillsSummary(view.skills, hidden).tokens).toBe(
      totals.tokens - skill("claude-cloud:docx").tokens,
    );
  });

  it("knows a skill that only Claude's own settings keep out", () => {
    expect(names(view.skills.filter(isKeptOutOfClaude))).toEqual(["tide-table"]);
  });

  it("has news of a newer version until the user has decided to stay with theirs", () => {
    expect(names(withNewVersion(view.skills))).toEqual(["garden-planner"]);
    const kept = view.skills.map((entry) =>
      entry.origin?.update
        ? {
            ...entry,
            origin: { ...entry.origin, update: { ...entry.origin.update, skipped: true } },
          }
        : entry,
    );
    expect(withNewVersion(kept)).toEqual([]);
  });
});

describe("uses", () => {
  it("says never used only of what could have been used", () => {
    expect(usageOf(skill("claude-own:bird-calls"), false)).toEqual({
      kind: "used",
      uses: 1,
      lastUsedAt: 1792929600000,
    });
    expect(usageOf(skill("library:garden-planner"), false)).toEqual({ kind: "never" });
    expect(usageOf(skill("codex:changelog-writer"), false)).toEqual({ kind: "unknown" });
  });

  it("waits for the count, but not for a skill Claude cannot load, and not after a failure", () => {
    expect(isCounting(view)).toBe(false);
    expect(isCounting(running)).toBe(true);
    expect(isCounting(uncounted)).toBe(false);
    expect(usageOf({ uses: null, shared: true }, true)).toEqual({ kind: "counting" });
    expect(usageOf({ uses: null, shared: false }, true)).toEqual({ kind: "unknown" });
  });

  it("asks again sooner while something is going on", () => {
    expect(pollDelay(running)).toBeLessThan(1_000);
    expect(pollDelay({ ...running, operation: null })).toBe(3_000);
    expect(pollDelay(view)).toBe(15_000);
    expect(pollDelay(null)).toBe(15_000);
  });

  it("says days, weeks and then the month", () => {
    const now = new Date(2026, 11, 27, 9).getTime();
    const at = (year: number, month: number, day: number) =>
      whenOf(new Date(year, month - 1, day, 23).getTime(), now);
    expect(at(2026, 12, 27)).toEqual({ unit: "day", ago: 0 });
    expect(at(2026, 12, 26)).toEqual({ unit: "day", ago: 1 });
    expect(at(2026, 12, 20)).toEqual({ unit: "week", ago: 1 });
    expect(at(2026, 11, 22)).toEqual({ unit: "week", ago: 5 });
    // Over the end of summer time.
    expect(at(2026, 9, 14)).toEqual({ unit: "month", thisYear: true });
    expect(at(2025, 12, 1)).toEqual({ unit: "month", thisYear: false });
    // A clock that is behind.
    expect(at(2026, 12, 28)).toEqual({ unit: "day", ago: 0 });
  });

  it("puts uses and time, or the costs, into two short lines", () => {
    const now = new Date(2026, 11, 27, 9).getTime();
    const used = (uses: number, day: number) =>
      usageLines(
        { kind: "used", uses, lastUsedAt: new Date(2026, 11, day).getTime() },
        25,
        now,
        "en",
      );
    expect(used(1, 27)).toEqual(["Once", "today"]);
    expect(used(1400, 13)).toEqual(["1,400 times", "2 weeks ago"]);
    expect(usageLines({ kind: "never" }, 1234, now, "en")).toEqual([
      "Never used",
      "about 1,200 tokens",
    ]);
  });

  it("rounds an estimate", () => {
    expect([4, 14, 214, 2949].map(roughTokens)).toEqual([4, 14, 210, 2900]);
  });
});

describe("words for codes", () => {
  it("has a text for known codes and a plain one for any other", () => {
    expect(skillErrorText("in-use")).toContain("Another program");
    expect(skillErrorText("constructor")).toBe(skillErrorText("failed"));
    expect(skillErrorText(null)).toBe(skillErrorText("failed"));
    expect(skillProblemText({ source: "claude-own", name: "old-link", code: "broken-link" })).toBe(
      "old-link (Claude): the link leads to a folder that is gone.",
    );
    expect(skillProblemText({ source: "x", name: "y", code: "new-code" })).toBe("y: new-code");
  });

  it("keeps what blocks a change apart from what can wait", () => {
    const problems = [
      { source: "library", name: "state.json", code: "change-unfinished" },
      ...uncounted.problems,
    ];
    expect(sortProblems(problems).urgent.map(({ code }) => code)).toEqual(["change-unfinished"]);
    expect(sortProblems(problems).others.map(({ code }) => code)).toEqual([
      "usage-failed",
      "not-connected",
    ]);
  });

  it("takes an id apart at its first colon", () => {
    expect(splitSkillId("claude-own:choir: spring")).toEqual({
      source: "claude-own",
      name: "choir: spring",
    });
  });
});

describe("the plugins", () => {
  it("come with the most used one first, then by name", () => {
    expect(sortPlugins(view.plugins, "en").map(({ name }) => name)).toEqual([
      "Token Optimizer",
      "bookshop",
      "Door Guard",
      "Paint Box",
    ]);
  });
});

describe("what was never used", () => {
  it("offers what is on and known to be unused, the most expensive first", () => {
    const unused = unusedOf(view);
    expect(unused.skills.length).toBeGreaterThan(0);
    expect(unused.skills.every((entry) => entry.on && entry.loaded && entry.uses === 0)).toBe(true);
    const tokens = unused.skills.map((entry) => entry.tokens);
    expect(tokens).toEqual(tokens.toSorted((a, b) => b - a));
    expect(unused.plugins.map(({ id }) => id)).toEqual(["bookshop@synced"]);
  });

  it("leaves out unknown uses, hooks, Void Code's own plugins and what is hidden here", () => {
    const [plugin] = view.plugins;
    const changed = {
      ...view,
      skills: view.skills.map((entry) => ({ ...entry, on: true, loaded: true, uses: null })),
      plugins: [
        { ...plugin!, managed: true, hooks: [], uses: 0 },
        { ...plugin!, managed: false, hooks: ["Stop"], uses: 0 },
        { ...plugin!, managed: false, hooks: [], uses: null },
      ],
    };
    expect(unusedOf(changed)).toEqual({ skills: [], plugins: [] });
    const all = new Set(view.skills.map(({ id }) => id));
    expect(unusedOf(view, all).skills).toEqual([]);
  });

  it("offers nothing before the uses are counted", () => {
    expect(unusedOf(running)).toEqual({ skills: [], plugins: [] });
    expect(unusedOf({ ...view, usageAt: null })).toEqual({ skills: [], plugins: [] });
  });
});
