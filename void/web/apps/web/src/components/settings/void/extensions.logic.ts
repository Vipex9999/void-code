// Void Code: what Settings → Extensions shows, from what the extension host (void/extensions/host.mjs) reports.
// Pure functions; the page and the setup dialog only render their results.

/** Texts from the extension host come in English and German; other languages read the English. */
export interface HostText {
  readonly en: string;
  readonly de?: string;
}

export type ExtensionCheckState = "ok" | "missing" | "warning" | "error" | "skipped";

export interface ExtensionCheck {
  readonly id: string;
  readonly icon?: string;
  readonly title: HostText;
  readonly description?: HostText;
  readonly required: boolean;
  readonly state: ExtensionCheckState;
  readonly detail?: HostText;
  readonly notes?: readonly string[];
  /** Paths, programs and services behind the step: shown only under "Show technical details". */
  readonly tech?: HostText;
  readonly action?: string | null;
}

export interface ExtensionAction {
  readonly id: string;
  readonly label: HostText;
  /** A row action's row title and description; the button shows the label. */
  readonly title?: HostText | null;
  readonly description?: HostText | null;
  readonly kind: "primary" | "secondary" | "danger";
  readonly confirm: HostText | null;
  /** "check": offered next to the check it fixes; "row": a button in the extension's settings. */
  readonly placement: "check" | "row";
}

export interface ExtensionOperation {
  readonly action: string;
  readonly phase: "running" | "done" | "failed";
  readonly message: HostText | null;
  readonly step: string | null;
  readonly log: readonly string[];
  readonly startedAt: number;
  readonly finishedAt: number | null;
}

/** An on/off setting of an extension (e.g. Computer Use's "Keep the chat in view"). */
export interface ExtensionOption {
  readonly id: string;
  readonly label: HostText;
  readonly description: HostText | null;
  readonly value: boolean;
}

export interface ExtensionView {
  readonly id: string;
  /** Made for Void Code and part of it: no separate source or author to show. Older hosts leave it out. */
  readonly builtIn?: boolean;
  /** Older hosts leave it out. */
  readonly options?: readonly ExtensionOption[];
  /** Its own settings panel in the window (feature.json "panel", e.g. "telegram"). Older hosts leave it out. */
  readonly panel?: string | null;
  /** One sentence on what it is for, for the overview (feature.json "summary"). Older hosts leave it out. */
  readonly summary?: HostText | null;
  /** A Lucide symbol name (feature.json "icon"). Older hosts leave it out. */
  readonly icon?: string | null;
  readonly name: string;
  readonly description: HostText;
  readonly author: { readonly name: string; readonly url?: string } | null;
  readonly license: { readonly name: string; readonly url?: string } | null;
  readonly homepage: string | null;
  readonly version: string | null;
  readonly enabled: boolean;
  readonly ready: boolean;
  readonly loadError: string | null;
  readonly checkedAt: number | null;
  /** The host is renewing the checks in the background; the page asks again soon. Older hosts leave it out. */
  readonly checking?: boolean;
  readonly checks: readonly ExtensionCheck[];
  readonly actions: readonly ExtensionAction[];
  readonly operation: ExtensionOperation | null;
}

export function hostText(text: HostText | null | undefined, locale: string): string {
  if (!text) return "";
  return locale.toLowerCase().startsWith("de") ? (text.de ?? text.en) : text.en;
}

export const extensionBusy = (extension: ExtensionView) => extension.operation?.phase === "running";

/** The check that keeps the extension from running, if any: the first required one not in place. */
export function blockingCheck(extension: ExtensionView): ExtensionCheck | null {
  return (
    extension.checks.find(
      (check) => check.required && check.state !== "ok" && check.state !== "skipped",
    ) ?? null
  );
}

export type ExtensionStatus =
  | { readonly kind: "unavailable"; readonly detail: string }
  | { readonly kind: "working"; readonly detail: HostText | null }
  | { readonly kind: "failed"; readonly detail: HostText | null }
  | { readonly kind: "setup"; readonly check: ExtensionCheck }
  | { readonly kind: "warning"; readonly check: ExtensionCheck }
  | { readonly kind: "ready" };

/** One line for the settings row: what the extension needs, or that it is fine. */
export function extensionStatus(extension: ExtensionView): ExtensionStatus {
  if (extension.loadError) return { kind: "unavailable", detail: extension.loadError };
  if (extensionBusy(extension))
    return { kind: "working", detail: extension.operation?.message ?? null };
  if (extension.operation?.phase === "failed" && !extension.ready)
    return { kind: "failed", detail: extension.operation.message };
  const blocking = blockingCheck(extension);
  if (blocking) return { kind: "setup", check: blocking };
  const warning = extension.checks.find((check) => check.state === "warning");
  if (warning) return { kind: "warning", check: warning };
  return { kind: "ready" };
}

/** The steps the setup dialog offers next to a check: only those the host lists for it. */
export function checkAction(
  extension: ExtensionView,
  check: ExtensionCheck,
): ExtensionAction | null {
  if (!check.action || check.state === "ok" || check.state === "skipped") return null;
  return extension.actions.find((action) => action.id === check.action) ?? null;
}

export const rowActions = (extension: ExtensionView) =>
  extension.actions.filter((action) => action.placement === "row");

/** True while the host still has to fix something the setup step can fix. */
export function canRunSetup(extension: ExtensionView): boolean {
  return extension.checks.some((check) => checkAction(extension, check) !== null);
}

/**
 * V7: the extensions with a page of their own in the settings group "Void Code", by id. The pages are always there;
 * the overview opens them. Another extension keeps its row on the overview only.
 */
export const EXTENSION_PAGES = {
  "computer-use": "/settings/computer-use",
  telegram: "/settings/telegram",
  "token-optimizer": "/settings/token-optimizer",
} as const;

export type ExtensionPageId = keyof typeof EXTENSION_PAGES;
export type ExtensionPagePath = (typeof EXTENSION_PAGES)[ExtensionPageId];

export function extensionPagePath(id: string): ExtensionPagePath | null {
  return Object.hasOwn(EXTENSION_PAGES, id) ? EXTENSION_PAGES[id as ExtensionPageId] : null;
}

/** What an overview row says under the name (I3): nothing while everything is in place, else what is missing. */
export function overviewNeed(
  extension: ExtensionView,
): Exclude<ExtensionStatus, { kind: "ready" }> | null {
  const status = extensionStatus(extension);
  return status.kind === "ready" ? null : status;
}
