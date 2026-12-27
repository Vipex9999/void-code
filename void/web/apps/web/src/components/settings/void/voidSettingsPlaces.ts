// Which sections and rows of T3 Code's panels a settings view shows. Data and functions only; the wrappers in
// settingsLayout.tsx and AdvancedSettings.tsx (void/settings-source.mjs) ask them. Where a list is divided, one view
// takes the rest (`except`) and the others count up theirs (`only`): what nobody named, or has no id, is never lost.

/** A choice from a list of ids: these ones, or all but these ones. */
export type VoidSettingsPick =
  | { readonly only: readonly string[] }
  | { readonly except: readonly string[] };

/** What a view shows of one section. Empty: all of it, as T3 Code has it. */
export interface VoidSectionRule {
  readonly rows?: VoidSettingsPick;
  /** Rows that come first, in this order; the others follow in T3 Code's order. */
  readonly first?: readonly string[];
  /** Another heading, already in the user's language. */
  readonly title?: string;
}

/** What a view shows of one panel. Empty: all of it, as T3 Code has it. */
export interface VoidPanelRule {
  readonly sections?: VoidSettingsPick;
  /** Rules for sections of which the view shows only a part, by section id. */
  readonly parts?: Readonly<Record<string, VoidSectionRule>>;
}

const WHOLE_SECTION: VoidSectionRule = {};

function picked(pick: VoidSettingsPick | undefined, id: string | undefined): boolean {
  if (pick === undefined) return true;
  if ("only" in pick) return id !== undefined && pick.only.includes(id);
  return id === undefined || !pick.except.includes(id);
}

/** The rule for a section of a panel, or null when this view leaves the section out. */
export function sectionRule(
  panel: VoidPanelRule,
  sectionId: string | undefined,
): VoidSectionRule | null {
  if (!picked(panel.sections, sectionId)) return null;
  return (sectionId !== undefined && panel.parts?.[sectionId]) || WHOLE_SECTION;
}

/** Whether a row shows. No rule means no view around it: T3 Code's page as it is. */
export function rowShown(rule: VoidSectionRule | null, rowId: string | undefined): boolean {
  return picked(rule?.rows, rowId);
}

/**
 * Whether the "Advanced" fold of a section shows. It goes only when every row it names is somewhere else; with the
 * rest it stays when in doubt, as it can hold rows it does not name.
 */
export function foldShown(rule: VoidSectionRule | null, targetIds: readonly string[]): boolean {
  if (rule?.rows === undefined || targetIds.length === 0) return true;
  return targetIds.some((id) => rowShown(rule, id));
}

/** The rows of `first` at the top, in the order named there; the others keep theirs. */
export function orderRows<T>(
  rows: readonly T[],
  first: readonly string[],
  idOf: (row: T) => string | undefined,
): readonly T[] {
  const rank = (row: T) => {
    const id = idOf(row);
    const place = id === undefined ? -1 : first.indexOf(id);
    return place < 0 ? first.length : place;
  };
  return rows.toSorted((a, b) => rank(a) - rank(b));
}
