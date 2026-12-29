import { describe, expect, it } from "vite-plus/test";

import { parseWhatsNew, whatsNewExtensionIds, whatsNewTurn } from "./voidWhatsNew";

const card = {
  title: { en: "Computer Use: one card with ticks", de: "Computer Use: eine Karte mit Haken" },
  text: { en: "All apps on one card." },
  extension: "computer-use",
};

describe("parseWhatsNew", () => {
  it("reads the entries the host sends", () => {
    expect(
      parseWhatsNew({
        ok: true,
        current: "0.1.13-void.10",
        entries: [
          {
            version: "0.1.13-void.10",
            upstream: "v0.1.13",
            items: [card, { title: { en: "Notes" } }],
          },
        ],
      }),
    ).toEqual([
      {
        version: "0.1.13-void.10",
        items: [
          {
            title: card.title,
            text: { en: "All apps on one card." },
            extension: "computer-use",
          },
          { title: { en: "Notes" }, text: null, extension: null },
        ],
      },
    ]);
  });

  it("leaves out what it cannot show", () => {
    expect(parseWhatsNew(null)).toEqual([]);
    expect(parseWhatsNew({ ok: false, error: "not-found" })).toEqual([]);
    expect(
      parseWhatsNew({
        entries: [
          { version: "0.1.13-void.9", items: [] },
          { version: "0.1.13-void.8", items: [{ title: { de: "nur deutsch" } }, "text"] },
          { items: [card] },
        ],
      }),
    ).toEqual([]);
  });
});

describe("whatsNewExtensionIds", () => {
  it("names each extension once", () => {
    const entries = parseWhatsNew({
      entries: [
        { version: "0.1.13-void.11", items: [card, { ...card, extension: "token-optimizer" }] },
        { version: "0.1.13-void.10", items: [card, { title: { en: "Notes" } }] },
      ],
    });
    expect(whatsNewExtensionIds(entries)).toEqual(["computer-use", "token-optimizer"]);
  });
});

describe("whatsNewTurn", () => {
  const fresh = {
    settingsReady: true,
    onboardingCompletedAt: null,
    onWelcomePage: false,
    projectCount: 0,
  };

  it("never shows news to someone who starts Void Code for the first time", () => {
    expect(whatsNewTurn({ ...fresh, settingsReady: false })).toBe("wait");
    expect(whatsNewTurn(fresh)).toBe("wait");
    expect(whatsNewTurn({ ...fresh, onWelcomePage: true })).toBe("first-start");
  });

  it("shows them to everyone who was here before", () => {
    const done = { ...fresh, onboardingCompletedAt: "2026-11-01T00:00:00.000Z" };
    expect(whatsNewTurn(done)).toBe("ask");
    // Opened again from the settings.
    expect(whatsNewTurn({ ...done, onWelcomePage: true })).toBe("ask");
    // From a version without the mark, while T3 Code cannot set it (a linked computer is away).
    expect(whatsNewTurn({ ...fresh, projectCount: 1 })).toBe("ask");
    // Not before the settings are read: until then the mark looks empty for everyone.
    expect(whatsNewTurn({ ...done, settingsReady: false })).toBe("wait");
  });
});
