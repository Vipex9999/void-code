// What is switched on, for the dot at a tab, the sign at an area and the search: Void Code's own features, and the two
// of T3 Code's that are off until the user wants them. Nothing where a feature cannot run, as in a browser.
import { useGT, useMessages } from "gt-react";

import { isElectron } from "~/env";
import {
  useClientSettings,
  usePrimarySettings,
  usePrimarySettingsAvailable,
} from "../../../hooks/useSettings";
import { SETTINGS_SECTION_LABELS } from "../settingsSearch";
import { EXTENSION_PAGES, type SwitchState } from "./extensions.logic";
import { useExtensionSwitches } from "./useExtensions";
import type { VoidSwitchId } from "./voidSettingsPlaces";

export type VoidSwitchStates = Readonly<Partial<Record<VoidSwitchId, SwitchState>>>;

const onOrOff = (on: boolean): SwitchState => (on ? "on" : "off");

export function useVoidSwitchStates(): VoidSwitchStates {
  const extensions = useExtensionSwitches(isElectron);
  const snapShots = useClientSettings((settings) => settings.snapShotEnabled);
  const devices = usePrimarySettings((settings) => settings.enableDeviceSupport);
  const hasServer = usePrimarySettingsAvailable();
  return {
    ...Object.fromEntries(extensions),
    ...(isElectron ? { "snap-shot": onOrOff(snapShots) } : {}),
    ...(hasServer ? { devices: onOrOff(devices) } : {}),
  };
}

/** What a dot or a sign means, as its tooltip and for screen readers; null when there is none. */
export function useVoidSwitchSentence() {
  const gt = useGT();
  const m = useMessages();
  return (id: VoidSwitchId | undefined, states: VoidSwitchStates): string | null => {
    const state = id && states[id];
    if (!id || !state || state === "off") return null;
    if (id === "snap-shot") return gt`SnapShots are on`;
    if (id === "devices") return gt`Test devices are on`;
    const name = m(SETTINGS_SECTION_LABELS[EXTENSION_PAGES[id]]);
    return state === "on" ? gt`${{ name }} is on` : gt`${{ name }} needs your help`;
  };
}
