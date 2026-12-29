// Void Code: the two windows of "First steps", mounted once beside T3 Code's own dialogs (void/welcome-source.mjs). Closing
// one ticks its step, also when it was closed early: whoever has looked knows where it is. The welcome page is here too,
// for whoever wants to see it again.
import { useEffect, useState } from "react";

import { firstSteps } from "./useVoidFirstSteps";
import { OPEN_FEATURES_EVENT, OPEN_TOUR_EVENT, OPEN_WELCOME_EVENT } from "./voidGuideBus";
import { VoidPickFeatures } from "./VoidPickFeatures";
import { VoidTour } from "./VoidTour";
import { VoidWelcomeIntro } from "./VoidWelcomeIntro";

export function VoidGuide() {
  const [open, setOpen] = useState<"tour" | "features" | "welcome" | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the list in the sidebar and the settings open these windows with an event
  useEffect(() => {
    const tour = () => setOpen("tour");
    const features = () => setOpen("features");
    const welcome = () => setOpen("welcome");
    window.addEventListener(OPEN_TOUR_EVENT, tour);
    window.addEventListener(OPEN_FEATURES_EVENT, features);
    window.addEventListener(OPEN_WELCOME_EVENT, welcome);
    return () => {
      window.removeEventListener(OPEN_TOUR_EVENT, tour);
      window.removeEventListener(OPEN_FEATURES_EVENT, features);
      window.removeEventListener(OPEN_WELCOME_EVENT, welcome);
    };
  }, []);

  const close = (step: "tour" | "features") => () => {
    setOpen(null);
    firstSteps.tick(step);
  };
  return (
    <>
      <VoidWelcomeIntro open={open === "welcome"} onClose={() => setOpen(null)} />
      {open === "tour" ? <VoidTour onClose={close("tour")} /> : null}
      {open === "features" ? <VoidPickFeatures onClose={close("features")} /> : null}
    </>
  );
}
