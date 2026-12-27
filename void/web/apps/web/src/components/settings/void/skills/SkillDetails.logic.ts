// Void Code: what the details of a skill show, from GET /v1/skills/item. Pure functions.
import type { Skill } from "./skills.logic";

export type HistoryKind =
  | "edited"
  | "undone"
  | "switched-on"
  | "switched-off"
  | "shared"
  | "unshared"
  | "adopted"
  | "given-back"
  | "archived"
  | "restored";

export interface SkillItem {
  readonly skill: Skill;
  readonly markdown: string;
  /** Which text this is: saving is refused when the file is another one by then. */
  readonly hash: string;
  readonly files: readonly { readonly path: string; readonly size: number }[];
  /** Newest first. */
  readonly history: readonly {
    readonly id: string;
    readonly at: number;
    readonly kind: HistoryKind | (string & {});
    readonly canUndo: boolean;
  }[];
}

/** The text without the lines at its top that only tell a program the name and the description. */
export function readableText(markdown: string): string {
  return markdown
    .replace(/^\uFEFF/, "")
    .replace(/^---[ \t]*\r?\n(?:[\s\S]*?\r?\n)?---[ \t]*(?:\r?\n|$)/, "")
    .trim();
}

const plain = (text: string) => text.replace(/^\uFEFF/, "").replaceAll("\r\n", "\n");

/** A text field turns Windows line ends into plain ones; that alone is no change. */
export const isChanged = (draft: string, markdown: string) => plain(draft) !== plain(markdown);

/** Why a skill can only be read, or null when it can be edited. */
export function readOnlyReason(
  skill: Pick<Skill, "editable" | "source" | "link">,
): "cloud" | "link" | "other" | null {
  if (skill.editable) return null;
  if (skill.source === "claude-cloud") return "cloud";
  return skill.link ? "link" : "other";
}

export function sizeText(bytes: number, locale: string): string {
  const unit = bytes < 1000 ? "byte" : bytes < 1_000_000 ? "kilobyte" : "megabyte";
  const value = unit === "byte" ? bytes : bytes / (unit === "kilobyte" ? 1000 : 1_000_000);
  return new Intl.NumberFormat(locale, {
    style: "unit",
    unit,
    maximumFractionDigits: value < 10 ? 1 : 0,
  }).format(value);
}
