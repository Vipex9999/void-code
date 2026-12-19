import { describe, expect, it } from "vite-plus/test";

import { parseAbout } from "./voidAbout";

describe("parseAbout", () => {
  it("reads version, the T3 Code it is based on and the usage data choice", () => {
    expect(
      parseAbout({ ok: true, version: "0.1.16-void.7", upstream: "v0.1.16", telemetry: true }),
    ).toEqual({ version: "0.1.16-void.7", upstream: "0.1.16", telemetry: true });
  });

  it("reads usage data as off unless it is exactly on", () => {
    expect(parseAbout({ ok: true, version: "0.1.16-void.7", telemetry: "yes" })).toEqual({
      version: "0.1.16-void.7",
      upstream: null,
      telemetry: false,
    });
  });

  it("knows nothing from a broken answer", () => {
    expect(parseAbout(null)).toBeNull();
    expect(parseAbout({ ok: false })).toBeNull();
    expect(parseAbout({ ok: true, version: " ", upstream: 3 })).toEqual({
      version: null,
      upstream: null,
      telemetry: false,
    });
  });
});
