// Void Code: what the tab "Discover" shows, from what the extension host reports (/v1/skills/discover…, see
// void/extensions/skills/index.mjs; examples of every answer: fixtures/skills.json). Pure functions.
import type { Skill } from "./skills.logic";

export const DISCOVER_CATEGORIES = [
  "documents",
  "design",
  "notes",
  "media",
  "code",
  "cloud",
] as const;
export type DiscoverCategory = (typeof DISCOVER_CATEGORIES)[number];

/** A skill of the list, not installed yet or not. */
export interface DiscoverSkill {
  readonly id: string;
  readonly name: string;
  readonly title: string;
  readonly text: string;
  /** Who made it. */
  readonly by: string;
  readonly repo: string;
  readonly path: string;
  readonly category: DiscoverCategory;
  /** Codes of what is worth a word before anybody looks closer. */
  readonly notes: readonly string[];
  readonly date: number;
  /** There is no text for it in the language of the window. */
  readonly english: boolean;
}

export interface DiscoverAnswer {
  /** When the list was made. */
  readonly at: number;
  readonly count: number;
  readonly makers: number;
  /** All that fit; `skills` holds the first of them. */
  readonly found: number;
  readonly skills: readonly DiscoverSkill[];
}

/** Something the check found, and where: the first few places. */
export interface Finding {
  readonly code: string;
  readonly count: number;
  readonly places: readonly { readonly file: string; readonly line: number | null }[];
}

/** A skill that was loaded and looked through. */
export interface Report {
  /** Names it for installing; null when it can't be installed. */
  readonly token: string | null;
  readonly name: string;
  readonly description: string;
  readonly from: {
    readonly source: "list" | "link";
    readonly repo: string;
    readonly path: string;
    readonly commit: string;
    readonly date: number | null;
  };
  readonly license: string | null;
  readonly files: readonly { readonly path: string; readonly size: number }[];
  readonly tokens: number;
  readonly tools: readonly string[];
  readonly scripts: readonly { readonly path: string; readonly language: string }[];
  readonly stops: readonly Finding[];
  readonly notes: readonly Finding[];
  /** The agents on this computer that will have it. */
  readonly agents: readonly string[];
  /** Skills of the same name it would take the place of. */
  readonly inTheWay: readonly {
    readonly id: string;
    readonly link: boolean;
    readonly same: boolean;
  }[];
  /** Whether claude.ai's copy of the same name is on; null: there is none. */
  readonly cloud: boolean | null;
  /** Skills of the same name in other programs. */
  readonly others: readonly string[];
  /** What is different, for a newer version of one that is here. */
  readonly update: SkillUpdate | null;
}

export interface FileChange {
  readonly path: string;
  /** What it is called here now; null: it is new. */
  readonly was: string | null;
  readonly kind: "changed" | "added" | "renamed" | "removed";
}

export interface SkillUpdate {
  readonly id: string;
  /** Of the version that is here. */
  readonly date: number | null;
  /** The user changed it themselves. */
  readonly yours: boolean;
  readonly files: readonly FileChange[];
  /** What is new and has to be seen first: scripts, tools without asking, codes of the check. */
  readonly scripts: readonly string[];
  /** Scripts that were here before and say something else now. */
  readonly changedScripts: readonly string[];
  readonly tools: readonly string[];
  readonly notes: readonly string[];
}

/** The text of a file of a skill from the net; null: it is a picture or something like it. */
export interface FileAnswer {
  readonly text: string | null;
  readonly cut: boolean;
}

const key = (name: string) => name.normalize("NFC").toLowerCase();

export type Here =
  | { readonly kind: "installed"; readonly id: string }
  | { readonly kind: "same-name"; readonly id: string }
  | { readonly kind: "cloud"; readonly id: string };

