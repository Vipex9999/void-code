// Void Code: Computer Use asks for all apps of a request with one MCP elicitation whose last line carries what the
// card shows (written by void/features/computer-use/mcp.mjs). Other clients show the sentences above that line.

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
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(line.slice(VOID_COMPUTER_CARD_PREFIX.length)) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object" || raw.v !== 1 || raw.kind !== "access") return null;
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

const SERVICE = "http://127.0.0.1:24862";

/** Where Void Code's window loads an app icon from (the Computer Use service on this computer). */
export function voidComputerIconUrl(target: string): string {
  return `${SERVICE}/v1/icon?target=${encodeURIComponent(target)}`;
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
    const response = await fetch(`${SERVICE}/v1/selection`, {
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
