import { describe, expect, it } from "vite-plus/test";

import {
  blockingCheck,
  canRunSetup,
  checkAction,
  extensionPagePath,
  extensionStatus,
  hostText,
  rowActions,
  switchState,
  type ExtensionCheck,
  type ExtensionView,
} from "./extensions.logic";

const check = (over: Partial<ExtensionCheck>): ExtensionCheck => ({
  id: "python",
  title: { en: "Python" },
  required: true,
  state: "ok",
  ...over,
});

const extension = (over: Partial<ExtensionView>): ExtensionView => ({
  id: "token-optimizer",
  name: "Token Optimizer",
  description: { en: "A bar", de: "Eine Leiste" },
  author: null,
  license: null,
  homepage: null,
  version: "5.13.78",
  enabled: false,
  ready: true,
  loadError: null,
  checkedAt: 1,
  checks: [],
  actions: [
    {
      id: "install-python",
      label: { en: "Install Python" },
      kind: "primary",
      confirm: null,
      placement: "check",
    },
    {
      id: "open-dashboard",
      label: { en: "Open dashboard" },
      kind: "secondary",
      confirm: null,
      placement: "row",
    },
  ],
  operation: null,
  ...over,
});

describe("hostText", () => {
  it("reads German for German and English otherwise", () => {
    expect(hostText({ en: "Ready", de: "Bereit" }, "de")).toBe("Bereit");
    expect(hostText({ en: "Ready", de: "Bereit" }, "de-AT")).toBe("Bereit");
    expect(hostText({ en: "Ready", de: "Bereit" }, "fr")).toBe("Ready");
    expect(hostText({ en: "Ready" }, "de")).toBe("Ready");
    expect(hostText(null, "de")).toBe("");
  });
});

describe("extensionStatus", () => {
  it("names the first required check that is missing; optional and skipped ones never block", () => {
    const python = check({ state: "missing", action: "install-python" });
    const view = extension({
      ready: false,
      checks: [
        check({ id: "selftest", required: false, state: "warning" }),
        check({ id: "plugin", state: "skipped" }),
        python,
      ],
    });
    expect(blockingCheck(view)).toBe(python);
    expect(extensionStatus(view)).toEqual({ kind: "setup", check: python });
  });

  it("reports a running step, then a failed one while the extension is not ready", () => {
    const running = extension({
      operation: {
        action: "setup",
        phase: "running",
        message: { en: "Installing" },
        step: "install-python",
        log: [],
        startedAt: 1,
        finishedAt: null,
      },
    });
    expect(extensionStatus(running)).toEqual({ kind: "working", detail: { en: "Installing" } });
    const failed = extension({
      ready: false,
      checks: [check({ state: "missing" })],
      operation: {
        action: "setup",
        phase: "failed",
        message: { en: "No winget" },
        step: null,
        log: [],
        startedAt: 1,
        finishedAt: 2,
      },
    });
    expect(extensionStatus(failed)).toEqual({ kind: "failed", detail: { en: "No winget" } });
  });

  it("is ready when every required check is in place, with a warning for a check that needs a look", () => {
    expect(extensionStatus(extension({ checks: [check({})] }))).toEqual({ kind: "ready" });
    const warning = check({ id: "selftest", required: false, state: "warning" });
    expect(extensionStatus(extension({ checks: [check({}), warning] }))).toEqual({
      kind: "warning",
      check: warning,
    });
  });

  it("an extension that failed to load says so first", () => {
    expect(extensionStatus(extension({ loadError: "boom" }))).toEqual({
      kind: "unavailable",
      detail: "boom",
    });
  });
});

describe("actions", () => {
  it("offers a check's step only while the check is not in place", () => {
    const view = extension({ checks: [] });
    expect(checkAction(view, check({ state: "missing", action: "install-python" }))?.id).toBe(
      "install-python",
    );
    expect(checkAction(view, check({ state: "ok", action: "install-python" }))).toBeNull();
    expect(checkAction(view, check({ state: "missing", action: "unknown" }))).toBeNull();
  });

  it("lists row buttons apart from setup steps, and knows when setup has something to do", () => {
    expect(rowActions(extension({})).map((action) => action.id)).toEqual(["open-dashboard"]);
    expect(
      canRunSetup(extension({ checks: [check({ state: "missing", action: "install-python" })] })),
    ).toBe(true);
    expect(canRunSetup(extension({ checks: [check({ state: "missing" })] }))).toBe(false);
  });
});

describe("extensionPagePath", () => {
  it("each extension of Void Code has its page; others have none", () => {
    expect(extensionPagePath("computer-use")).toBe("/settings/computer-use");
    expect(extensionPagePath("telegram")).toBe("/settings/telegram");
    expect(extensionPagePath("token-optimizer")).toBe("/settings/token-optimizer");
    expect(extensionPagePath("someone-elses")).toBe(null);
    expect(extensionPagePath("constructor")).toBe(null);
  });
});

describe("switchState", () => {
  const missing = check({ state: "missing" });
  const running = {
    action: "setup",
    phase: "running",
    message: null,
    step: null,
    log: [],
    startedAt: 1,
    finishedAt: null,
  } as const;
  const failed = { ...running, phase: "failed", finishedAt: 2 } as const;
  const on = (parts: Partial<ExtensionView> = {}) => extension({ enabled: true, ...parts });

  it("says nothing of what is off, whatever it lacks", () => {
    expect(switchState(extension({ enabled: false }))).toBe("off");
    expect(switchState(extension({ enabled: false, ready: false, checks: [missing] }))).toBe("off");
    expect(switchState(extension({ enabled: false, loadError: "broken" }))).toBe("off");
    expect(switchState(extension({ enabled: false, operation: running }), "on")).toBe("off");
  });

  it("is on while it works, a mere hint included", () => {
    expect(switchState(on({ checks: [check({ state: "ok" })] }))).toBe("on");
    expect(switchState(on({ checks: [check({ state: "warning", required: false })] }))).toBe("on");
    expect(switchState(on({ checks: [check({ state: "missing", required: false })] }))).toBe("on");
    // A step that failed although everything is in place: the feature still works.
    expect(switchState(on({ operation: failed }))).toBe("on");
  });

  it("needs the user when it is on and cannot work", () => {
    expect(switchState(on({ ready: false, checks: [missing] }))).toBe("needs-you");
    expect(switchState(on({ ready: false, checks: [check({ state: "error" })] }))).toBe(
      "needs-you",
    );
    expect(switchState(on({ ready: false, operation: failed }))).toBe("needs-you");
    expect(switchState(on({ loadError: "broken" }))).toBe("needs-you");
  });

  it("keeps the state from before while a setup runs", () => {
    const setup = on({ ready: false, checks: [missing], operation: running });
    expect(switchState(setup, "needs-you")).toBe("needs-you");
    expect(switchState(setup, "on")).toBe("on");
    // Switched on just now: that is no trouble yet.
    expect(switchState(setup, "off")).toBe("on");
    expect(switchState(setup)).toBe("on");
  });
});
