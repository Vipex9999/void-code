// Void Code: has a skill from the net loaded and looked through by the extension host, and tells it to let go of it when
// nobody looks at it any more.
import { useEffect, useRef, useState } from "react";

import { useStableCallback } from "../../../../hooks/useStableCallback";
import type { Report } from "./discover.logic";
import { sendSkills } from "./useSkills";

export type Looked =
  | { readonly state: "loading" }
  | { readonly state: "failed"; readonly error: string }
  /** There is no newer version of it. */
  | { readonly state: "up-to-date" }
  /** The link names several skills: their folders. */
  | { readonly state: "several"; readonly choices: readonly string[] }
  | { readonly state: "ready"; readonly report: Report };

type LookAnswer = Report | { readonly upToDate: true } | { readonly choices: readonly string[] };

export type LookRequest =
  | { readonly id: string }
  | { readonly update: string }
  /** `path`: which one, where the link names several. */
  | { readonly link: string; readonly path?: string };

/** `request`: a skill of the list, behind a link, or one that is here and may have a newer version. Read once. */
export function useLook(request: LookRequest) {
  const [looked, setLooked] = useState<Looked>({ state: "loading" });
  // What the service keeps for this look.
  const token = useRef<string | null>(null);

  const forget = useStableCallback(() => {
    if (token.current !== null) void sendSkills("/discover/forget", { token: token.current });
    token.current = null;
  });

  const look = useStableCallback(async (isWanted: () => boolean = () => true) => {
    setLooked({ state: "loading" });
    forget();
    const answer = await sendSkills<LookAnswer>("/discover/preview", request);
    const mine = answer.ok && "token" in answer ? answer.token : null;
    if (!isWanted()) {
      if (mine !== null) void sendSkills("/discover/forget", { token: mine });
      return;
    }
    token.current = mine;
    setLooked(
      !answer.ok
        ? { state: "failed", error: answer.error }
        : "upToDate" in answer
          ? { state: "up-to-date" }
          : "choices" in answer
            ? { state: "several", choices: answer.choices }
            : { state: "ready", report: answer },
    );
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- has the skill loaded by a local service, outside React
  useEffect(() => {
    let wanted = true;
    void look(() => wanted);
    return () => {
      wanted = false;
      forget();
    };
  }, [look, forget]);

  return {
    looked,
    look,
    /** The service has done what was looked at, so there is nothing left to let go of. */
    used: () => {
      token.current = null;
    },
  };
}