/** Whether a skill of the list is on this computer already: this very one, one of its name, or claude.ai's copy. */
export function hereAs(
  entry: Pick<DiscoverSkill, "repo" | "path" | "name">,
  skills: readonly Skill[],
): Here | null {
  const own = skills.find(
    // Only what came from the list is the one of the list: a link says of itself where it leads.
    ({ origin }) =>
      origin?.source === "list" && origin.repo === entry.repo && origin.path === entry.path,
  );
  if (own) return { kind: "installed", id: own.id };
  const named = skills.filter(({ name }) => key(name) === key(entry.name));
  const mine = named.find(({ source }) => source === "library" || source === "claude-own");
  if (mine) return { kind: "same-name", id: mine.id };
  const cloud = named.find(({ source }) => source === "claude-cloud");
  return cloud ? { kind: "cloud", id: cloud.id } : null;
}

/** How many of what was found can still be installed. */
export function missingCount(
  answer: Pick<DiscoverAnswer, "found" | "skills">,
  skills: readonly Skill[],
): number {
  return answer.found - answer.skills.filter((entry) => hereAs(entry, skills) !== null).length;
}

/** What stands in the way of installing it, and what the button does then. */
export type Way = "free" | "same" | "replace" | "foreign";
export function wayOf({ inTheWay }: Pick<Report, "inTheWay">): Way {
  if (inTheWay.length === 0) return "free";
  if (inTheWay.some(({ link }) => link)) return "foreign";
  return inTheWay.every(({ same }) => same) ? "same" : "replace";
}

/** "Python" when all scripts are in one language, null for a mixture. */
export function scriptLanguage(scripts: Report["scripts"]): string | null {
  const languages = new Set(scripts.map(({ language }) => language));
  return languages.size === 1 ? scripts[0]!.language : null;
}

/** Whether a skill with these tools may start commands, and so its scripts, without anybody being asked. */
export const runsUnasked = (tools: readonly string[]) =>
  tools.some((tool) => /^(?:Bash|PowerShell|Shell|\*)/i.test(tool));

/** Scripts have a line of their own; the rest is what somebody should know. */
export const worthKnowing = (notes: readonly Finding[]) =>
  notes.filter(({ code }) => code !== "scripts");

const SMALL_WORDS: ReadonlySet<string> = new Set(
  "der die das den dem ein eine einen einem und oder mit für von aus auf ich will möchte wie the and for with from how into".split(
    " ",
  ),
);
const WORD = /[\p{L}\p{N}]+/gu;

/** The two words are the same one, give or take an ending. */
function alike(asked: string, word: string): boolean {
  let same = 0;
  while (same < asked.length && same < word.length && asked[same] === word[same]) same++;
  const shorter = Math.min(asked.length, word.length);
  return same >= 3 && (same === shorter || (same >= 4 && same >= shorter - 2));
}

/** A text in pieces, with those marked that fit what was typed. */
export function markWords(
  text: string,
  query: string,
): readonly { readonly text: string; readonly hit: boolean }[] {
  const asked = [...query.normalize("NFC").toLowerCase().matchAll(WORD)]
    .map(([word]) => word)
    .filter((word) => word.length >= 3 && !SMALL_WORDS.has(word));
  if (asked.length === 0) return [{ text, hit: false }];
  const pieces: { text: string; hit: boolean }[] = [];
  let end = 0;
  for (const match of text.matchAll(WORD)) {
    const word = match[0].normalize("NFC").toLowerCase();
    if (SMALL_WORDS.has(word) || !asked.some((entry) => alike(entry, word))) continue;
    if (match.index > end) pieces.push({ text: text.slice(end, match.index), hit: false });
    pieces.push({ text: match[0], hit: true });
    end = match.index + match[0].length;
  }
  if (end < text.length) pieces.push({ text: text.slice(end), hit: false });
  return pieces;
}

/** Something that may be a link to GitHub; the service looks closer (fetch.mjs, readLink). */
export const looksLikeLink = (text: string) =>
  /^\s*(?:https:\/\/)?(?:www\.)?(?:github\.com|raw\.githubusercontent\.com)\/[^\s/]+\/[^\s/]+\S*\s*$/i.test(
    text,
  );

/** Where to read a skill on GitHub: at exactly the version meant, or the newest. */
export function githubUrl({
  repo,
  path,
  commit = "HEAD",
}: Pick<Report["from"], "repo" | "path"> & { readonly commit?: string }) {
  const place = path === "" ? "" : `/${path.split("/").map(encodeURIComponent).join("/")}`;
  return `https://github.com/${repo}/tree/${commit}${place}`;
}
