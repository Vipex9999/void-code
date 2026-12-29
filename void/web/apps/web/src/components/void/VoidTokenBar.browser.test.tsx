// The token bar in a real browser, against invented figures: what stays when it gets narrow, and the details.
import { describe, expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "../../index.css";

import { render } from "../../../test/render";
import { VoidTokenBar } from "./VoidTokenBar";
import type { BarQuality, BarStatus } from "./voidTokenBar";
import { publish } from "./voidTokenStatus";

const NOW = Date.UTC(2026, 11, 28, 18, 55);
const HOUR = 3_600_000;

const figures = (
  five: number,
  week: number,
  quality: BarQuality | null = { score: 84, grade: "A" },
  toolCalls = 869,
): BarStatus => ({
  ok: true,
  threads: {
    open: {
      instance: "claudeAgent",
      provider: "Claude",
      model: "claude-opus-5-6",
      modelName: "Claude Opus 5.6",
      scored: true,
      pose: "type",
      mood: "calm",
      working: true,
      quality,
      // What the service read last, before the thread was compacted.
      context: { pct: 37, tokens: 365_000, window: 1_000_000 },
      cache: { expiresAt: NOW + HOUR, lifetimeS: 3600 },
      cacheHit: { pct: 98, cached: 136_000, input: 138_000 },
      tokens: { input: 138_000, output: 1_300 },
      limits: {
        kind: "limits",
        family: "Claude",
        source: "t3-cache",
        checkedAt: NOW - 60_000,
        windows: [
          { id: "five", kind: "session", mins: 300, pct: five, resetsAt: NOW + 4 * HOUR },
          { id: "week", kind: "weekly", mins: 10080, pct: week, resetsAt: NOW + 102 * HOUR },
        ],
      },
      details: {
        startedAt: NOW - 45 * HOUR - 6 * 60_000,
        toolCalls,
        compactions: 10,
        checkpointAt: NOW - 120_000,
      },
    },
  },
});

async function openBar(width: number, status = figures(14, 40), locale = "en") {
  publish({ status, at: NOW });
  await page.viewport(760, 620);
  const screen = await render(
    <div style={{ width, margin: "0 auto", paddingTop: 480 }}>
      <form data-slot="composer-shell" className="relative h-24 rounded-2xl border bg-card">
        <VoidTokenBar
          threadId="open"
          instanceId="claudeAgent"
          model="claude-opus-5-6"
          contextTokens={139_400}
          contextWindow={1_000_000}
        />
      </form>
    </div>,
    { locale },
  );
  return screen;
}

const shown = () =>
  [...document.querySelectorAll<HTMLElement>("[data-void-token-chip]")]
    .filter((chip) => getComputedStyle(chip).display !== "none")
    .map((chip) => chip.dataset.voidTokenChip);

const words = (selector: string) =>
  (document.querySelector(selector)?.textContent ?? "").replace(/\s+/g, " ").trim();

describe("the token bar", () => {
  it("shows the context the card beside the chat shows, and a full hour without its minutes", async () => {
    await using _screen = await openBar(700);
    await expect.poll(shown).toHaveLength(5);
    expect(words('[data-void-token-chip="context"]')).toBe("14%Context");
    expect(words('[data-void-token-chip="cache"]')).toBe("1 hCache");
  });

  it.each([
    [14, 40, "limit:five"],
    [14, 82, "limit:week"],
  ])("keeps the limit that matters at any width (5 h %s, week %s)", async (five, week, limit) => {
    for (const width of [520, 420, 340, 280, 230]) {
      await using _screen = await openBar(width, figures(five, week));
      await expect.poll(shown).toContain(limit);
      const pill = document.querySelector<HTMLElement>("[data-void-token-pill]")!;
      expect(pill.scrollWidth).toBeLessThanOrEqual(pill.clientWidth + 1);
    }
  });

  it.each<[string, BarQuality, string]>([
    [
      "en",
      { score: 97, grade: "S", reason: { kind: "compacted", count: 15 } },
      "Compacted 15 times, handled well.Nothing to do.",
    ],
    [
      "de",
      { score: 97, grade: "S", reason: { kind: "compacted", count: 15 } },
      "15-mal zusammengefasst, gut verkraftet.Nichts zu tun.",
    ],
    [
      "de",
      { score: 74, grade: "B", reason: { kind: "full" } },
      "Der Kontext ist ziemlich voll.Noch nichts zu tun.",
    ],
    [
      "de",
      { score: 52, grade: "D", reason: { kind: "rough" } },
      "Läuft seit dem Zusammenfassen schlechter.Nenne noch mal das Ziel oder starte einen neuen Thread.",
    ],
    [
      "en",
      { score: 59, grade: "C", old: true },
      "Measured by the old rules.The next message measures again if Token Optimizer is up to date.",
    ],
  ])("says why the quality is what it is (%s, %o)", async (locale, quality, said) => {
    await using _screen = await openBar(700, figures(14, 40, quality), locale);
    document.querySelector<HTMLElement>('[data-void-token-open="figure"]')!.click();
    await expect.poll(() => words('[data-void-token-tile="quality"]')).toContain(said);
  });

  it.each([
    ["de", 1, "100", "Ein neuer Thread startet bei 100."],
    ["en", 1, "100", "A new thread starts at 100."],
    ["de", 40, "--", "Noch nicht gemessen."],
  ])("starts at 100 until measured (%s, %s tool calls)", async (locale, calls, value, said) => {
    await using _screen = await openBar(700, figures(14, 40, null, calls), locale);
    await expect.poll(() => words('[data-void-token-chip="quality"]')).toContain(value);
    document.querySelector<HTMLElement>('[data-void-token-open="figure"]')!.click();
    await expect.poll(() => words('[data-void-token-tile="quality"]')).toContain(said);
  });

  it.each([
    ["en", 700],
    ["de", 700],
    ["de", 330],
  ])("opens details that fit (%s, %s px)", async (locale, width) => {
    await using _screen = await openBar(width, figures(14, 40), locale);
    document.querySelector<HTMLElement>('[data-void-token-open="figure"]')!.click();
    await expect
      .poll(() =>
        [...document.querySelectorAll<HTMLElement>("[data-void-token-tile]")].map(
          (tile) => tile.dataset.voidTokenTile,
        ),
      )
      .toEqual(["quality", "context", "cache", "limit:five", "limit:week"]);
    const inside = document.querySelector<HTMLElement>('[data-vtb="in"]')!;
    expect(inside.scrollWidth).toBeLessThanOrEqual(inside.clientWidth);
    document.querySelector<HTMLElement>('[data-vtb="close"]')!.click();
    await expect.poll(() => document.querySelector("[data-void-token-details]")).toBeNull();
  });
});
