// A settings page made of parts. What it shows is data (VOID_VIEWS in voidSettingsPlaces.ts); its route hands over the
// panels the parts come from, so each page loads only its own.
import type { ReactNode } from "react";

import {
  VOID_VIEWS,
  type VoidPanelName,
  type VoidViewPanel,
  type VoidViewPart,
  type VoidViewPath,
} from "./voidSettingsPlaces";
import { VoidSeeAlso } from "./VoidSeeAlso";
import { VoidSettingsView, type VoidSettingsPart } from "./VoidSettingsView";
import { VoidThreadCardSection } from "./VoidThreadCardSection";

export function VoidSettingsPage<P extends VoidViewPath>({
  path,
  panels,
}: {
  readonly path: P;
  readonly panels: Readonly<Record<VoidViewPanel<P>, ReactNode>>;
}) {
  const view: readonly VoidViewPart[] = VOID_VIEWS[path];
  const byName: Readonly<Partial<Record<VoidPanelName, ReactNode>>> = panels;
  return (
    <VoidSettingsView
      parts={view.map((part, index): VoidSettingsPart => {
        // The same panel can be there twice.
        const id = String(index);
        if ("seeAlso" in part) return { id, panel: <VoidSeeAlso id={part.seeAlso} /> };
        if ("section" in part) return { id, panel: <VoidThreadCardSection /> };
        return { id, panel: byName[part.panel], ...(part.rule ? { rule: part.rule } : {}) };
      })}
    />
  );
}
