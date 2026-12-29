// Void Code: what Skills & Plugins shows, from what the extension host reports (GET /v1/skills, see
// void/extensions/skills/index.mjs; examples of every answer: fixtures/skills.json). Pure functions; the page only
// renders their results.

export const SKILL_SOURCES = [
  "library",
  "claude-own",
  "claude-cloud",
  "codex",
  "antigravity",
  "gemini-cli",
  "opencode",
] as const;
export type SkillSource = (typeof SKILL_SOURCES)[number];

export interface Skill {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly source: SkillSource;
  readonly on: boolean;
  /** Claude can load it: always so for Claude's own and claude.ai's, a choice for one of the library. */
  readonly shared: boolean;
  /** A new Claude thread really loads it. What Void Code hides comes on top. */
  readonly loaded: boolean;
  /** Only a link: the skill itself belongs to another program. */
  readonly link: boolean;
  /** null: Claude never could load it, or nothing is counted yet. */
  readonly uses: number | null;
  readonly lastUsedAt: number | null;
  readonly tokens: number;
  readonly sizeBytes: number;
  readonly editable: boolean;
  /** The id of another skill of the same name. */
  readonly duplicateOf: string | null;
  /** Where it came from, for one that was installed from the net. */
  readonly origin: SkillOrigin | null;
}

export interface SkillOrigin {
  readonly source: "list" | "link";
  readonly repo: string;
  readonly path: string;
  /** Of the version that is here. */
  readonly date: number | null;
  readonly license: string | null;
  /** Its maker, where Void Code's list knows one. */
  readonly by: string | null;
  /** The newer version in Void Code's list; `skipped`: the user stays with the one that is here. */
  readonly update: { readonly date: number; readonly skipped: boolean } | null;
}

/** The skills there is news of: a newer version nobody has decided about. */
export const withNewVersion = (skills: readonly Skill[]) =>
  skills.filter(({ origin }) => origin !== null && origin.update?.skipped === false);

/** Who a skill from the net is by: its maker, or whose repository it is. */
export const makerOf = ({ by, repo }: Pick<SkillOrigin, "by" | "repo">) =>
  by ?? repo.split("/")[0]!;

export interface SkillPlugin {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly on: boolean;
  /** Void Code's own, switched on its own page. */
  readonly managed: boolean;
  readonly skills: readonly string[];
  readonly mcpServers: readonly string[];
  readonly hooks: readonly string[];
  readonly uses: number | null;
  readonly tokens: number;
}

export interface SkillProblem {
  readonly source: string;
  readonly name: string;
  readonly code: string;
}

export interface SkillResult {
  readonly id: string;
  readonly ok: boolean;
  readonly error: string | null;
}

/** A skill that was put away and can be brought back. */
export interface ArchivedSkill {
  readonly name: string;
  readonly source: SkillSource;
  /** When it was put away. */
  readonly at: number;
  /** Names it for bringing it back and for its folder. */
  readonly changeId: string;
}

/** Taking skills over, or undoing it: one at a time, followed through every answer. */
export interface SkillsOperation {
  readonly kind: "setup" | "undo";
  readonly phase: "running" | "done" | "failed";
  readonly done: number;
  readonly total: number;
  readonly current: string | null;
  readonly results: readonly SkillResult[];
  readonly startedAt: number;
  readonly finishedAt: number | null;
}

export type SkillsSetupState = "open" | "later" | "running" | "done" | "declined";

export interface SkillsView {
  readonly setup: { readonly state: SkillsSetupState; readonly backupAt: number | null };
  readonly skills: readonly Skill[];
  readonly plugins: readonly SkillPlugin[];
  /** Newest first. */
  readonly archived: readonly ArchivedSkill[];
  readonly scannedAt: number;
  /** null until the uses are counted. */
  readonly usageAt: number | null;
  readonly operation: SkillsOperation | null;
  readonly problems: readonly SkillProblem[];
}

/** The uses are still being counted. They come by themselves, unless the counting failed. */
export function isCounting(view: Pick<SkillsView, "usageAt" | "problems">): boolean {
  return view.usageAt === null && !view.problems.some(({ code }) => code === "usage-failed");
}

export const isTakingOver = (view: SkillsView | null) => view?.operation?.phase === "running";

/** The page looks again soon while something is going on, otherwise now and then. */
export function pollDelay(view: SkillsView | null): number {
  if (isTakingOver(view)) return 700;
  if (view !== null && isCounting(view)) return 3_000;
  return 15_000;
}

export type SkillSort = "used" | "recent" | "name" | "tokens";
export const SKILL_SORTS: readonly SkillSort[] = ["used", "recent", "name", "tokens"];

export interface SkillFilter {
  readonly query: string;
  readonly source: SkillSource | "all";
  readonly sort: SkillSort;
}

const words = (text: string) => text.normalize("NFC").toLowerCase().split(/\s+/).filter(Boolean);

/** Every word has to be in one of the texts. */
export function matchesQuery(query: string, ...texts: readonly string[]): boolean {
  const all = texts.join("\n").normalize("NFC").toLowerCase();
  return words(query).every((word) => all.includes(word));
}

