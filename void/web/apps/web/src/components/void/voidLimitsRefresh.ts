// Void Code: T3 Code re-reads limits only while its window is in front, so they stood still while agents worked
// in the background. The Token Optimizer bar sends VOID_REFRESH_LIMITS_EVENT when the limits it shows are old;
// VoidLimitsRefresh passes it to T3 Code's own limit refresh, the one its usage page uses.

export const VOID_REFRESH_LIMITS_EVENT = "void:refresh-limits";
/** Asks for one provider at most this often, about T3 Code's own pace while its window is in front. */
export const LIMITS_REFRESH_GAP_MS = 4 * 60_000;

// A provider instance id is a slug ("claudeAgent", "codex", "antigravity_work").
const INSTANCE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

/** The provider instance the bar asks for, or null for anything else. */
export function limitsRefreshInstance(event: Event): string | null {
  const detail: unknown = (event as CustomEvent<unknown>).detail;
  if (detail === null || typeof detail !== "object") return null;
  const instance = (detail as { readonly instance?: unknown }).instance;
  return typeof instance === "string" && INSTANCE_ID.test(instance) ? instance : null;
}

/** Lets one ask per provider through per gap; the bar repeats its ask with every poll while limits are old. */
export function makeLimitsRefreshGate(gapMs = LIMITS_REFRESH_GAP_MS) {
  const lastAsked = new Map<string, number>();
  return (instance: string, now: number): boolean => {
    const last = lastAsked.get(instance);
    if (last !== undefined && now - last < gapMs) return false;
    lastAsked.set(instance, now);
    return true;
  };
}
