// Void Code: the lines a newer version of a skill changes, for UpdateReview.tsx. Pure functions.
import { structuredPatch } from "diff";

import type { FileChange, SkillUpdate } from "./discover.logic";

export interface DiffLine {
  readonly kind: "same" | "added" | "removed" | "gap";
  readonly text: string;
}

/** The most lines shown of one file. */
const SHOWN = 300;

/** What differs between two texts, with a line around it; null when they have too little in common to compare. */
export function diffLines(
  before: string,
  after: string,
): { readonly lines: readonly DiffLine[]; readonly more: number } | null {
  const plain = (text: string) => text.replaceAll("\r\n", "\n");
  const patch = structuredPatch("", "", plain(before), plain(after), undefined, undefined, {
    context: 1,
    timeout: 400,
  });
  if (!patch) return null;
  const lines = patch.hunks.flatMap(({ lines: hunk }, at): DiffLine[] => [
    ...(at === 0 ? [] : [{ kind: "gap" as const, text: "" }]),
    // "\ No newline at end of file" is a remark of diff's own.
    ...hunk
      .filter((line) => !line.startsWith("\\"))
      .map((line): DiffLine => ({
        kind: line[0] === "+" ? "added" : line[0] === "-" ? "removed" : "same",
        text: line.slice(1),
      })),
  ]);
  return { lines: lines.slice(0, SHOWN), more: Math.max(0, lines.length - SHOWN) };
}

/** New scripts first, then the instructions, then the rest; what is only gone or renamed comes last. */
export function orderedChanges({
  files,
  scripts,
}: Pick<SkillUpdate, "files" | "scripts">): readonly FileChange[] {
  const rank = ({ path, kind }: FileChange) =>
    scripts.includes(path)
      ? 0
      : path === "SKILL.md"
        ? 1
        : { changed: 2, added: 3, renamed: 4, removed: 5 }[kind];
  return files.toSorted((a, b) => rank(a) - rank(b));
}

/** "6 November" and "14 November 2026": the year stands once where it is the same. */
export function versionDates(from: number | null, to: number | null, locale: string) {
  const year = (at: number) => new Date(at).getFullYear();
  const say = (at: number | null, withYear: boolean) =>
    at === null
      ? null
      : new Intl.DateTimeFormat(locale, {
          day: "numeric",
          month: "long",
          ...(withYear ? { year: "numeric" } : {}),
        }).format(at);
  return {
    from: say(from, from === null || to === null || year(from) !== year(to)),
    to: say(to, true),
  };
}
