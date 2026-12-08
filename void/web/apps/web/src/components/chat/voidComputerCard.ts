// Void Code: Computer Use asks for all apps of a request with one MCP elicitation whose last line carries what the
// card shows (written by void/features/computer-use/mcp.mjs). Other clients show the sentences above that line.
// Providers that do not pass elicitations on (Antigravity, the Gemini CLI) leave the card with the Computer Use
// service instead; the window of that thread fetches it from there and sends the answer back.

import { voidServiceUrl } from "../void/voidPorts";

export const VOID_COMPUTER_CARD_PREFIX = "[void-computer] ";

export type VoidComputerTier = "full" | "click" | "read";
export type VoidComputerRisk = "runs-anything" | "web";
export type VoidComputerExtra = "clipboardRead" | "clipboardWrite" | "systemKeys";

export interface VoidComputerApp {
  readonly app: string;
  readonly tier: VoidComputerTier;
  readonly risk: VoidComputerRisk | null;
  /** A program file or "shell:AppsFolder\<id>", for the icon. */
  readonly icon: string | null;
  /** The program file, shown under a warning. */
  readonly path: string | null;
}

export interface VoidComputerCard {
  /** Names this request towards the Computer Use service, which takes the ticks of the card. */
  readonly id: string;
  readonly apps: readonly VoidComputerApp[];
  readonly extras: readonly VoidComputerExtra[];
  readonly reason: string;
}

const TIERS = new Set(["full", "click", "read"]);
const RISKS = new Set(["runs-anything", "web"]);
const EXTRAS = new Set(["clipboardRead", "clipboardWrite", "systemKeys"]);
const ID = /^[A-Za-z0-9-]{16,64}$/;
const text = (value: unknown) => (typeof value === "string" ? value : null);

function parseApp(value: unknown): VoidComputerApp | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const app = text(raw.app);
  if (!app || !TIERS.has(String(raw.tier))) return null;
  return {
    app,
    tier: raw.tier as VoidComputerTier,
    risk: RISKS.has(String(raw.risk)) ? (raw.risk as VoidComputerRisk) : null,
    icon: text(raw.icon),
    path: text(raw.path),
  };
}

/** The card in an approval's text, or null when the text is not one of ours. */
export function parseVoidComputerCard(detail: string | undefined | null): VoidComputerCard | null {
  if (!detail) return null;
  const line = detail
    .split("\n")
    .map((part) => part.trim())
    .reverse()
    .find((part) => part.startsWith(VOID_COMPUTER_CARD_PREFIX));
  if (!line) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(line.slice(VOID_COMPUTER_CARD_PREFIX.length));
  } catch {
    return null;
  }
  return parseVoidComputerCardObject(raw);
}

/** A card as the Computer Use service or the card line holds it, or null when it is not one of ours. */
export function parseVoidComputerCardObject(value: unknown): VoidComputerCard | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  if (raw.v !== 1 || raw.kind !== "access") return null;
  const id = text(raw.id);
  if (!id || !ID.test(id)) return null;
  const apps = Array.isArray(raw.apps) ? raw.apps.map(parseApp) : [];
  const extras = Array.isArray(raw.extras) ? raw.extras.map(String) : [];
  // One broken entry means the line was not written by us: leave the request to T3 Code's own card.
  if (apps.some((app) => app === null) || extras.some((extra) => !EXTRAS.has(extra))) return null;
  if (apps.length === 0 && extras.length === 0) return null;
  return {
    id,
    apps: apps as VoidComputerApp[],
    extras: extras as VoidComputerExtra[],
    reason: text(raw.reason)?.trim() ?? "",
  };
}

/** The Computer Use service of this app (a test copy of the app has its own port, see voidPorts.ts). */
const service = () => voidServiceUrl("computerUse");

/** Where Void Code's window loads an app icon from (the Computer Use service on this computer). */
export function voidComputerIconUrl(target: string): string {
  return `${service()}/v1/icon?target=${encodeURIComponent(target)}`;
}

/** A card the Computer Use service keeps for a thread whose provider does not pass approval questions on. */
export interface VoidComputerWindowAsk {
  readonly id: string;
  readonly card: VoidComputerCard;
}

/** The answer of the service to "which cards does this thread wait on?"; broken entries are left out. */
export function parseVoidComputerAsks(value: unknown): VoidComputerWindowAsk[] {
  if (!value || typeof value !== "object") return [];
  const asks = (value as Record<string, unknown>).asks;
  if (!Array.isArray(asks)) return [];
  return asks.flatMap((entry: unknown) => {
    if (!entry || typeof entry !== "object") return [];
    const card = parseVoidComputerCardObject((entry as Record<string, unknown>).card);
    return card && card.id === (entry as Record<string, unknown>).id ? [{ id: card.id, card }] : [];
  });
}

export function voidComputerAsksUrl(threadId: string): string {
  return `${service()}/v1/asks?thread=${encodeURIComponent(threadId)}`;
}

/** The cards this thread waits on; null when the service is not there (not Windows, or switched off). */
export async function fetchVoidComputerAsks(
  threadId: string,
): Promise<VoidComputerWindowAsk[] | null> {
  try {
    const response = await fetch(voidComputerAsksUrl(threadId), { cache: "no-store" });
    if (!response.ok) return null;
    return parseVoidComputerAsks(await response.json());
  } catch {
    return null;
  }
}

/** Answers a card the service keeps: yes with the ticked apps and rights, or no. */
export async function answerVoidComputerAsk(
  id: string,
  accept: boolean,
  apps: readonly string[] = [],
  extras: readonly VoidComputerExtra[] = [],
): Promise<boolean> {
  try {
    const response = await fetch(`${service()}/v1/answer`, {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: JSON.stringify({ id, accept, apps, extras }),
      cache: "no-store",
    });
    return response.ok;
  } catch {
    return false;
  }
}

/**
 * Tells the Computer Use service which apps and rights the user ticked, before the card answers "accept". The
 * provider only passes on yes or no; the service grants nothing for an accepted request without these ticks.
 */
export async function sendVoidComputerSelection(
  id: string,
  apps: readonly string[],
  extras: readonly VoidComputerExtra[],
): Promise<boolean> {
  try {
    // Plain text keeps it a simple request: no preflight needed for the local service.
    const response = await fetch(`${service()}/v1/selection`, {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: JSON.stringify({ id, apps, extras }),
      cache: "no-store",
    });
    return response.ok;
  } catch {
    return false;
  }
}