export function visibleSkills(
  skills: readonly Skill[],
  { query, source, sort }: SkillFilter,
  locale?: string,
): readonly Skill[] {
  const collator = new Intl.Collator(locale, { numeric: true, sensitivity: "base" });
  const byName = (a: Skill, b: Skill) =>
    collator.compare(a.name, b.name) ||
    SKILL_SOURCES.indexOf(a.source) - SKILL_SOURCES.indexOf(b.source);
  // Unknown uses come last: nobody can say that such a skill was never used.
  const uses = (skill: Skill) => skill.uses ?? -1;
  const recent = (skill: Skill) => skill.lastUsedAt ?? 0;
  const order: Record<SkillSort, (a: Skill, b: Skill) => number> = {
    used: (a, b) => uses(b) - uses(a) || recent(b) - recent(a) || byName(a, b),
    recent: (a, b) => recent(b) - recent(a) || uses(b) - uses(a) || byName(a, b),
    name: byName,
    tokens: (a, b) => b.tokens - a.tokens || byName(a, b),
  };
  return skills
    .filter(
      (skill) =>
        (source === "all" || skill.source === source) &&
        matchesQuery(query, skill.name, skill.description),
    )
    .toSorted(order[sort]);
}

/** Where the skills come from, for the filter: only sources that have one, in the fixed order. */
export function sourcesOf(
  skills: readonly Skill[],
): readonly { readonly source: SkillSource; readonly count: number }[] {
  return SKILL_SOURCES.map((source) => ({
    source,
    count: skills.filter((skill) => skill.source === source).length,
  })).filter(({ count }) => count > 0);
}

const NONE: ReadonlySet<string> = new Set();

/** The line above the list. The tokens are only those a new Claude thread in Void Code really gets. */
export function skillsSummary(skills: readonly Skill[], hidden: ReadonlySet<string> = NONE) {
  return {
    total: skills.length,
    on: skills.filter((skill) => skill.on).length,
    tokens: skills
      .filter((skill) => skill.loaded && !hidden.has(skill.id))
      .reduce((sum, skill) => sum + skill.tokens, 0),
  };
}

/** Plugins, the most used one first. */
export function sortPlugins(plugins: readonly SkillPlugin[], locale?: string) {
  const collator = new Intl.Collator(locale, { numeric: true, sensitivity: "base" });
  return plugins.toSorted(
    (a, b) => (b.uses ?? -1) - (a.uses ?? -1) || collator.compare(a.name, b.name),
  );
}

/**
 * What "Turn off unused" offers: on, known to have never been used, and taking up space in a Claude thread here. A
 * plugin with hooks works without ever being called, and Void Code's own ones have their own pages.
 */
export function unusedOf(
  view: Pick<SkillsView, "skills" | "plugins" | "usageAt">,
  hidden: ReadonlySet<string> = NONE,
): { readonly skills: readonly Skill[]; readonly plugins: readonly SkillPlugin[] } {
  if (view.usageAt === null) return { skills: [], plugins: [] };
  return {
    skills: view.skills
      .filter((skill) => skill.loaded && skill.uses === 0 && !hidden.has(skill.id))
      .toSorted((a, b) => b.tokens - a.tokens),
    plugins: view.plugins
      .filter(
        (plugin) => plugin.on && !plugin.managed && plugin.uses === 0 && plugin.hooks.length === 0,
      )
      .toSorted((a, b) => b.tokens - a.tokens),
  };
}

/** It is on, but Claude's own settings keep it out of Claude. */
export const isKeptOutOfClaude = (skill: Skill) => skill.on && skill.shared && !skill.loaded;

export type Usage =
  | { readonly kind: "counting" }
  | { readonly kind: "unknown" }
  | { readonly kind: "never" }
  | { readonly kind: "used"; readonly uses: number; readonly lastUsedAt: number | null };

export function usageOf(
  entry: {
    readonly uses: number | null;
    readonly lastUsedAt?: number | null;
    readonly shared?: boolean;
  },
  counting: boolean,
): Usage {
  if (entry.uses === null)
    return { kind: counting && entry.shared !== false ? "counting" : "unknown" };
  if (entry.uses === 0) return { kind: "never" };
  return { kind: "used", uses: entry.uses, lastUsedAt: entry.lastUsedAt ?? null };
}

/** Tokens are an estimate (characters divided by four), so nobody gets to see false precision. */
export function roughTokens(tokens: number): number {
  const step = tokens >= 1000 ? 100 : tokens >= 100 ? 10 : 1;
  return Math.round(tokens / step) * step;
}

const DAY = 24 * 60 * 60 * 1000;

export type When =
  | { readonly unit: "day" | "week"; readonly ago: number }
  | { readonly unit: "month"; readonly thisYear: boolean };

/** How to say when something was: days, then weeks, and the month once it is more than eight weeks ago. */
export function whenOf(at: number, now: number): When {
  const midnight = (time: number) => new Date(time).setHours(0, 0, 0, 0);
  // Rounded: with a change to or from summer time in between, a day has 23 or 25 hours.
  const days = Math.max(0, Math.round((midnight(now) - midnight(at)) / DAY));
  if (days < 7) return { unit: "day", ago: days };
  if (days <= 56) return { unit: "week", ago: Math.floor(days / 7) };
  return {
    unit: "month",
    thisYear: new Date(at).getFullYear() === new Date(now).getFullYear(),
  };
}

/** Problems the user has to know at once; the others wait below the list. */
const URGENT: ReadonlySet<string> = new Set([
  "change-unfinished",
  "state-unreadable",
  "overrides-ignored",
]);

export function sortProblems(problems: readonly SkillProblem[]) {
  return {
    urgent: problems.filter(({ code }) => URGENT.has(code)),
    others: problems.filter(({ code }) => !URGENT.has(code)),
  };
}
