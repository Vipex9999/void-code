// Void Code: "Take over your skills", from what the extension host suggests (GET /v1/skills/setup). It says one line
// for every skill and plugin; here they become the few rows somebody can decide on, and the ticks become the choices the
// host carries out. Pure functions.
import type { SkillsOperation, SkillsSetupState, SkillSource, SkillsView } from "./skills.logic";

export interface SetupItem {
  readonly id: string;
  readonly name: string;
  readonly source: SkillSource | "plugin";
  readonly on: boolean;
  readonly uses: number | null;
  readonly suggestion: "adopt" | "keep" | "off" | "hide";
  readonly reason: string;
  /** Whether the same name is somewhere else too, and whether that is the same skill. */
  readonly conflict: "same" | "different" | null;
  /** The id of the newest version. */
  readonly keep: string | null;
}

export interface SetupAnswer {
  readonly state: SkillsSetupState;
  readonly groups: readonly {
    readonly source: string;
    readonly items: readonly SetupItem[];
  }[];
}

export interface SetupChoice {
  readonly id: string;
  readonly action: "adopt" | "off" | "hide";
  readonly keep?: string;
}

/** One tick: a skill or a plugin, however many copies of it there are. */
export interface SetupEntry {
  /** The id of its first copy; no two entries share one. */
  readonly key: string;
  readonly name: string;
  readonly ids: readonly string[];
  readonly sources: readonly SkillSource[];
  /** Ticked to begin with. */
  readonly suggested: boolean;
  readonly tokens: number;
}

export type SetupRow =
  | {
      readonly kind: "own" | "cloud" | "plugins" | "cloud-off" | "hide";
      readonly entries: readonly SetupEntry[];
    }
  | {
      /** The same name with different contents: one of them has to be chosen. */
      readonly kind: "conflict";
      readonly entries: readonly [SetupEntry];
      /** Where the newest one lies, when that is one of `others`' kind. */
      readonly newest: SkillSource | null;
      readonly others: readonly { readonly id: string; readonly source: SkillSource }[];
    };

export interface Proposal {
  readonly adopt: readonly SetupRow[];
  readonly off: readonly SetupRow[];
  /** What stays as it is, by the reason for it. */
  readonly keep: readonly { readonly reason: string; readonly names: readonly string[] }[];
  readonly kept: { readonly skills: readonly string[]; readonly plugins: readonly string[] };
}

type SkillItem = SetupItem & { readonly source: SkillSource };

const nameKey = (name: string) => name.normalize("NFC").toLowerCase();
const isSkill = (item: SetupItem): item is SkillItem => item.source !== "plugin";
// "replaced" is the one the host would take over but advises against.
const canAdopt = (item: SetupItem) => item.suggestion === "adopt" || item.reason === "replaced";

function groupBy<T>(
  list: readonly T[],
  keyOf: (item: T) => string,
): ReadonlyMap<string, readonly T[]> {
  const groups = new Map<string, T[]>();
  for (const item of list) {
    const group = groups.get(keyOf(item));
    if (group) group.push(item);
    else groups.set(keyOf(item), [item]);
  }
  return groups;
}

