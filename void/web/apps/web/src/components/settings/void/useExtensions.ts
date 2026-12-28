// Void Code: talks to the extension host, a local service of the Void Code server on this computer
// (void/extensions/host.mjs). It answers only on 127.0.0.1, so only the desktop app can manage extensions.
//
// The settings menu, its tabs and the page all show what the host says. They share one answer and one clock, so the
// host is asked once, and a switch shows everywhere at the same time.
import { useEffect, useSyncExternalStore } from "react";

import { voidServiceUrl } from "../../void/voidPorts";
import {
  extensionBusy,
  switchState,
  type ExtensionView,
  type SwitchState,
} from "./extensions.logic";

export const extensionHostUrl = () => `${voidServiceUrl("extensions")}/v1/extensions`;
const POLL_IDLE_MS = 15_000;
const POLL_BUSY_MS = 700;

interface HostAnswer {
  readonly ok: boolean;
  readonly error?: string;
  readonly extension?: ExtensionView;
  readonly extensions?: readonly ExtensionView[];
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

export type ExtensionSwitches = ReadonlyMap<string, SwitchState>;

interface Shared {
  readonly extensions: readonly ExtensionView[] | null;
  readonly unreachable: boolean;
  readonly switches: ExtensionSwitches;
}

// Kept while the app runs: opening the settings again shows the last answer at once, and the host's follows in a moment.
let shared: Shared = { extensions: null, unreachable: false, switches: new Map() };
const listeners = new Set<() => void>();
const getShared = () => shared;
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

// Questions are numbered: an answer that comes after a newer one is out of date and must not turn a switch back.
let asked = 0;
let shown = 0;

function show(turn: number, extensions: readonly ExtensionView[] | null) {
  if (turn < shown) return;
  shown = turn;
  // Without an answer the last extensions stay, for the page to come back to.
  shared =
    extensions === null
      ? { ...shared, unreachable: true }
      : {
          extensions,
          unreachable: false,
          switches: new Map(
            // One that is not there on this system has no switch, so nothing says "off" about it.
            extensions
              .filter((extension) => !extension.unsupported)
              .map((extension) => [
                extension.id,
                switchState(extension, shared.switches.get(extension.id)),
              ]),
          ),
        };
  setClock();
  for (const listener of listeners) listener();
}

async function refresh(): Promise<void> {
  asked += 1;
  const turn = asked;
  const answer = await fetch(extensionHostUrl(), { cache: "no-store" })
    .then((response) => response.json() as Promise<HostAnswer>)
    .catch(() => null);
  show(turn, answer === null ? null : (answer.extensions ?? []));
}

async function send(path: string, body: unknown = null): Promise<HostAnswer> {
  let answer: HostAnswer;
  try {
    const response = await fetch(`${extensionHostUrl()}${path}`, {
      method: "POST",
      cache: "no-store",
      // text/plain keeps the request "simple", so the window sends it without a CORS preflight.
      headers: { "Content-Type": "text/plain" },
      ...(body === null ? {} : { body: JSON.stringify(body) }),
    });
    answer = (await response.json()) as HostAnswer;
  } catch {
    asked += 1;
    show(asked, null);
    return { ok: false, error: "unreachable" };
  }
  const next = answer.extension;
  if (next) {
    // Whatever was asked before this answer is older than it.
    asked += 1;
    show(
      asked,
      shared.extensions?.map((extension) => (extension.id === next.id ? next : extension)) ?? [
        next,
      ],
    );
  }
  return answer;
}

let watching = 0;
let clock: { readonly timer: number; readonly every: number } | null = null;

/** One clock while anyone watches: slow, and fast while a setup or a check runs. */
function setClock() {
  const busy = shared.extensions?.some(
    (extension) => extensionBusy(extension) || extension.checking === true,
  );
  const every = watching === 0 ? null : busy ? POLL_BUSY_MS : POLL_IDLE_MS;
  if (every === (clock?.every ?? null)) return;
  if (clock !== null) window.clearInterval(clock.timer);
  clock = every === null ? null : { every, timer: window.setInterval(() => void refresh(), every) };
}

const onFocus = () => void refresh();

function watch() {
  watching += 1;
  if (watching === 1) {
    window.addEventListener("focus", onFocus);
    void refresh();
  }
  setClock();
  return () => {
    watching -= 1;
    if (watching === 0) window.removeEventListener("focus", onFocus);
    setClock();
  };
}

function useShared(active: boolean): Shared {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls a local service outside React
  useEffect(() => (active ? watch() : undefined), [active]);
  return useSyncExternalStore(subscribe, getShared);
}

const ACTIONS = {
  refresh,
  check: (id) => send(`/${encodeURIComponent(id)}/check`),
  setEnabled: (id, enabled) => send(`/${encodeURIComponent(id)}/enabled`, { enabled }),
  runAction: (id, action) =>
    send(`/${encodeURIComponent(id)}/actions/${encodeURIComponent(action)}`),
  setOption: (id, option, value) =>
    send(`/${encodeURIComponent(id)}/options`, { id: option, value }),
} satisfies Omit<ExtensionsHandle, "extensions" | "unreachable">;

export function useExtensions(active: boolean): ExtensionsHandle {
  const { extensions, unreachable } = useShared(active);
  return { extensions, unreachable, ...ACTIONS };
}

const NO_SWITCHES: ExtensionSwitches = new Map();

/** Which extensions are on, by id; none while the host does not answer. */
export function useExtensionSwitches(active: boolean): ExtensionSwitches {
  const { switches, unreachable } = useShared(active);
  return active && !unreachable ? switches : NO_SWITCHES;
}
