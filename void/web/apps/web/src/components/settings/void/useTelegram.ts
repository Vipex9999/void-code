// Void Code: talks to the Telegram service, a local service of the Void Code server on this computer
// (void/features/telegram/service.mjs). Like the extension host it answers only on 127.0.0.1 and only Void Code's
// own window; GET never changes anything, POST bodies are JSON sent as text/plain so the window needs no preflight.
import { useEffect, useRef, useState } from "react";

import { useStableCallback } from "../../../hooks/useStableCallback";
import { voidServiceUrl } from "../../void/voidPorts";
import { telegramNeedsFastPoll, type TelegramState } from "./telegram.logic";

export const telegramServiceUrl = () => `${voidServiceUrl("telegram")}/v1/telegram`;
const POLL_IDLE_MS = 15_000;
// While pairing or connecting: the user is looking at a QR code and waits for "is that you?".
const POLL_FAST_MS = 1_000;

/** What a POST returned. `status` 0: the service did not answer at all. */
export interface TelegramAnswer {
  readonly status: number;
  readonly ok: boolean;
  readonly error: string | null;
  readonly body: Readonly<Record<string, unknown>>;
}

async function call(method: "GET" | "POST", path: string, body?: unknown): Promise<TelegramAnswer> {
  let response: Response;
  try {
    response = await fetch(`${telegramServiceUrl()}/${path}`, {
      method,
      cache: "no-store",
      ...(method === "POST"
        ? {
            // text/plain keeps the request "simple", so the window sends it without a CORS preflight.
            headers: { "Content-Type": "text/plain" },
            body: JSON.stringify(body ?? {}),
          }
        : {}),
    });
  } catch {
    return { status: 0, ok: false, error: "unreachable", body: {} };
  }
  // A refused request (403 for another origin) has no JSON body; it still counts as an answer.
  let parsed: Record<string, unknown> = {};
  try {
    const value: unknown = await response.json();
    if (value && typeof value === "object" && !Array.isArray(value))
      parsed = value as Record<string, unknown>;
  } catch {
    // keeps {}
  }
  const ok = response.ok && parsed.ok !== false;
  const error =
    typeof parsed.error === "string" ? parsed.error : ok ? null : `http_${response.status}`;
  return { status: response.status, ok, error, body: parsed };
}

export interface TelegramHandle {
  /** null until the first answer. */
  readonly state: TelegramState | null;
  /** The service did not answer: not Windows, the server is still starting, or an older Void Code. */
  readonly unreachable: boolean;
  /** This page got an answer of its own; until then `state` may be the one kept from an earlier visit. */
  readonly fresh: boolean;
  readonly refresh: () => Promise<void>;
  /** POST /v1/telegram/<path>; the state is asked for again right after. */
  readonly post: (path: string, body?: unknown) => Promise<TelegramAnswer>;
  readonly get: (path: string) => Promise<TelegramAnswer>;
}

// The last answer, kept while the app runs, so the panel shows it at once when the page opens again.
let lastKnown: TelegramState | null = null;

/** `boost`: ask every second regardless (the setup wizard is open). */
export function useTelegram(active: boolean, boost = false): TelegramHandle {
  const [state, setState] = useState<TelegramState | null>(lastKnown);
  const [unreachable, setUnreachable] = useState(false);
  const [fresh, setFresh] = useState(false);
  const fast = telegramNeedsFastPoll(state, boost);
  const mounted = useRef(true);

  // Called from the polling effect, so it keeps one identity.
  const refresh = useStableCallback(async () => {
    const answer = await call("GET", "state");
    if (!mounted.current) return;
    if (answer.status === 0 || !answer.ok) {
      setUnreachable(true);
      return;
    }
    const next = answer.body as unknown as TelegramState;
    lastKnown = next;
    setState(next);
    setUnreachable(false);
    setFresh(true);
  });

  const post = useStableCallback(async (path: string, body?: unknown) => {
    const answer = await call("POST", path, body);
    if (answer.status === 0 && mounted.current) setUnreachable(true);
    // Awaited, so a caller that shows a pending value until the answer sees the new state right after.
    await refresh();
    return answer;
  });

  const get = useStableCallback((path: string) => call("GET", path));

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
  }, [active, fast, refresh]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stops late answers after unmount
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );

  return { state, unreachable, fresh, refresh, post, get };
}

/** Copies a text the user asked for (a link, a name, the diagnostics); false when the window may not. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
