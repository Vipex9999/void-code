// Void Code: the Token Optimizer's figures for the window, read from the extension's service on the bar port
// (void/features/token-optimizer/bridge.mjs). One reader for every part that shows them, however many composers
// are open: every 3 seconds while the window is in front, at once when it comes back, and Clawd's pictures once.
import { useSyncExternalStore } from "react";

import { isElectron } from "~/env";
import { voidServiceUrl } from "./voidPorts";
import type { BarStatus } from "./voidTokenBar";

export const POLL_MS = 3000;

export interface TokenStatusSnapshot {
  readonly status: BarStatus | null;
  /** Clawd's pictures by key (light-type-calm, icon-gauge, …); null until read. */
  readonly pictures: Readonly<Record<string, string>> | null;
  /** When the status was read: the clock the bar counts the cache down by. */
  readonly at: number;
}

let snapshot: TokenStatusSnapshot = { status: null, pictures: null, at: 0 };
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;
let picturesLoading = false;

/** Hands new figures to every part that shows them; a test hands in invented ones, as nothing is read outside the app. */
export function publish(next: Partial<TokenStatusSnapshot>) {
  snapshot = { ...snapshot, ...next };
  for (const listener of listeners) listener();
}

async function readJson(path: string): Promise<unknown> {
  const response = await fetch(`${voidServiceUrl("bar")}${path}`, { cache: "no-store" });
  return response.ok ? response.json() : null;
}

async function loadPictures() {
  if (picturesLoading || snapshot.pictures) return;
  picturesLoading = true;
  try {
    const pictures = await readJson("/clawd.json");
    if (pictures && typeof pictures === "object")
      publish({ pictures: pictures as Record<string, string> });
  } catch {
    // The service is not up yet; the next poll asks again.
  } finally {
    picturesLoading = false;
  }
}

async function poll() {
  if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
  try {
    const status = await readJson("/status");
    publish({
      status: status && typeof status === "object" ? (status as BarStatus) : null,
      at: Date.now(),
    });
  } catch {
    if (snapshot.status !== null) publish({ status: null, at: Date.now() });
  }
  if (snapshot.status && snapshot.status.enabled !== false) void loadPictures();
}

const onVisible = () => {
  if (document.visibilityState === "visible") void poll();
};

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1 && isElectron) {
    void poll();
    timer = setInterval(() => void poll(), POLL_MS);
    document.addEventListener("visibilitychange", onVisible);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && timer !== null) {
      clearInterval(timer);
      timer = null;
      document.removeEventListener("visibilitychange", onVisible);
    }
  };
}

/** The service's latest answer and Clawd's pictures; null status while the service is not reachable. */
export function useTokenStatus(): TokenStatusSnapshot {
  return useSyncExternalStore(
    subscribe,
    () => snapshot,
    () => snapshot,
  );
}

/** The model the composer's picker holds, for the start screen's figure and limits (V11). */
export interface PickedModel {
  readonly instanceId: string | null;
  readonly model: string | null;
}

let picked: PickedModel = { instanceId: null, model: null };
const pickedListeners = new Set<() => void>();

export function setPickedModel(next: PickedModel) {
  if (next.instanceId === picked.instanceId && next.model === picked.model) return;
  picked = next;
  for (const listener of pickedListeners) listener();
}

function subscribePicked(listener: () => void) {
  pickedListeners.add(listener);
  return () => {
    pickedListeners.delete(listener);
  };
}

export function usePickedModel(): PickedModel {
  return useSyncExternalStore(
    subscribePicked,
    () => picked,
    () => picked,
  );
}
