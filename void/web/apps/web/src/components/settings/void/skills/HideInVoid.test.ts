import { describe, expect, it } from "vite-plus/test";

import { canHide, hiddenIds, withHidden } from "./HideInVoid";
import type { SkillSource } from "./skills.logic";

const skill = (source: SkillSource, name: string) => ({ id: `${source}:${name}`, name, source });
const cloudDocx = skill("claude-cloud", "docx");
const ownDocx = skill("claude-own", "docx");
const bread = skill("library", "Bread Baking");

describe("the list of hidden names", () => {
  it("keeps the names that are already there, in their order", () => {
    expect(withHidden(["other", "zebra"], [bread], true)).toEqual([
      "other",
      "zebra",
      "Bread Baking",
    ]);
    expect(withHidden(["other", "bread baking", "zebra"], [bread], false)).toEqual([
      "other",
      "zebra",
    ]);
  });

  it("hides one from claude.ai without the own one of the same name", () => {
    const names = withHidden([], [cloudDocx], true);
    expect(names).toEqual(["anthropic-skills:docx"]);
    expect([...hiddenIds(names, [cloudDocx, ownDocx])]).toEqual([cloudDocx.id]);
  });

  it("knows that a bare name also hides the one from claude.ai, and can show it again", () => {
    expect([...hiddenIds(["DOCX"], [cloudDocx, ownDocx])]).toEqual([cloudDocx.id, ownDocx.id]);
    expect(withHidden(["DOCX", "anthropic-skills:docx"], [cloudDocx], false)).toEqual([]);
    expect(withHidden(["docx", "anthropic-skills:docx"], [ownDocx], false)).toEqual([
      "anthropic-skills:docx",
    ]);
  });

  it("is the same list when nothing changes, so nothing is saved", () => {
    const names = ["bread baking"];
    expect(withHidden(names, [bread], true)).toBe(names);
    expect(withHidden(names, [cloudDocx], false)).toBe(names);
  });

  it("adds a name once for several skills, and leaves out programs it has no say over", () => {
    const codex = skill("codex", "docx");
    const gemini = skill("gemini-cli", "sheet-music");
    expect(withHidden([], [ownDocx, codex, gemini], true)).toEqual(["docx"]);
    expect(canHide(gemini)).toBe(false);
    expect(hiddenIds(["sheet-music"], [gemini]).size).toBe(0);
  });
});
