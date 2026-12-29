// Void Code: "New in Void Code". The extension host (void/extensions/whats-new.mjs) knows what each version
// brings and what this user has seen; the window shows the rest once after an update.
import type { HostText } from "../settings/void/extensions.logic";
import { voidServiceUrl } from "./voidPorts";

export const whatsNewUrl = () => `${voidServiceUrl("extensions")}/v1/whats-new`;

export interface WhatsNewItem {
  readonly title: HostText;
  readonly text: HostText | null;
  /** An extension this point is about and that is new to this user: the window offers its switch. */
  readonly extension: string | null;
}

export interface WhatsNewEntry {
  readonly version: string;
  readonly items: readonly WhatsNewItem[];
}

function hostTextOf(value: unknown): HostText | null {
  if (typeof value !== "object" || value === null) return null;
  const { en, de } = value as { en?: unknown; de?: unknown };
  if (typeof en !== "string" || en.trim() === "") return null;
  return typeof de === "string" ? { en, de } : { en };
}

function itemOf(value: unknown): WhatsNewItem | null {
  if (typeof value !== "object" || value === null) return null;
  const raw = value as { title?: unknown; text?: unknown; extension?: unknown };
  const title = hostTextOf(raw.title);
  if (!title) return null;
  return {
    title,
    text: hostTextOf(raw.text),
    extension: typeof raw.extension === "string" && raw.extension !== "" ? raw.extension : null,
  };
}

/** The host's answer, newest version first; anything malformed is left out. */
export function parseWhatsNew(value: unknown): WhatsNewEntry[] {
  if (typeof value !== "object" || value === null) return [];
  const entries = (value as { entries?: unknown }).entries;
  if (!Array.isArray(entries)) return [];
  return entries.flatMap((entry: unknown) => {
    if (typeof entry !== "object" || entry === null) return [];
    const raw = entry as { version?: unknown; items?: unknown };
    if (typeof raw.version !== "string" || !Array.isArray(raw.items)) return [];
    const items = raw.items.map(itemOf).filter((item) => item !== null);
    return items.length > 0 ? [{ version: raw.version, items }] : [];
  });
}

/** Each extension the update is about, once, in the order the points name them. */
export function whatsNewExtensionIds(entries: readonly WhatsNewEntry[]): string[] {
  return [
    ...new Set(entries.flatMap((entry) => entry.items.flatMap((item) => item.extension ?? []))),
  ];
}

export async function fetchWhatsNew(): Promise<WhatsNewEntry[]> {
  const response = await fetch(whatsNewUrl(), { cache: "no-store" });
  if (!response.ok) return [];
  return parseWhatsNew(await response.json());
}

/** The current version's points again (page About Void Code), whatever this user has seen. */
export async function fetchCurrentWhatsNew(): Promise<WhatsNewEntry[]> {
  const response = await fetch(`${whatsNewUrl()}/current`, { cache: "no-store" });
  if (!response.ok) return [];
  return parseWhatsNew(await response.json());
}

/** Asks the window (VoidWhatsNew, mounted once in the app) to show the current points again. */
export const OPEN_WHATS_NEW_EVENT = "void:open-whats-new";

export function openWhatsNew(): void {
  window.dispatchEvent(new Event(OPEN_WHATS_NEW_EVENT));
}

export async function markWhatsNewSeen(): Promise<void> {
  // text/plain keeps the request "simple", so the window sends it without a CORS preflight.
  await fetch(`${whatsNewUrl()}/seen`, {
    method: "POST",
    cache: "no-store",
    headers: { "Content-Type": "text/plain" },
  });
}

/**
 * What the window does by itself after a start. "New" makes sense only to someone who knew the version before:
 * - "wait": the settings are not read yet, or T3 Code has not decided yet whether this is a first start.
 * - "first-start": the Welcome page of a first start is open. Nothing to show, and this version counts as seen.
 * - "ask": someone who has been here before, also from an older version or from T3 Code.
 */
export type WhatsNewTurn = "wait" | "first-start" | "ask";

export function whatsNewTurn(input: {
  readonly settingsReady: boolean;
  /** T3 Code's mark that the Welcome page is done; it also sets it for everyone who already has projects. */
  readonly onboardingCompletedAt: string | null;
  readonly onWelcomePage: boolean;
  /** Projects in the app. T3 Code may be unable to save its mark for a while, but these say the same. */
  readonly projectCount: number;
}): WhatsNewTurn {
  if (!input.settingsReady) return "wait";
  if (input.onboardingCompletedAt !== null) return "ask";
  if (input.onWelcomePage) return "first-start";
  return input.projectCount > 0 ? "ask" : "wait";
}

// Kept outside React: leaving the Welcome page mounts the window anew, and it must not ask then.
let firstStart = false;
const SEEN_RETRY_MS = 5_000;

export const isFirstStart = () => firstStart;

/** This start is someone's first: the version counts as seen, as soon as the local service answers. */
export function noteFirstStart(retryMs = SEEN_RETRY_MS): void {
  if (firstStart) return;
  firstStart = true;
  const mark = () => {
    markWhatsNewSeen().catch(() => window.setTimeout(mark, retryMs));
  };
  mark();
}
