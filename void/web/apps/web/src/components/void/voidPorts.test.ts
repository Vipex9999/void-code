import { describe, expect, it } from "vite-plus/test";

import { voidServicePort, voidServiceUrl } from "./voidPorts";

describe("voidPorts", () => {
  it("uses the standard ports on a normal start", () => {
    expect(voidServiceUrl("extensions", undefined)).toBe("http://127.0.0.1:24860");
    expect(voidServicePort("bar", undefined)).toBe(24861);
    expect(voidServicePort("computerUse", null)).toBe(24862);
    expect(voidServicePort("telegram", undefined)).toBe(24863);
    expect(voidServicePort("cloudSync", undefined)).toBe(24864);
  });

  it("uses the block a test copy of the app hands to its window", () => {
    const handed = {
      base: 34860,
      extensions: 34860,
      bar: 34861,
      computerUse: 34862,
      cloudSync: 34864,
    };
    expect(voidServiceUrl("extensions", handed)).toBe("http://127.0.0.1:34860");
    expect(voidServicePort("bar", handed)).toBe(34861);
    expect(voidServicePort("computerUse", handed)).toBe(34862);
    expect(voidServicePort("cloudSync", handed)).toBe(34864);
  });

  it("ignores ports that are not ports", () => {
    expect(voidServicePort("bar", { bar: "34861" })).toBe(24861);
    expect(voidServicePort("bar", { bar: 70000 })).toBe(24861);
    expect(voidServicePort("bar", { bar: 1.5 })).toBe(24861);
  });
});
