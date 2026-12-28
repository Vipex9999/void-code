// Void Code: the two windows of "First steps", mounted once beside T3 Code's own dialogs (void/welcome-source.mjs). Closing
// one ticks its step, also when it was closed early: whoever has looked knows where it is.
import { useEffect, useState } from "react";

import { firstSteps } from "./useVoidFirstSteps";
import { OPEN_FEATURES_EVENT, OPEN_TOUR_EVENT } from "./voidGuideBus";
import { VoidPickFeatures } from "./VoidPickFeatures";
import { VoidTour } from "./VoidTour";

export function VoidGuide() {
  const [open, setOpen] = useState<"tour" | "features" | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the list in the sidebar opens these windows with an event
  useEffect(() => {
    const tour = () => setOpen("tour");
    const features = () => setOpen("features");
    window.addEventListener(OPEN_TOUR_EVENT, tour);
    window.addEventListener(OPEN_FEATURES_EVENT, features);
    return () => {
      window.removeEventListener(OPEN_TOUR_EVENT, tour);
      window.removeEventListener(OPEN_FEATURES_EVENT, features);
    };
  }, []);

  if (open === null) return null;
  const close = () => {
    setOpen(null);
    firstSteps.tick(open);
  };
  return open === "tour" ? <VoidTour onClose={close} /> : <VoidPickFeatures onClose={close} />;
}
