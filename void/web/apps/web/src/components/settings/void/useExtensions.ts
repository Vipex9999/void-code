// Void Code: talks to the extension host, a local service of the Void Code server on this computer
// (void/extensions/host.mjs). It answers only on 127.0.0.1, so only the desktop app can manage extensions.
import { useEffect, useRef, useState } from "react";

import { useStableCallback } from "../../../hooks/useStableCallback";
import { voidServiceUrl } from "../../void/voidPorts";
import type { ExtensionView } from "./extensions.logic";

export const extensionHostUrl = () => `${voidServiceUrl("extensions")}/v1/extensions`;
const POLL_IDLE_MS = 15_000;
const POLL_BUSY_MS = 700;

interface HostAnswer {
  readonly ok: boolean;
  readonly error?: string;
  readonly extension?: ExtensionView;
  readonly extensions?: readonly ExtensionView[];
}

async function post(path: string, body: unknown): Promise<HostAnswer> {
  const response = await fetch(`${extensionHostUrl()}${path}`, {
    method: "POST",
    cache: "no-store",
    // text/plain keeps the request "simple", so the window sends it without a CORS preflight.
    headers: { "Content-Type": "text/plain" },
    ...(body === null ? {} : { body: JSON.stringify(body) }),
  });
  return (await response.json()) as HostAnswer;
}

export interface ExtensionsHandle {
  /** null until the first answer. */
  readonly extensions: readonly ExtensionView[] | null;
  /** The host did not answer: an older Void Code server, or not the desktop app. */
  readonly unreachable: boolean;
  readonly refresh: () => Promise<void>;
  readonly check: (id: string) => Promise<HostAnswer>;
  readonly setEnabled: (id: string, enabled: boolean) => Promise<HostAnswer>;
  readonly runAction: (id: string, action: string) => Promise<HostAnswer>;
  readonly setOption: (id: string, option: string, value: boolean) => Promise<HostAnswer>;
}

// The last answer, kept while the app runs: opening the page again shows it at once, and the host's answer
// follows in a moment.
let lastKnown: readonly ExtensionView[] | null = null;

export function useExtensions(active: boolean): ExtensionsHandle {
  const [extensions, setExtensions] = useState<readonly ExtensionView[] | null>(lastKnown);
  const [unreachable, setUnreachable] = useState(false);
  const busy =
    extensions?.some(
      (extension) => extension.operation?.phase === "running" || extension.checking === true,
    ) ?? false;
  const mounted = useRef(true);

  // Called from the polling effect, so it keeps one identity.
  const refresh = useStableCallback(async () => {
    try {
      const answer = await fetch(extensionHostUrl(), { cache: "no-store" }).then(
        (response) => response.json() as Promise<HostAnswer>,
      );
      if (!mounted.current) return;
      setExtensions(answer.extensions ?? []);
      setUnreachable(false);
    } catch {
      if (mounted.current) setUnreachable(true);
    }
  });

  const replace = (next: ExtensionView | undefined) => {
    if (!next || !mounted.current) return;
    setExtensions((current) =>
      current ? current.map((extension) => (extension.id === next.id ? next : extension)) : [next],
    );
  };

  const send = async (path: string, body: unknown = null): Promise<HostAnswer> => {
    try {
      const answer = await post(path, body);
      replace(answer.extension);
      return answer;
    } catch {
      if (mounted.current) setUnreachable(true);
      return { ok: false, error: "unreachable" };
    }
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls a local service outside React
  useEffect(() => {
    mounted.current = true;
    if (!active) return;
    void refresh();
    const timer = window.setInterval(() => void refresh(), busy ? POLL_BUSY_MS : POLL_IDLE_MS);
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, [active, busy, refresh]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the last answer for the next visit, outside React
  useEffect(() => {
    if (extensions) lastKnown = extensions;
  }, [extensions]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stops late answers after unmount
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );

  return {
    extensions,
    unreachable,
    refresh,
    check: (id) => send(`/${encodeURIComponent(id)}/check`),
    setEnabled: (id, enabled) => send(`/${encodeURIComponent(id)}/enabled`, { enabled }),
    runAction: (id, action) =>
      send(`/${encodeURIComponent(id)}/actions/${encodeURIComponent(action)}`),
    setOption: (id, option, value) =>
      send(`/${encodeURIComponent(id)}/options`, { id: option, value }),
  };
}
