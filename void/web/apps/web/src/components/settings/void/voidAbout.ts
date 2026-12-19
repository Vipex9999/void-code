// Void Code: the page About Void Code (Z6). The extension host (void/extensions/void-settings.mjs) knows which
// version this is and which T3 Code it builds on.
import { voidServiceUrl } from "../../void/voidPorts";

export interface VoidAbout {
  /** This version of Void Code, e.g. 0.1.16-void.7; null when the app carries no version file. */
  readonly version: string | null;
  /** The T3 Code it is based on, e.g. 0.1.16. */
  readonly upstream: string | null;
}

export const VOID_REPO_URL = "https://github.com/Vipex9999/void-code";

const aboutUrl = () => `${voidServiceUrl("extensions")}/v1/about`;

const textOrNull = (value: unknown): string | null =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : null;

/** The host's answer; anything unexpected reads as unknown. */
export function parseAbout(value: unknown): VoidAbout | null {
  if (typeof value !== "object" || value === null) return null;
  const raw = value as { ok?: unknown; version?: unknown; upstream?: unknown };
  if (raw.ok !== true) return null;
  return {
    version: textOrNull(raw.version),
    upstream: textOrNull(raw.upstream)?.replace(/^v/u, "") ?? null,
  };
}

export async function fetchAbout(): Promise<VoidAbout | null> {
  const response = await fetch(aboutUrl(), { cache: "no-store" });
  if (!response.ok) return null;
  return parseAbout(await response.json());
}
