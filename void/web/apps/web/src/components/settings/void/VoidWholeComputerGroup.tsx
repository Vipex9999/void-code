// Around rows that a single project cannot have for itself: while a project is chosen above, they are greyed out, and
// this says why. T3 Code says it only in a hint over the greyed-out control.
import { useGT } from "gt-react";
import type { ReactNode } from "react";

import { SettingsUnavailableGroup } from "../settingsLayout";
import { useOptionalSettingsScope } from "../SettingsScopeContext";

export function VoidWholeComputerGroup({ children }: { readonly children: ReactNode }) {
  const gt = useGT();
  const scope = useOptionalSettingsScope()?.scope.kind;
  return (
    <SettingsUnavailableGroup
      message={
        scope === "project" || scope === "checkout"
          ? gt`This applies to the whole computer, not to a single project. Choose “All projects” above to change it.`
          : undefined
      }
    >
      {children}
    </SettingsUnavailableGroup>
  );
}
