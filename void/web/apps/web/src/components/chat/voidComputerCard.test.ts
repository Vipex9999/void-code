import { describe, expect, it } from "vite-plus/test";

import { parseVoidComputerCard, voidComputerIconUrl } from "./voidComputerCard";

const request = (card: object) =>
  `Void Code möchte „Explorer“ verwenden: nur ansehen, scrollen und Linksklick.\nGrund: Ordner ansehen\nGilt nur für diesen Thread. Esc stoppt jederzeit.\n[void-computer] ${JSON.stringify(card)}`;

describe("parseVoidComputerCard", () => {
  it("reads the card line of a Computer Use request", () => {
    const card = parseVoidComputerCard(
      request({
        v: 1,
        kind: "app",
        app: "Explorer",
        tier: "click",
        risk: "runs-anything",
        icon: "shell:AppsFolder\\Microsoft.Windows.Explorer",
        path: "C:\\Windows\\explorer.exe",
        reason: " Ordner ansehen ",
      }),
    );
    expect(card).toEqual({
      kind: "app",
      app: "Explorer",
      tier: "click",
      risk: "runs-anything",
      icon: "shell:AppsFolder\\Microsoft.Windows.Explorer",
      path: "C:\\Windows\\explorer.exe",
      reason: "Ordner ansehen",
    });
  });

  it("reads the extra rights, which have no app", () => {
    expect(parseVoidComputerCard(request({ v: 1, kind: "clipboardWrite", reason: "" }))?.kind).toBe(
      "clipboardWrite",
    );
  });

  it("leaves every other approval to T3 Code's own card", () => {
    expect(parseVoidComputerCard(undefined)).toBeNull();
    expect(parseVoidComputerCard("Allow the linear server to read issues?")).toBeNull();
    expect(parseVoidComputerCard("[void-computer] not json")).toBeNull();
    expect(
      parseVoidComputerCard(request({ v: 2, kind: "app", app: "X", tier: "full" })),
    ).toBeNull();
    expect(
      parseVoidComputerCard(request({ v: 1, kind: "app", app: "X", tier: "root" })),
    ).toBeNull();
    expect(parseVoidComputerCard(request({ v: 1, kind: "delete-everything" }))).toBeNull();
  });

  it("asks the local Computer Use service for icons", () => {
    expect(voidComputerIconUrl("C:\\Windows\\explorer.exe")).toBe(
      "http://127.0.0.1:24862/v1/icon?target=C%3A%5CWindows%5Cexplorer.exe",
    );
  });
});
