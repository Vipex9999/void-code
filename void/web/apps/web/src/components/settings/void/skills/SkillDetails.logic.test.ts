import { describe, expect, it } from "vite-plus/test";

import fixtures from "./fixtures/skills.json";
import { isChanged, readableText, readOnlyReason, sizeText } from "./SkillDetails.logic";
import type { Skill } from "./skills.logic";

const { markdown } = fixtures["GET /v1/skills/item?id=claude-own%3Abird-calls"];

describe("the text of a skill", () => {
  it("is shown without the lines meant for programs", () => {
    expect(readableText(markdown)).toBe(
      "# Bird calls\r\n\r\nAsk for the place and the season first.",
    );
    expect(readableText("\uFEFF---\nname: a\n---\nText\n\n---\n\nMore")).toBe(
      "Text\n\n---\n\nMore",
    );
    expect(readableText("---\n---\nText")).toBe("Text");
  });

  it("stays whole when there are no such lines, or they never end", () => {
    expect(readableText("# Title\n\n---\n\nText")).toBe("# Title\n\n---\n\nText");
    expect(readableText("---\nname: a\n\nText")).toBe("---\nname: a\n\nText");
  });

  it("is only changed when more than the line ends differ", () => {
    expect(isChanged(markdown.replaceAll("\r\n", "\n"), markdown)).toBe(false);
    expect(isChanged(`${markdown} `, markdown)).toBe(true);
  });
});

describe("a skill", () => {
  it("can be read only for a reason that is named", () => {
    const skill = { editable: false, link: false, source: "claude-own" } satisfies Partial<Skill>;
    expect(readOnlyReason({ ...skill, editable: true })).toBeNull();
    expect(readOnlyReason({ ...skill, source: "claude-cloud" })).toBe("cloud");
    expect(readOnlyReason({ ...skill, link: true })).toBe("link");
    expect(readOnlyReason(skill)).toBe("other");
    for (const entry of fixtures["GET /v1/skills"].skills as Skill[])
      expect(readOnlyReason(entry) === null).toBe(entry.editable);
  });

  it("says how large its files are", () => {
    expect(sizeText(146, "en")).toBe("146 byte");
    expect(sizeText(2254, "de")).toBe("2,3 kB");
    expect(sizeText(54_000, "en")).toBe("54 kB");
    expect(sizeText(3_200_000, "en")).toBe("3.2 MB");
  });
});
