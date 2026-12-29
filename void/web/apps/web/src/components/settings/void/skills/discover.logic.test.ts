import { describe, expect, it } from "vite-plus/test";

import {
  githubUrl,
  hereAs,
  looksLikeLink,
  markWords,
  missingCount,
  runsUnasked,
  scriptLanguage,
  wayOf,
} from "./discover.logic";
import type { Skill } from "./skills.logic";

const skill = (id: string, origin: Partial<NonNullable<Skill["origin"]>> | null = null): Skill => ({
  id,
  name: id.slice(id.indexOf(":") + 1),
  description: "",
  source: id.slice(0, id.indexOf(":")) as Skill["source"],
  on: true,
  shared: true,
  loaded: true,
  link: false,
  uses: 0,
  lastUsedAt: null,
  tokens: 1,
  sizeBytes: 1,
  editable: true,
  duplicateOf: null,
  origin: origin && {
    source: "list",
    repo: "makers/skills",
    path: "skills/pdf",
    date: 1,
    license: "MIT",
    by: "Makers",
    update: null,
    ...origin,
  },
});
const pdf = { repo: "makers/skills", path: "skills/pdf", name: "pdf" };

describe("whether a skill of the list is there already", () => {
  it("knows it by where it came from, also under another name", () => {
    expect(hereAs(pdf, [skill("library:pdf-2", {})])).toEqual({
      kind: "installed",
      id: "library:pdf-2",
    });
  });
  it("tells one of the same name from somewhere else apart", () => {
    const other = skill("library:pdf", { repo: "others/skills" });
    expect(hereAs(pdf, [other])).toEqual({ kind: "same-name", id: "library:pdf" });
    // Behind a link the address is no proof of whose it is.
    expect(hereAs(pdf, [skill("library:pdf", { source: "link" })])?.kind).toBe("same-name");
    expect(hereAs(pdf, [skill("claude-own:PDF")])).toEqual({
      kind: "same-name",
      id: "claude-own:PDF",
    });
  });
  it("counts claude.ai's copy, but no other program's", () => {
    expect(hereAs(pdf, [skill("claude-cloud:pdf")])).toEqual({
      kind: "cloud",
      id: "claude-cloud:pdf",
    });
    expect(hereAs(pdf, [skill("codex:pdf")])).toBeNull();
  });
  it("leaves them out of what can still be installed", () => {
    const entry = (name: string) => ({ ...pdf, path: `skills/${name}`, name }) as never;
    const answer = { found: 70, skills: [entry("pdf"), entry("docx")] };
    expect(missingCount(answer, [skill("library:pdf")])).toBe(69);
  });
});

describe("what stands in the way", () => {
  const mine = { id: "library:pdf", link: false, same: false };
  it("is nothing, the very same skill, the user's own, or another program's", () => {
    expect(wayOf({ inTheWay: [] })).toBe("free");
    expect(wayOf({ inTheWay: [{ ...mine, same: true }] })).toBe("same");
    expect(wayOf({ inTheWay: [{ ...mine, same: true }, mine] })).toBe("replace");
    expect(wayOf({ inTheWay: [mine, { ...mine, link: true }] })).toBe("foreign");
  });
});

it("knows which tools let a skill start commands unasked", () => {
  for (const tool of ["Bash", "Bash(git:*)", "PowerShell", "*"])
    expect(runsUnasked(["Read", tool])).toBe(true);
  expect(runsUnasked(["Read", "Write"])).toBe(false);
});

describe("the words that were typed", () => {
  const hits = (text: string, query: string) =>
    markWords(text, query)
      .filter((piece) => piece.hit)
      .map((piece) => piece.text);
  it("stand out in the text, with other endings too", () => {
    expect(hits("Fügt PDFs zusammen und teilt sie.", "pdf zusammenfügen")).toEqual([
      "PDFs",
      "zusammen",
    ]);
    expect(hits("Übersetzt Texte und schreibt Briefe", "texte übersetzen, brief")).toEqual([
      "Übersetzt",
      "Texte",
      "Briefe",
    ]);
  });
  it("are not found in words that only begin alike, nor small ones at all", () => {
    expect(hits("Eine Bilanz und ein Inventar", "ein bild und das internet")).toEqual([]);
  });
  it("lose nothing of the text", () => {
    const text = "  Fügt PDFs, zusammen!\nEnde ";
    expect(
      markWords(text, "pdf")
        .map((piece) => piece.text)
        .join(""),
    ).toBe(text);
  });
});

it("names the language of the scripts only when there is one", () => {
  expect(scriptLanguage([{ path: "a", language: "Python" }])).toBe("Python");
  expect(
    scriptLanguage([
      { path: "a", language: "Python" },
      { path: "b", language: "Shell" },
    ]),
  ).toBeNull();
});

it("leads to the very version on GitHub, whatever a path is called", () => {
  const commit = "a".repeat(40);
  expect(githubUrl({ repo: "a/b", path: "x y/#1", commit })).toBe(
    `https://github.com/a/b/tree/${commit}/x%20y/%231`,
  );
  expect(githubUrl({ repo: "a/b", path: "", commit })).toBe(
    `https://github.com/a/b/tree/${commit}`,
  );
});

describe("a pasted link", () => {
  it("is told from words and from other addresses", () => {
    for (const link of [
      "https://github.com/a/b",
      " github.com/a/b/tree/main/skills/x ",
      "https://raw.githubusercontent.com/a/b/main/SKILL.md",
    ])
      expect(looksLikeLink(link), link).toBe(true);
    for (const text of [
      "",
      "merge pdfs",
      "https://github.com",
      "https://github.com/a",
      "http://github.com/a/b",
      "https://github.com.evil.example/a/b",
      "https://evil.example/github.com/a/b",
      "https://github.com@evil.example/a/b",
      "https://github.com/a/b and more",
    ])
      expect(looksLikeLink(text), text).toBe(false);
  });
});
