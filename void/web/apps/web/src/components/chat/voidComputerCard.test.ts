import { describe, expect, it } from "vite-plus/test";

import {
  parseVoidComputerAsks,
  parseVoidComputerCard,
  voidComputerAsksUrl,
  voidComputerIconUrl,
} from "./voidComputerCard";

const request = (card: object) =>
  `Void Code möchte diese Apps verwenden:\n- Explorer: nur ansehen, scrollen und Linksklick\nGrund: Ordner ansehen\nGilt nur für diesen Thread. Esc stoppt jederzeit.\n[void-computer] ${JSON.stringify(card)}`;

const ID = "6f1c2a9e-1b7d-4c3e-9a51-0d2f8e7b4c11";

const explorer = {
  app: "Explorer",
  tier: "click",
  risk: "runs-anything",
  icon: "shell:AppsFolder\\Microsoft.Windows.Explorer",
  path: "C:\\Windows\\explorer.exe",
};

describe("parseVoidComputerCard", () => {
  it("reads all apps and extra rights of one request", () => {
    const card = parseVoidComputerCard(
      request({
        v: 1,
        kind: "access",
        id: ID,
        apps: [explorer, { app: "Brave", tier: "full", risk: "web", icon: null, path: null }],
        extras: ["clipboardWrite"],
        reason: " Ordner ansehen ",
      }),
    );
    expect(card).toEqual({
      id: ID,
      apps: [explorer, { app: "Brave", tier: "full", risk: "web", icon: null, path: null }],
      extras: ["clipboardWrite"],
      reason: "Ordner ansehen",
    });
  });

  it("reads a request for extra rights only", () => {
    expect(
      parseVoidComputerCard(
        request({ v: 1, kind: "access", id: ID, apps: [], extras: ["systemKeys"] }),
      ),
    ).toEqual({ id: ID, apps: [], extras: ["systemKeys"], reason: "" });
  });

  it("leaves every other approval to T3 Code's own card", () => {
    expect(parseVoidComputerCard(undefined)).toBeNull();
    expect(parseVoidComputerCard("Allow the linear server to read issues?")).toBeNull();
    expect(parseVoidComputerCard("[void-computer] not json")).toBeNull();
    expect(parseVoidComputerCard(request({ v: 2, kind: "access", apps: [explorer] }))).toBeNull();
    expect(
      parseVoidComputerCard(
        request({ v: 1, kind: "access", apps: [{ ...explorer, tier: "root" }] }),
      ),
    ).toBeNull();
    expect(
      parseVoidComputerCard(request({ v: 1, kind: "access", apps: [], extras: ["everything"] })),
    ).toBeNull();
    expect(parseVoidComputerCard(request({ v: 1, kind: "access", id: ID, apps: [] }))).toBeNull();
    // Without the id of its request the card could not pass on the ticks, so T3 Code's card shows it.
    expect(parseVoidComputerCard(request({ v: 1, kind: "access", apps: [explorer] }))).toBeNull();
  });

  it("asks the local Computer Use service for icons", () => {
    expect(voidComputerIconUrl("C:\\Windows\\explorer.exe")).toBe(
      "http://127.0.0.1:24862/v1/icon?target=C%3A%5CWindows%5Cexplorer.exe",
    );
  });
});

describe("parseVoidComputerAsks", () => {
  const card = {
    v: 1,
    kind: "access",
    id: ID,
    apps: [explorer],
    extras: [],
    reason: "Ordner ansehen",
  };

  it("reads the cards a thread waits on from the Computer Use service", () => {
    expect(parseVoidComputerAsks({ ok: true, asks: [{ id: ID, at: 1, card }] })).toEqual([
      {
        id: ID,
        card: { id: ID, apps: [explorer], extras: [], reason: "Ordner ansehen" },
      },
    ]);
  });

  it("leaves out entries that are not ours or whose id does not match their card", () => {
    expect(parseVoidComputerAsks(null)).toEqual([]);
    expect(parseVoidComputerAsks({ asks: "nope" })).toEqual([]);
    expect(
      parseVoidComputerAsks({
        asks: [
          { id: "a1b2c3d4-e5f6-4a5b-8c9d-0e1f2a3b4c5d", card },
          { id: ID, card: { ...card, kind: "other" } },
          null,
        ],
      }),
    ).toEqual([]);
  });

  it("asks the local Computer Use service for the cards of one thread", () => {
    expect(voidComputerAsksUrl("thread 1")).toBe(
      "http://127.0.0.1:24862/v1/asks?thread=thread%201",
    );
  });
});
