// Void Code: talks to the service of Cloud Sync, a local service of the Void Code server on this computer
// (void/features/cloud-sync/service.mjs). It answers only on 127.0.0.1 and only Void Code's own window. GET changes
// nothing; POST bodies are JSON sent as text/plain, so the window needs no preflight. Passwords go in and never come back.
import { useLocale } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { useStableCallback } from "../../../hooks/useStableCallback";
import { voidServiceUrl } from "../../void/voidPorts";
import {
  needsFastPoll,
  type CloudError,
  type CloudPreview,
  type CloudProjects,
  type CloudSyncState,
} from "./cloudSync.logic";

export const cloudSyncUrl = () => `${voidServiceUrl("cloudSync")}/v1/cloud-sync`;
const POLL_IDLE_MS = 15_000;
const POLL_FAST_MS = 1_000;
/** So many times it may stay silent, once a second, before the page says so: it starts with the switch. */
const PATIENCE = 8;

export type CloudAnswer<T> =
  | { readonly ok: true; readonly body: T }
  /** `text` is the service's own sentence; empty when it did not answer. */
  | { readonly ok: false; readonly error: CloudError };

async function ask<T>(
  method: "GET" | "POST",
  path: string,
  locale: string,
  body?: unknown,
): Promise<CloudAnswer<T>> {
  try {
    const response = await fetch(
      `${cloudSyncUrl()}/${path}?language=${locale.startsWith("de") ? "de" : "en"}`,
      {
        method,
        cache: "no-store",
        ...(method === "POST"
          ? { headers: { "Content-Type": "text/plain" }, body: JSON.stringify(body ?? {}) }
          : {}),
      },
    );
    const answer = (await response.json()) as { ok?: boolean; error?: string; text?: string };
    if (answer.ok === true) return { ok: true, body: answer as T };
    return { ok: false, error: { code: answer.error ?? "other", text: answer.text ?? "" } };
  } catch {
    return { ok: false, error: { code: "unreachable", text: "" } };
  }
}

export interface CloudSyncHandle {
  /** null until the first answer. */
  readonly state: CloudSyncState | null;
  readonly unreachable: boolean;
  readonly refresh: () => Promise<CloudSyncState | null>;
  readonly get: <T>(path: string) => Promise<CloudAnswer<T>>;
  /** The state is asked for again right after. */
  readonly post: <T = unknown>(path: string, body?: unknown) => Promise<CloudAnswer<T>>;
}

// The last answer, kept while the app runs, so the page shows it at once when it opens again.
let lastKnown: CloudSyncState | null = null;
/** Everything that shows it: what the setup has just done stands on the page behind it at once, not with its next look. */
const shown = new Set<(state: CloudSyncState) => void>();

/** `active`: the switch is on. `boost`: ask every second regardless. */
export function useCloudSync(active: boolean, boost = false): CloudSyncHandle {
  const locale = useLocale();
  const [state, setState] = useState<CloudSyncState | null>(lastKnown);
  const [silent, setSilent] = useState(0);
  const mounted = useRef(true);
  const fast = needsFastPoll(state, boost) || (silent > 0 && silent < PATIENCE);

  // Called from the polling effect, so these keep one identity.
  const refresh = useStableCallback(async () => {
    const answer = await ask<CloudSyncState>("GET", "state", locale);
    if (!answer.ok) {
      if (mounted.current) setSilent((count) => count + 1);
      return null;
    }
    lastKnown = answer.body;
    for (const show of shown) show(answer.body);
    return answer.body;
  });
  const get = useStableCallback(<T>(path: string) => ask<T>("GET", path, locale));
  const post = useStableCallback(async <T>(path: string, body?: unknown) => {
    const answer = await ask<T>("POST", path, locale, body);
    // Awaited, so a caller that waits for the answer sees the new state right after.
    await refresh();
    return answer;
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls a local service outside React
  useEffect(() => {
    mounted.current = true;
    if (!active) return;
    void refresh();
    const timer = window.setInterval(() => void refresh(), fast ? POLL_FAST_MS : POLL_IDLE_MS);
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- another language, other sentences
  }, [active, fast, locale, refresh]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hears of answers, and stops late ones after unmount
  useEffect(() => {
    const show = (answer: CloudSyncState) => {
      setState(answer);
      setSilent(0);
    };
    shown.add(show);
    return () => {
      shown.delete(show);
      mounted.current = false;
    };
  }, []);

  // One missed answer changes nothing yet.
  return { state: silent > 1 ? null : state, unreachable: silent >= PATIENCE, refresh, get, post };
}

const PREVIEW_MS = 500;

/** What would be saved or fetched, looked through once it is wanted. Leaving stops the look. */
export function useCloudPreview<T>(
  kind: "save" | "fetch",
  cloud: CloudSyncHandle,
  wanted = true,
): {
  readonly preview: CloudPreview<T> | null;
  /** The projects as they are after the look: the cloud's are only known by it. */
  readonly projects: CloudProjects | null;
  readonly error: CloudError | null;
  readonly again: () => void;
} {
  const [result, setResult] = useState<{
    readonly preview: CloudPreview<T> | null;
    readonly projects: CloudProjects | null;
    readonly error: CloudError | null;
  }>({ preview: null, projects: null, error: null });
  const [round, setRound] = useState(0);
  const { get, post } = cloud;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a look the local service takes, outside React
  useEffect(() => {
    if (!wanted) return;
    let over = false;
    const pause = () => new Promise((resolve) => window.setTimeout(resolve, PREVIEW_MS));
    const fail = (error: CloudError) =>
      over ? undefined : setResult({ preview: null, projects: null, error });
    const look = async () => {
      // The run before may take a moment to end.
      let begun = await post("preview", { kind });
      for (
        let tries = 0;
        !over && !begun.ok && begun.error.code === "running" && tries < 6;
        tries++
      ) {
        await pause();
        begun = await post("preview", { kind });
      }
      if (!begun.ok) return fail(begun.error);
      if (over) return stop();
      while (!over) {
        const answer = await get<{ readonly preview: CloudPreview<T> | null }>("preview");
        if (over) return;
        if (!answer.ok) return fail(answer.error);
        const { preview } = answer.body;
        // Another window has cancelled it.
        if (preview === null) return fail({ code: "cancelled", text: "" });
        if (preview.at !== null) {
          if (preview.error) return fail(preview.error);
          const projects = await get<CloudProjects>("projects");
          if (over) return;
          if (!projects.ok) return fail(projects.error);
          setResult({ preview, projects: projects.body, error: null });
          return;
        }
        await pause();
      }
    };
    // Only the look itself: a run that waits to be continued is forgotten by the same order.
    const stop = async () => {
      const now = await get<CloudSyncState>("state");
      if (now.ok && now.body.running?.kind.startsWith("preview")) await post("cancel");
    };
    void look();
    return () => {
      over = true;
      void stop();
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- `round` begins it again
  }, [wanted, round, kind, get, post]);

  return {
    ...result,
    again: () => {
      setResult({ preview: null, projects: null, error: null });
      setRound((count) => count + 1);
    },
  };
}
