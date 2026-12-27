// The seven areas and their tabs as this app shows them, and the words for the place of a page.
import type { useMessages } from "gt-react";

import type { SettingsPath } from "../settingsSearch";
import {
  useHasMcpGatewayEnvironment,
  useHasSecretProvidersEnvironment,
} from "../useAvailableSettingsSearchItems";
import { VOID_AREA_LABELS, VOID_TAB_LABELS } from "./voidSettingsLabels";
import { VOID_SUBPAGES, voidAreas, voidPlaceOf, type VoidArea } from "./voidSettingsPlaces";

export function useVoidAreas(): readonly VoidArea[] {
  const tools = useHasMcpGatewayEnvironment();
  const secrets = useHasSecretProvidersEnvironment();
  return voidAreas({ tools, secrets });
}

type Messages = ReturnType<typeof useMessages>;

/** "Agents › Computer Use", for the search and the command palette. */
export function voidPlaceName(path: SettingsPath, messages: Messages): string {
  const place = voidPlaceOf(path);
  if (place === null) return "";
  return `${messages(VOID_AREA_LABELS[place.area.id])} › ${messages(VOID_TAB_LABELS[place.tab.path])}`;
}

/** The area of a page for the path at its top; a page opened from another one keeps its own name there. */
export function voidBreadcrumbLabel(pathname: string) {
  const path = pathname.replace(/\/+$/, "");
  if (path in VOID_SUBPAGES) return null;
  const place = voidPlaceOf(path);
  return place && VOID_AREA_LABELS[place.area.id];
}
