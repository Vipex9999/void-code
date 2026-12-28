// Void Code: the list of skills one can install, as the extension host knows it. The search runs on this computer; the
// words typed here go to Void Code's own service and nowhere else.
import { useEffect, useState } from "react";

import type { DiscoverAnswer, DiscoverCategory } from "./discover.logic";
import { getSkills } from "./useSkills";

export interface Discovered {
  /** The last answer; it stays while the next one is on its way. */
  readonly answer: DiscoverAnswer | null;
  readonly problem: string | null;
}

/** Asked again a moment after the last key; `active` false asks nothing. */
const PAUSE_MS = 120;

export function useDiscover({
  active = true,
  query,
  category = null,
  locale,
}: {
  readonly active?: boolean;
  readonly query: string;
  readonly category?: DiscoverCategory | null;
  readonly locale: string;
}): Discovered {
  const [state, setState] = useState<Discovered>({ answer: null, problem: null });
  const language = locale.toLowerCase().startsWith("de") ? "de" : "en";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the local service, outside React
  useEffect(() => {
    if (!active) return;
    let current = true;
    const ask = async () => {
      const parameters = new URLSearchParams({ q: query, lang: language });
      if (category !== null) parameters.set("category", category);
      const answer = await getSkills<DiscoverAnswer>(`/discover?${parameters}`);
      if (!current) return;
      setState((before) =>
        answer.ok ? { answer, problem: null } : { answer: before.answer, problem: answer.error },
      );
    };
    const timer = window.setTimeout(() => void ask(), query === "" ? 0 : PAUSE_MS);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [active, query, category, language]);
  return state;
}
