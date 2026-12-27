// Void Code: where the window finds Void Code's local services on this computer (void/extensions/ports.mjs).
// Every normal start uses 24860-24864. A copy of the app started for a test next to the user's own gets its own
// block, which its desktop app hands to the window as window.voidPorts (void/desktop/ports.cjs), so the test window
// never talks to the user's real app.

export type VoidService = "extensions" | "bar" | "computerUse" | "telegram" | "cloudSync";

const STANDARD: Readonly<Record<VoidService, number>> = {
  extensions: 24860,
  bar: 24861,
  computerUse: 24862,
  telegram: 24863,
  cloudSync: 24864,
};

const handedPorts = (): unknown => (globalThis as { voidPorts?: unknown }).voidPorts;

/** The port of one service: the test copy's, when its desktop app handed a block over. */
export function voidServicePort(service: VoidService, handed: unknown = handedPorts()): number {
  const port = (handed as Partial<Record<VoidService, unknown>> | null | undefined)?.[service];
  return typeof port === "number" && Number.isInteger(port) && port > 0 && port < 65536
    ? port
    : STANDARD[service];
}

export function voidServiceUrl(service: VoidService, handed: unknown = handedPorts()): string {
  return `http://127.0.0.1:${voidServicePort(service, handed)}`;
}