export function proposalOf(
  { groups }: Pick<SetupAnswer, "groups">,
  view: Pick<SkillsView, "skills" | "plugins">,
  hidden: ReadonlySet<string>,
): Proposal {
  const items = groups.flatMap((group) => group.items);
  const tokens = new Map(
    [...view.skills, ...view.plugins].map((entry) => [entry.id, entry.tokens]),
  );
  const entryOf = (copies: readonly SetupItem[]): SetupEntry => ({
    key: copies[0]!.id,
    name: copies[0]!.name,
    ids: copies.map(({ id }) => id),
    sources: [...new Set(copies.filter(isSkill).map(({ source }) => source))],
    suggested: copies.some(({ suggestion }) => suggestion !== "keep"),
    tokens: copies.reduce((sum, { id }) => sum + (tokens.get(id) ?? 0), 0),
  });
  const used = new Set<SetupItem>();
  const take = (copies: readonly SetupItem[]) => {
    for (const copy of copies) used.add(copy);
    return entryOf(copies);
  };

  const own: SetupEntry[] = [];
  const cloud: SetupEntry[] = [];
  const conflicts: SetupRow[] = [];
  const byName = groupBy(items.filter(isSkill).filter(canAdopt), ({ name }) => nameKey(name));
  for (const [name, copies] of byName) {
    const inLibrary = items
      .filter(isSkill)
      .filter((item) => item.source === "library" && nameKey(item.name) === name);
    const versions = [...copies, ...inLibrary];
    const newest = versions.find(({ id }) => id === copies[0]!.keep);
    if (versions.length > 1 && copies.some(({ conflict }) => conflict === "different"))
      conflicts.push({
        kind: "conflict",
        entries: [{ ...take(copies), sources: entryOf(versions).sources }],
        newest: newest?.source ?? null,
        others: versions.filter((version) => version !== newest),
      });
    else if (copies.every(({ source }) => source === "claude-cloud")) cloud.push(take(copies));
    else own.push(take(copies));
  }

  const single = (kind: SetupItem["suggestion"], skills: boolean) =>
    items
      // Hiding what is hidden or off already would change nothing.
      .filter(
        (item) =>
          item.suggestion === kind &&
          isSkill(item) === skills &&
          (kind !== "hide" || (item.on && !hidden.has(item.id))),
      )
      .map((item) => take([item]))
      .toSorted((a, b) => b.tokens - a.tokens);

  const rows = (list: readonly SetupRow[]) => list.filter(({ entries }) => entries.length > 0);
  const adopt = rows([
    { kind: "own", entries: own },
    ...conflicts,
    { kind: "cloud", entries: cloud },
  ]);
  const off = rows([
    { kind: "plugins", entries: single("off", false) },
    { kind: "cloud-off", entries: single("off", true) },
    { kind: "hide", entries: single("hide", true) },
  ]);

  const stay = items.filter((item) => !used.has(item));
  return {
    adopt,
    off,
    keep: [...groupBy(stay, ({ reason }) => reason)].map(([reason, kept]) => ({
      reason,
      names: kept.map(({ name }) => name),
    })),
    kept: {
      skills: stay.filter(isSkill).map(({ name }) => name),
      plugins: stay.filter((item) => !isSkill(item)).map(({ name }) => name),
    },
  };
}

const entriesOf = ({ adopt, off }: Proposal) =>
  [...adopt, ...off].flatMap(({ entries }) => entries);

export const suggestedKeys = (proposal: Proposal): ReadonlySet<string> =>
  new Set(entriesOf(proposal).flatMap(({ key, suggested }) => (suggested ? [key] : [])));

const ACTIONS: Readonly<Record<SetupRow["kind"], SetupChoice["action"]>> = {
  own: "adopt",
  conflict: "adopt",
  cloud: "adopt",
  plugins: "off",
  "cloud-off": "off",
  hide: "hide",
};

/** `keeps`: the version chosen for a conflict, by its entry's key. Without one the host keeps the newest itself. */
export function choicesOf(
  { adopt, off }: Proposal,
  ticked: ReadonlySet<string>,
  keeps: ReadonlyMap<string, string>,
): readonly SetupChoice[] {
  return [...adopt, ...off].flatMap(({ kind, entries }) =>
    entries
      .filter(({ key }) => ticked.has(key))
      .flatMap(({ key, ids }) => {
        const keep = kind === "conflict" ? keeps.get(key) : undefined;
        return ids.map((id) => ({ id, action: ACTIONS[kind], ...(keep ? { keep } : {}) }));
      }),
  );
}

/** The tick in front of a row that stands for several. */
export function rowTick(entries: readonly SetupEntry[], ticked: ReadonlySet<string>) {
  const count = entries.filter(({ key }) => ticked.has(key)).length;
  return { count, all: count === entries.length, some: count > 0 && count < entries.length };
}

export type SetupStep =
  | { readonly step: "choose" }
  | { readonly step: "running" | "finished"; readonly operation: SkillsOperation }
  /** It was running and is gone without a result: the service was restarted in between. */
  | { readonly step: "interrupted" };

/**
 * What the dialog shows. `watched` is the start of the operation this page saw running, `seen` the one whose result was
 * already read.
 */
export function setupStep(
  operation: SkillsOperation | null,
  watched: number | null,
  seen: number | null,
): SetupStep {
  if (operation?.phase === "running") return { step: "running", operation };
  if (watched !== null && operation?.startedAt !== watched) return { step: "interrupted" };
  if (operation && operation.startedAt !== seen) return { step: "finished", operation };
  return { step: "choose" };
}

/**
 * Whether the page asks by itself: until it was answered once, and only when there is something to ask about. A skill
 * of the library is where it belongs, so installing the first one from "Discover" brings up no question.
 */
export function asksByItself(view: Pick<SkillsView, "setup" | "skills" | "plugins">): boolean {
  return (
    (view.setup.state === "open" || view.setup.state === "later") &&
    (view.skills.some(({ source }) => source !== "library") ||
      view.plugins.some((plugin) => !plugin.managed))
  );
}
