import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  compareVoidVersions,
  findComputerUpdate,
  findPhoneUpdate,
  phoneFileUrl,
  titlesSince,
} from "./releases";

afterEach(() => vi.unstubAllGlobals());

const signal = new AbortController().signal;
const item = (en: string, de: string) => ({ title: { en, de }, text: { en, de } });
const whatsNew = {
  next: [item("Not out yet", "Noch nicht da")],
  released: [
    { version: "0.1.16-void.10", items: [item("Old", "Alt")] },
    { version: "0.1.16-void.12", items: [item("Newest", "Neuestes")] },
    { version: "0.1.16-void.11", items: [item("Newer", "Neueres")] },
  ],
};

function github(options: { latest?: unknown; file?: number; news?: number } = {}) {
  const asked: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      asked.push(`${init?.method ?? "GET"} ${url}`);
      if (url.endsWith("/releases/latest")) {
        return Response.json(options.latest ?? { tag_name: "v0.1.16-void.12" });
      }
      if (url.endsWith(".apk")) return new Response(null, { status: options.file ?? 200 });
      return options.news ? new Response(null, { status: options.news }) : Response.json(whatsNew);
    }),
  );
  return asked;
}
const find = (current: string, testBuild = false, locale = "de") =>
  findPhoneUpdate({ current, testBuild, locale, signal });

describe("Void Code versions", () => {
  it("count as numbers, and nothing else counts", () => {
    expect(compareVoidVersions("0.1.16-void.10", "0.1.16-void.9")).toBeGreaterThan(0);
    expect(compareVoidVersions("0.1.17-void.1", "0.1.16-void.99")).toBeGreaterThan(0);
    expect(compareVoidVersions("v0.1.16-void.10", "0.1.16-void.10")).toBe(0);
    expect(compareVoidVersions("0.1.17", "0.1.16-void.10")).toBe(0);
  });
});

describe("the phone app's update", () => {
  it("offers the next release with its news, asking only our own releases", async () => {
    const asked = github();
    expect(await find("0.1.16-void.10")).toEqual({
      version: "0.1.16-void.12",
      url: phoneFileUrl("0.1.16-void.12"),
      titles: ["Neuestes", "Neueres"],
    });
    expect(asked).toHaveLength(3);
    for (const line of asked) expect(line).toContain("/Vipex9999/void-code/");
  });

  it("stays quiet when nothing is newer or the release has no phone app", async () => {
    github();
    expect(await find("0.1.16-void.12")).toBeNull();
    expect(await find("0.1.17-void.1")).toBeNull();
    github({ file: 404 });
    expect(await find("0.1.16-void.10")).toBeNull();
  });

  it("tells the test app about the finished one, also with the same number", async () => {
    github();
    expect((await find("0.1.16-void.12", true))?.version).toBe("0.1.16-void.12");
    expect(await find("0.1.17-void.1", true)).toBeNull();
  });

  it("offers it without news when those cannot be read, and fails when GitHub does", async () => {
    github({ news: 500 });
    expect((await find("0.1.16-void.10"))?.titles).toEqual([]);
    github({ file: 503 });
    await expect(find("0.1.16-void.10")).rejects.toThrow("503");
    github({ latest: { tag_name: "v0.1.17" } });
    await expect(find("0.1.16-void.10")).rejects.toThrow("No Void Code release");
  });

  it("reads titles in the app's language and survives an odd file", () => {
    expect(titlesSince(whatsNew, "0.1.16-void.11", "en-GB")).toEqual(["Newest"]);
    expect(titlesSince(whatsNew, "0.1.16-void.11", "fr")).toEqual(["Newest"]);
    for (const odd of [
      null,
      [],
      { released: {} },
      { released: [null, { version: 5 }, { version: "0.1.16-void.99" }] },
    ]) {
      expect(titlesSince(odd, "0.1.16-void.1", "de")).toEqual([]);
    }
  });
});

describe("a computer's update", () => {
  const compare = (a: string, b: string) => a.localeCompare(b, "en", { numeric: true });
  it("follows our newest release, never T3 Code's", async () => {
    github({ latest: { tag_name: "v0.1.17-void.2" } });
    expect(await findComputerUpdate("0.1.16", signal, compare)).toBe("0.1.17");
    expect(await findComputerUpdate("0.1.17", signal, compare)).toBeNull();
    expect(await findComputerUpdate("0.1.18", signal, compare)).toBeNull();
    expect(await findComputerUpdate("0.1.17-void.1", signal, compare)).toBe("0.1.17-void.2");
    expect(await findComputerUpdate("0.1.17-void.2", signal, compare)).toBeNull();
  });
});
