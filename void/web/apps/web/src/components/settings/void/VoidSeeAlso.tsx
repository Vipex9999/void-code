// A quiet sentence at the end of a page, for the three questions one can look for in two places. Not a setting: it
// draws no row and the search does not know it.
import { Link } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";

import { VOID_TAB_LABELS } from "./voidSettingsLabels";
import type { VoidSeeAlsoId, VoidTabPath } from "./voidSettingsPlaces";

const PAGES: Readonly<Record<VoidSeeAlsoId, VoidTabPath>> = {
  "phone-notifications": "/settings/telegram",
  "limits-reached": "/settings/threads",
  "limits-used": "/settings/token-optimizer",
};

export function VoidSeeAlso({ id }: { readonly id: VoidSeeAlsoId }) {
  const gt = useGT();
  const m = useMessages();
  const lead = {
    "phone-notifications": gt`Notifications on your phone:`,
    "limits-reached": gt`What threads do when a limit is reached:`,
    "limits-used": gt`How much of a limit is used:`,
  }[id];
  return (
    <p data-void-see-also={id} className="-mt-4 px-3 text-muted-foreground text-xs sm:px-4">
      {lead}{" "}
      <Link
        to={PAGES[id]}
        className="-mx-1 rounded-sm px-1 underline underline-offset-2 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        {m(VOID_TAB_LABELS[PAGES[id]])}
      </Link>
    </p>
  );
}
