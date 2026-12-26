// One settings page made of parts of several of T3 Code's panels. The panels are T3 Code's own, whole and unchanged; what
// of each shows here is a rule (voidSettingsPlaces.ts). The view brings the page around them, so scrolling, the scope
// sentence and search jumps exist once.
import type { ReactNode } from "react";

import { SettingsPageContainer } from "../settingsLayout";
import type { VoidPanelRule } from "./voidSettingsPlaces";
import { VoidPanelRuleContext } from "./voidSettingsRules";

export interface VoidSettingsPart {
  /** Unique within the view: the same panel can be there twice, with different sections. */
  readonly id: string;
  readonly panel: ReactNode;
  /** Without a rule the whole panel shows. */
  readonly rule?: VoidPanelRule;
}

const WHOLE_PANEL: VoidPanelRule = {};

export function VoidSettingsView({ parts }: { readonly parts: readonly VoidSettingsPart[] }) {
  return (
    <SettingsPageContainer>
      {parts.map(({ id, panel, rule }) => (
        <VoidPanelRuleContext key={id} value={rule ?? WHOLE_PANEL}>
          {panel}
        </VoidPanelRuleContext>
      ))}
    </SettingsPageContainer>
  );
}
