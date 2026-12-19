import { describe, expect, it } from "vite-plus/test";

import { parseAbout } from "./voidAbout";

describe("parseAbout", () => {
  it("reads the version and the T3 Code it builds on", () => {
    expect(parseAbout({ ok: true, version: "0.1.16-void.7", upstream: "v0.1.16" })).toEqual({
      version: "0.1.16-void.7",
      upstream: "0.1.16",
    });
  });

  it("knows nothing from a broken answer", () => {
    expect(parseAbout(null)).toBeNull();
    expect(parseAbout({ ok: false })).toBeNull();
    expect(parseAbout({ ok: true, version: " ", upstream: 3 })).toEqual({
      version: null,
      upstream: null,
    });
  });
});
