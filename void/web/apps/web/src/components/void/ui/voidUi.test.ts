import { describe, expect, it } from "vite-plus/test";

import {
  VOID_MOTION,
  voidIconClass,
  voidNoticeVariant,
  voidStatusDotClass,
  voidStatusTextClass,
} from "./voidUi";

describe("Void Code building blocks", () => {
  it("draws a symbol grey while off and gold while on, never as a box", () => {
    expect(voidIconClass(false)).toBe("text-muted-foreground");
    expect(voidIconClass(true)).toBe("text-void-gold-foreground");
    for (const on of [true, false]) expect(voidIconClass(on)).not.toMatch(/\b(bg|border|ring)-/);
  });

  it("keeps a state quiet unless the user has to act", () => {
    expect(voidStatusDotClass("quiet")).toBe("bg-muted-foreground/50");
    expect(voidStatusTextClass("quiet")).toBe("text-muted-foreground");
    expect(voidStatusDotClass("needs-you")).toBe("bg-warning");
    expect(voidStatusTextClass("needs-you")).toBe("text-foreground");
  });

  it("gives only a notice that needs the user the warning look", () => {
    expect(voidNoticeVariant("needs-you")).toBe("warning");
    expect(voidNoticeVariant("quiet")).toBe("default");
  });

  it("keeps motion short and off for reduced motion", () => {
    expect(VOID_MOTION).toContain("motion-reduce:transition-none");
    expect(VOID_MOTION).toMatch(/duration-(75|100|150|200)\b/);
  });
});
