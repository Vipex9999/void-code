// The rules of a settings view on their way to T3 Code's sections and rows. Null: no view, T3 Code's page as it is.
import { Children, createContext, isValidElement, type ReactNode } from "react";

import { orderRows, type VoidPanelRule, type VoidSectionRule } from "./voidSettingsPlaces";

/** Set around each panel of a view (VoidSettingsView.tsx). */
export const VoidPanelRuleContext = createContext<VoidPanelRule | null>(null);

/** Set by a section inside a view, for its rows and its "Advanced" fold. */
export const VoidSectionRuleContext = createContext<VoidSectionRule | null>(null);

function rowId(row: ReactNode): string | undefined {
  return isValidElement<{ id?: string }>(row) ? row.props.id : undefined;
}

/** A section's children, sorted only where the rule asks for it. */
export function orderedRows(rule: VoidSectionRule, children: ReactNode): ReactNode {
  return rule.first === undefined
    ? children
    : orderRows(Children.toArray(children), rule.first, rowId);
}
