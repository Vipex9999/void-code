// Void Code: Computer Use asks for an app with an MCP elicitation whose last line carries what the card shows
// (written by void/features/computer-use/mcp.mjs). Other clients show the sentence above that line.

export const VOID_COMPUTER_CARD_PREFIX = "[void-computer] ";

export type VoidComputerTier = "full" | "click" | "read";

export interface VoidComputerCard {
  readonly kind: "app" | "clipboardRead" | "clipboardWrite" | "systemKeys";
  readonly app: string | null;
  readonly tier: VoidComputerTier | null;
  readonly risk: "runs-anything" | null;
  /** A program file or "shell:AppsFolder\<id>", for the icon. */
  readonly icon: string | null;
  /** The program file, shown under a warning. */
  readonly path: string | null;
  readonly reason: string;
}

const KINDS = new Set(["app", "clipboardRead", "clipboardWrite", "systemKeys"]);
const TIERS = new Set(["full", "click", "read"]);
const text = (value: unknown) => (typeof value === "string" ? value : null);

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
  if (!raw || typeof raw !== "object" || raw.v !== 1 || !KINDS.has(String(raw.kind))) return null;
  const kind = raw.kind as VoidComputerCard["kind"];
  const app = text(raw.app);
  const tier = TIERS.has(String(raw.tier)) ? (raw.tier as VoidComputerTier) : null;
  if (kind === "app" && (!app || !tier)) return null;
  return {
    kind,
    app,
    tier,
    risk: raw.risk === "runs-anything" ? "runs-anything" : null,
    icon: text(raw.icon),
    path: text(raw.path),
    reason: text(raw.reason)?.trim() ?? "",
  };
}

/** Where Void Code's window loads an app icon from (the Computer Use service on this computer). */
export function voidComputerIconUrl(target: string): string {
  return `http://127.0.0.1:24862/v1/icon?target=${encodeURIComponent(target)}`;
}
