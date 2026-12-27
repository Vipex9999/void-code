// The rules of a settings view on their way to T3 Code's sections and rows. Null: no view, T3 Code's page as it is.
import { useMessages } from "gt-react";
import { createContext } from "react";

import type { VoidPanelRule, VoidSectionRule } from "./voidSettingsPlaces";

/** Set around each panel of a view (VoidSettingsView.tsx). */
export const VoidPanelRuleContext = createContext<VoidPanelRule | null>(null);

/** Set by a section inside a view, for its rows and its "Advanced" fold. */
export const VoidSectionRuleContext = createContext<VoidSectionRule | null>(null);

/** The heading of a section: T3 Code's, unless the view gives it another. */
export function useSectionTitle(rule: VoidSectionRule | null, title: string): string {
  const m = useMessages();
  return rule?.title === undefined ? title : m(rule.title);
}
