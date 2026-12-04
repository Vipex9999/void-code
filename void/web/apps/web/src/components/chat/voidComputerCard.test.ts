import { describe, expect, it } from "vite-plus/test";

import { parseVoidComputerCard, voidComputerIconUrl } from "./voidComputerCard";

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
