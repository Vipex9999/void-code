import type { ServerProvider } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  voidOptionalServerText,
  voidProviderTexts,
  voidServerText,
  voidStopReason,
} from "./serverTexts";

describe("voidServerText", () => {
  it("gives known server texts the window's words (English keeps the server's)", () => {
    expect(voidServerText("Resumed thread")).toBe("Resumed thread");
    expect(voidServerText("Sign in with ChatGPT to use Codex.")).toBe(
      "Sign in with ChatGPT to use Codex.",
    );
    expect(
      voidServerText(
        "Claude Code is not signed in. Sign in to Claude Code in this provider's settings, or run `claude auth login`, then try again.",
      ),
    ).toContain("`claude auth login`");
  });

  it("names Void Code where the server says T3 Code (the build renames the window's files, not the server's)", () => {
    expect(voidServerText("Claude is disabled in T3 Code settings.")).toBe(
      "Claude is disabled in Void Code settings.",
    );
    expect(voidServerText("Antigravity is disabled in T3 Code settings.")).toBe(
      "Antigravity is disabled in Void Code settings.",
    );
  });

  it("keeps the value of a text with a path", () => {
    expect(
      voidServerText(
        "Codex CLI is not signed in. Sign in from Codex's provider settings, or run `codex login` with CODEX_HOME set to 'C:\\Users\\me\\.codex'.",
      ),
    ).toContain("'C:\\Users\\me\\.codex'");
  });

  it("returns any other text as it is", () => {
    expect(voidServerText("Something new from the server.")).toBe("Something new from the server.");
    expect(voidOptionalServerText(undefined)).toBeUndefined();
    expect(voidOptionalServerText("")).toBeUndefined();
  });
});

describe("voidStopReason", () => {
  it("turns the doubled interrupt message into the reason only", () => {
    expect(voidStopReason("Run interrupted before provider start")).toBe("before it started");
    expect(voidStopReason("Stopped by user")).toBeUndefined();
  });
});

describe("voidProviderTexts", () => {
  const provider = (message?: string) =>
    ({ instanceId: "claude", status: "error", message }) as unknown as ServerProvider;

  it("translates the message of a provider snapshot", () => {
    expect(voidProviderTexts(provider("Codex is disabled in T3 Code settings."))?.message).toBe(
      "Codex is disabled in Void Code settings.",
    );
  });

  it("returns the same snapshot when nothing changes", () => {
    const unchanged = provider("Something new from the server.");
    expect(voidProviderTexts(unchanged)).toBe(unchanged);
    const silent = provider();
    expect(voidProviderTexts(silent)).toBe(silent);
    expect(voidProviderTexts(undefined)).toBeUndefined();
  });
});
