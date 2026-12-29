import { describe, expect, it } from "vite-plus/test";

import { diffLines, orderedChanges, versionDates } from "./update.logic";

describe("what a newer version changes", () => {
  it("shows the lines that differ, and none of what is the same further away", () => {
    const before = ["one", "two", "three", "four", "five", "six", "seven", "eight"];
    const after = before.with(1, "TWO").with(7, "EIGHT");
    expect(diffLines(before.join("\n"), after.join("\n"))).toEqual({
      lines: [
        { kind: "same", text: "one" },
        { kind: "removed", text: "two" },
        { kind: "added", text: "TWO" },
        { kind: "same", text: "three" },
        { kind: "gap", text: "" },
        { kind: "same", text: "seven" },
        { kind: "removed", text: "eight" },
        { kind: "added", text: "EIGHT" },
      ],
      more: 0,
    });
  });

  it("does not take another kind of line end for a change", () => {
    expect(diffLines("one\r\ntwo\r\n", "one\ntwo\n")?.lines).toEqual([]);
  });

  it("shows the beginning of a long one and says how much is left", () => {
    const long = Array.from({ length: 1000 }, (_, at) => `line ${at}`).join("\n");
    const { lines, more } = diffLines("", long)!;
    expect([lines.length, more]).toEqual([300, 700]);
  });

  it("puts new scripts first", () => {
    const files = [
      { path: "a.md", was: "a.md", kind: "removed" },
      { path: "B.md", was: "b.md", kind: "renamed" },
      { path: "SKILL.md", was: "SKILL.md", kind: "changed" },
      { path: "c.md", was: null, kind: "added" },
      { path: "z.py", was: null, kind: "added" },
    ] as const;
    expect(orderedChanges({ files, scripts: ["z.py"] }).map(({ path }) => path)).toEqual([
      "z.py",
      "SKILL.md",
      "c.md",
      "B.md",
      "a.md",
    ]);
  });

  it("says the year once", () => {
    const day = (text: string) => new Date(`${text}T12:00:00`).getTime();
    expect(versionDates(day("2026-11-06"), day("2026-11-14"), "de")).toEqual({
      from: "6. November",
      to: "14. November 2026",
    });
    expect(versionDates(day("2025-11-06"), day("2026-11-14"), "de").from).toBe("6. November 2025");
    expect(versionDates(null, day("2026-11-14"), "de").from).toBeNull();
  });
});
