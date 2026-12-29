// Void Code: the state of "First steps" (voidFirstSteps.ts) for React. It lives in the window's storage, so every part
// that ticks a step or shows the list sees the same.
import { useState } from "react";

import { isElectron } from "~/env";
import { useClientSettings, useClientSettingsHydrationStatus } from "~/hooks/useSettings";
import {
  readLocalStorageValue,
  useLocalStorage,
  writeLocalStorageValue,
} from "~/hooks/useLocalStorage";
import {
  FIRST_STEPS_KEY,
  type FirstStep,
  FirstStepsState,
  firstStepsVisible,
  NO_FIRST_STEPS,
  reopenFirstSteps,
  startFirstSteps,
  tickFirstSteps,
} from "./voidFirstSteps";

/** This start of the app: when the window was loaded, to a fraction of a millisecond. */
const THIS_START = String(performance.timeOrigin);

function update(change: (state: FirstStepsState) => FirstStepsState): void {
  const state = readLocalStorageValue(FIRST_STEPS_KEY, NO_FIRST_STEPS, FirstStepsState);
  const next = change(state);
  if (next !== state) {
    writeLocalStorageValue(FIRST_STEPS_KEY, next, NO_FIRST_STEPS, FirstStepsState);
  }
}

export const firstSteps = {
  tick: (...steps: ReadonlyArray<FirstStep>) =>
    update((state) => tickFirstSteps(state, steps, THIS_START)),
  reopen: () => update((state) => reopenFirstSteps(state, THIS_START)),
  hide: () => update((state) => ({ ...state, hidden: true })),
  fold: (folded: boolean) => update((state) => ({ ...state, folded })),
};

export function useVoidFirstSteps() {
  const [state] = useLocalStorage(FIRST_STEPS_KEY, NO_FIRST_STEPS, FirstStepsState);
  return { state, visible: isElectron && firstStepsVisible(state, THIS_START) };
}

/**
 * For the Welcome page: what to call when it is done. It starts the list only at the end of a first start. T3 Code
 * sets its mark just before that, so whether the mark was missing has to be remembered from before. Whoever has it
 * already, from an older Void Code or from T3 Code, and opens the page again, gets no list.
 */
export function useVoidWelcomeDone(): () => void {
  const settingsReady = useClientSettingsHydrationStatus() === "ready";
  const completed = useClientSettings((settings) => settings.onboardingCompletedAt) !== null;
  const [firstStart, setFirstStart] = useState(false);
  if (isElectron && settingsReady && !completed && !firstStart) setFirstStart(true);
  return () => {
    if (firstStart) update((state) => startFirstSteps(state, new Date()));
  };
}
