// Void Code: the page About Void Code (Z6). The extension host (void/extensions/void-settings.mjs) knows which
// version this is, which T3 Code it is based on and Void Code's own settings, today one: whether T3 Code's
// pseudonymous usage data may be sent (Z5, off unless the user turns it on).
import { voidServiceUrl } from "../../void/voidPorts";

export interface VoidAbout {
  /** This version of Void Code, e.g. 0.1.16-void.7; null when the app carries no version file. */
  readonly version: string | null;
  /** The T3 Code it is based on, e.g. 0.1.16. */
  readonly upstream: string | null;
  /** Usage data to T3 Code: what the user chose. It takes effect at the next start. */
  readonly telemetry: boolean;
}

export const VOID_REPO_URL = "https://github.com/Vipex9999/void-code";

const aboutUrl = () => `${voidServiceUrl("extensions")}/v1/about`;
const settingsUrl = () => `${voidServiceUrl("extensions")}/v1/settings`;

const textOrNull = (value: unknown): string | null =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : null;

/** The host's answer; anything unexpected reads as unknown, and usage data as off. */
export function parseAbout(value: unknown): VoidAbout | null {
  if (typeof value !== "object" || value === null) return null;
  const raw = value as { ok?: unknown; version?: unknown; upstream?: unknown; telemetry?: unknown };
  if (raw.ok !== true) return null;
  return {
    version: textOrNull(raw.version),
    upstream: textOrNull(raw.upstream)?.replace(/^v/u, "") ?? null,
    telemetry: raw.telemetry === true,
  };
}

export async function fetchAbout(): Promise<VoidAbout | null> {
  const response = await fetch(aboutUrl(), { cache: "no-store" });
  if (!response.ok) return null;
  return parseAbout(await response.json());
}

/** Saves the choice; true when the host took it. */
export async function saveTelemetry(telemetry: boolean): Promise<boolean> {
  // text/plain keeps the request "simple", so the window sends it without a CORS preflight.
  const response = await fetch(settingsUrl(), {
    method: "POST",
    cache: "no-store",
    headers: { "Content-Type": "text/plain" },
    body: JSON.stringify({ telemetry }),
  });
  if (!response.ok) return false;
  const answer = (await response.json()) as { ok?: unknown; telemetry?: unknown };
  return answer.ok === true && answer.telemetry === telemetry;
}
