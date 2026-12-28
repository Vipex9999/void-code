// Void Code: talks to the extension host about skills and plugins (void/extensions/skills/index.mjs). It answers only
// Void Code's own window on this computer.
import { useEffect, useRef, useState } from "react";

import { useStableCallback } from "../../../../hooks/useStableCallback";
import { voidServiceUrl } from "../../../void/voidPorts";
import { isTakingOver, pollDelay, type SkillResult, type SkillsView } from "./skills.logic";

const skillsUrl = () => `${voidServiceUrl("extensions")}/v1/skills`;

export type SkillsAnswer<T = object> =
  | ({ readonly ok: true } & T)
  | { readonly ok: false; readonly error: string };

async function ask<T>(path: string, init?: RequestInit): Promise<SkillsAnswer<T>> {
  try {
    const response = await fetch(`${skillsUrl()}${path}`, { cache: "no-store", ...init });
    return (await response.json()) as SkillsAnswer<T>;
  } catch {
    return { ok: false, error: "unreachable" };
  }
}

/** Reads one of the smaller answers, such as `/setup` or `/item?id=…`. */
export const getSkills = <T>(path: string) => ask<T>(path);

/** Asks for something with a body. What changes the user's skills goes through `change` instead. */
export const sendSkills = <T>(path: string, body: unknown) =>
  ask<T>(path, {
    method: "POST",
    // text/plain keeps the request "simple", so the window sends it without a CORS preflight.
    headers: { "Content-Type": "text/plain" },
    body: JSON.stringify(body),
  });

export interface SkillsHandle {
  /** null until the first answer. */
  readonly view: SkillsView | null;
  /** Why there is no fresh answer: "unreachable", or a code of the host. */
  readonly problem: string | null;
  readonly refresh: () => Promise<void>;
  /** Changes something and looks again. Every failure is a code, nothing is thrown. */
  readonly change: <T = object>(path: string, body?: unknown) => Promise<SkillsAnswer<T>>;
}

/** What the agents' own lists of skills notice. Taking over goes on after its answer, see `takingOver`. */
const CHANGING: ReadonlySet<string> = new Set([
  "/switch",
  "/share",
  "/save",
  "/undo",
  "/archive",
  "/discover/install",
  "/discover/update",
]);

// The last answer, kept while the app runs: opening the page again shows it at once, and the host's answer
// follows in a moment.
let lastKnown: SkillsView | null = null;

/** `onChanged` is called after everything that changed which skills there are, also when taking them over is done. */
export function useSkills(active: boolean, onChanged: () => void): SkillsHandle {
  const [view, setView] = useState<SkillsView | null>(lastKnown);
  const [problem, setProblem] = useState<string | null>(null);
  const mounted = useRef(true);
  // Requests are numbered: an answer from before a change must not bring the old list back.
  const asked = useRef(0);
  const shown = useRef(0);
  const open = useRef(0);
  const takingOver = useRef(isTakingOver(lastKnown));

  // Called from the polling effect, so it keeps one identity.
  const refresh = useStableCallback(async () => {
    const mine = ++asked.current;
    open.current++;
    const answer = await ask<SkillsView>("").finally(() => open.current--);
    if (!mounted.current || mine <= shown.current) return;
    shown.current = mine;
    // An older Void Code server does not know the address and has no list to give.
    if (answer.ok && Array.isArray(answer.skills)) {
      setView(answer);
      setProblem(null);
      if (takingOver.current && !isTakingOver(answer)) onChanged();
      takingOver.current = isTakingOver(answer);
    } else {
      setProblem(answer.ok || answer.error === "not-found" ? "unreachable" : answer.error);
    }
  });

  const change = useStableCallback(async (path: string, body: unknown = {}) => {
    const answer = await sendSkills(path, body);
    shown.current = Math.max(shown.current, asked.current);
    await refresh();
    if (answer.ok && CHANGING.has(path)) onChanged();
    return answer;
  }) as SkillsHandle["change"];

  const delay = pollDelay(view);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls a local service outside React
  useEffect(() => {
    mounted.current = true;
    if (!active) return;
    void refresh();
    const again = () => {
      // Reading many skills can take longer than the pause; one question at a time is enough.
      if (open.current === 0) void refresh();
    };
    const timer = window.setInterval(again, delay);
    window.addEventListener("focus", again);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", again);
    };
  }, [active, delay, refresh]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the last answer for the next visit, outside React
  useEffect(() => {
    if (view) lastKnown = view;
  }, [view]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stops late answers after unmount
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );

  return { view, problem, refresh, change };
}

export type SwitchAnswer = SkillsAnswer<{ readonly results: readonly SkillResult[] }>;

/** One result for every id, also when the whole request failed. */
export function resultsOf(ids: readonly string[], answer: SwitchAnswer): readonly SkillResult[] {
  return answer.ok ? answer.results : ids.map((id) => ({ id, ok: false, error: answer.error }));
}
