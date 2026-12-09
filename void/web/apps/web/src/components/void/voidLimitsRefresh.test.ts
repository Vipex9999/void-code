import { describe, expect, it } from "vite-plus/test";

import {
  LIMITS_REFRESH_GAP_MS,
  limitsRefreshInstance,
  makeLimitsRefreshGate,
  VOID_REFRESH_LIMITS_EVENT,
} from "./voidLimitsRefresh";

const ask = (detail: unknown) => new CustomEvent(VOID_REFRESH_LIMITS_EVENT, { detail });

describe("limitsRefreshInstance", () => {
  it("reads the provider instance the bar names", () => {
    expect(limitsRefreshInstance(ask({ instance: "claudeAgent" }))).toBe("claudeAgent");
    expect(limitsRefreshInstance(ask({ instance: "antigravity_work" }))).toBe("antigravity_work");
  });

  it("ignores anything else", () => {
    expect(limitsRefreshInstance(ask(null))).toBeNull();
    expect(limitsRefreshInstance(ask("claudeAgent"))).toBeNull();
    expect(limitsRefreshInstance(ask({ instance: 7 }))).toBeNull();
    expect(limitsRefreshInstance(ask({ instance: "" }))).toBeNull();
    expect(limitsRefreshInstance(ask({ instance: "../etc" }))).toBeNull();
    expect(limitsRefreshInstance(new Event(VOID_REFRESH_LIMITS_EVENT))).toBeNull();
  });
});

describe("makeLimitsRefreshGate", () => {
  it("lets one ask per provider through per gap", () => {
    const gate = makeLimitsRefreshGate();
    expect(gate("claudeAgent", 0)).toBe(true);
    expect(gate("claudeAgent", 3_000)).toBe(false);
    expect(gate("codex", 3_000)).toBe(true);
    expect(gate("claudeAgent", LIMITS_REFRESH_GAP_MS - 1)).toBe(false);
    expect(gate("claudeAgent", LIMITS_REFRESH_GAP_MS)).toBe(true);
  });
});
