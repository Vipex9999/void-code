// Where a search result stands: "Agents › Computer Use". Of a feature itself, not of each of its settings, it also says
// whether it is on, and that is never cut off.
import { useGT, useMessages } from "gt-react";

import type { SettingsSearchItem } from "../settingsSearch";
import { voidPlaceName } from "./useVoidSettingsMenu";
import { voidPlaceOf } from "./voidSettingsPlaces";
import { useVoidSwitchStates } from "./voidSwitchStates";

export function VoidResultPlace({ item }: { readonly item: SettingsSearchItem }) {
  const gt = useGT();
  const m = useMessages();
  const states = useVoidSwitchStates();
  const id = voidPlaceOf(item.to)?.tab.switch;
  const state = id === item.id ? states[id] : undefined;
  const place = voidPlaceName(item.to, m);
  if (state === undefined) return place;
  const word = {
    on: gt({ context: "state of a feature" })`on`,
    off: gt({ context: "state of a feature" })`off`,
    "needs-you": gt({ context: "state of a feature" })`needs help`,
  }[state];
  return (
    <span className="flex">
      <span className="truncate">{place}</span>
      <span className="shrink-0 whitespace-pre">{` · ${word}`}</span>
    </span>
  );
}
