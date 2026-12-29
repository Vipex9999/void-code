// The welcome page with its moving picture, in the whole app with an invented environment: who sees it and who does not,
// that nobody has to wait for it, and that it can be seen again.
import type { ClientSettings } from "@t3tools/contracts/settings";
import { duration, maxLoadWait } from "@t3tools/client-runtime/welcome-motion";
import type * as Context from "effect/Context";
import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { getClientSettings } from "~/hooks/useSettings";
import { startI18n } from "~/i18n/runtime";
import { CODEX_PROVIDER, ENVIRONMENT_ID, type FakeDriver } from "../../../test/fakeEnvironment";
import { render, stubGlobal } from "../../../test/render";
import { openSettings } from "../../../test/voidSettingsApp";
import { VoidWelcomeIntro, WELCOME_SEEN_KEY } from "./VoidWelcomeIntro";

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- as in voidSettingsDesktop.browser.test.tsx: the desktop app
vi.mock("~/env", async (original) => ({
  ...(await original<typeof import("~/env")>()),
  isElectron: true,
}));
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- see above
vi.mock("~/environments/primary/auth", { spy: true });
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- see above
vi.mock("../../../../../packages/client-runtime/src/connection/driver.ts", async (original) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    original<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

/** The first page of a run fetches its code first, which takes longer on a busy computer. */
const STARTING = { timeout: 10_000 };

const intro = () => document.querySelector<HTMLElement>("[data-void-welcome-intro]");
const setup = () => document.querySelector<HTMLElement>("[data-void-welcome]");
const go = () => document.querySelector<HTMLElement>("[data-void-welcome-go]");
const moving = () => intro()!.getAnimations({ subtree: true });
const words = () => go()!.parentElement!;

/** As on someone's very first start: no mark, no agents. */
const firstStart = (
  options: Parameters<typeof openSettings>[1] = {},
  client: Partial<ClientSettings> = {},
) =>
  openSettings("/welcome", {
    environment: { providers: [] },
    ...options,
    client: { onboardingCompletedAt: null, ...client },
  });

async function reducedMotion(): Promise<AsyncDisposable> {
  const set = async (value: string) => {
    const features = [{ name: "prefers-reduced-motion", value }];
    await cdp().send("Emulation.setEmulatedMedia", { features });
  };
  await set("reduce");
  return { [Symbol.asyncDispose]: () => set("") };
}

describe("a first start", () => {
  it("moves, comes to rest and leads to the setup of the agents", async () => {
    const { app } = await firstStart();
    await using _app = app;
    await expect.poll(intro, STARTING).not.toBeNull();
    // Everything moves: the 20 pictures and the words.
    await expect.poll(() => moving().length).toBe(21);
    const { width, height } = intro()!.getBoundingClientRect();
    expect({ width, height }).toEqual({ width: innerWidth, height: innerHeight });
    // Black, and nothing shows through.
    expect(getComputedStyle(intro()!).backgroundColor.match(/\d+/g)).toEqual(["0", "0", "0"]);

    // Over: nothing goes on moving, and the words are there.
    await expect.poll(() => moving().length, { timeout: maxLoadWait + 2 * duration }).toBe(0);
    expect(getComputedStyle(words()).opacity).toBe("1");
    await expect
      .element(page.getByRole("heading", { name: "Welcome to Void Code", exact: true }))
      .toBeVisible();
    expect(document.body.textContent).not.toContain("T3 Connect account");
    expect(intro()!.textContent).not.toMatch(/T3/);

    await page.getByRole("button", { name: "Let's go" }).click();
    await expect.poll(intro).toBeNull();
    // Greeted once is enough.
    await expect
      .element(page.getByRole("heading", { name: "Connect an agent first.", exact: true }))
      .toBeVisible();
    expect(localStorage.getItem(WELCOME_SEEN_KEY)).toBe("true");
    expect(getClientSettings().onboardingCompletedAt).toBeNull();
  });

  it.each([
    ["Enter", "{Enter}"],
    ["Esc", "{Escape}"],
    ["Tab and the space bar", "{Tab} "],
  ])("goes on at once with %s while it still moves", async (_name, keys) => {
    const { app } = await firstStart();
    await using _app = app;
    await expect.poll(intro, STARTING).not.toBeNull();
    await expect.poll(() => intro()!.contains(document.activeElement)).toBe(true);
    expect(moving().length).toBeGreaterThan(0);
    await userEvent.keyboard(keys);
    await expect.poll(intro).toBeNull();
    expect(setup()).not.toBeNull();
  });

  it("goes on with the button before the words have come up", async () => {
    const { app } = await firstStart();
    await using _app = app;
    await expect.poll(go, STARTING).not.toBeNull();
    for (const animation of moving()) {
      animation.pause();
      animation.currentTime = 0;
    }
    expect(getComputedStyle(words()).opacity).toBe("0");
    await userEvent.click(go()!, { force: true });
    await expect.poll(intro).toBeNull();
  });

  it("stands still where motion is reduced, with all of the picture", async () => {
    await using _motion = await reducedMotion();
    const { app } = await firstStart();
    await using _app = app;
    await expect.poll(intro, STARTING).not.toBeNull();
    expect(moving()).toEqual([]);
    expect(getComputedStyle(words()).opacity).toBe("1");
    // Horizon, orbits, mark and spark; of the lights some are behind the horizon by then.
    const pictures = [...intro()!.querySelectorAll("img")];
    for (const picture of [...pictures.slice(0, 2), ...pictures.slice(-2)]) {
      expect(Number(getComputedStyle(picture).opacity)).toBe(1);
    }
  });

  it("shows its words without the pictures", async () => {
    using _decode = vi
      .spyOn(HTMLImageElement.prototype, "decode")
      .mockImplementation(() => new Promise(() => undefined));
    const { app } = await firstStart();
    await using _app = app;
    await expect.poll(intro, STARTING).not.toBeNull();
    await expect
      .poll(() => getComputedStyle(words()).opacity, { timeout: maxLoadWait + 2000 })
      .toBe("1");
  });

  it.each([
    ["the smallest window", 400, 360],
    ["a large window", 2560, 1440],
  ])("fits into %s", async (_name, width, height) => {
    await using _motion = await reducedMotion();
    const { app } = await firstStart({ width, height });
    await using _app = app;
    await expect.poll(go, STARTING).not.toBeNull();
    expect(intro()!.scrollHeight).toBeLessThanOrEqual(height);
    expect(intro()!.scrollWidth).toBeLessThanOrEqual(width);
    const button = go()!.getBoundingClientRect();
    expect(button.bottom).toBeLessThanOrEqual(height);
    expect(button.top).toBeGreaterThan(0);
  });

  it("turns the window's own buttons light on the black page, and back", async () => {
    const themes: string[] = [];
    using _bridge = stubGlobal("desktopBridge", {
      setTheme: async (theme: string) => {
        themes.push(theme);
      },
    });
    let leave!: () => void;
    function Page() {
      const [open, setOpen] = useState(true);
      leave = () => setOpen(false);
      return <VoidWelcomeIntro open={open} onClose={leave} />;
    }
    await using _screen = await render(<Page />, { router: false });
    await expect.poll(intro).not.toBeNull();
    expect(themes).toEqual(["dark"]);
    await userEvent.keyboard("{Enter}");
    await expect.poll(intro).toBeNull();
    // Nobody has chosen a theme in this window, so it follows the system again.
    expect(themes).toEqual(["dark", "system"]);
  });
});

describe("nobody sees it", () => {
  it("a second time before the setup is done", async () => {
    localStorage.setItem(WELCOME_SEEN_KEY, "true");
    const { app } = await firstStart();
    await using _app = app;
    await expect.poll(setup, STARTING).not.toBeNull();
    expect(intro()).toBeNull();
  });

  it("who is set up and opens the setup again", async () => {
    const { app } = await openSettings("/welcome");
    await using _app = app;
    await expect.poll(setup, STARTING).not.toBeNull();
    expect(intro()).toBeNull();
    expect(setup()!.textContent).toContain("Welcome to Void Code.");
  });

  it.each([
    ["one agent", `/welcome?setup=${CODEX_PROVIDER.instanceId}`],
    ["the agents of a computer", `/welcome#agents:${ENVIRONMENT_ID}`],
    ["the projects of a computer", `/welcome#projects:${ENVIRONMENT_ID}`],
  ])("on a way that leads to %s", async (_name, path) => {
    const { app } = await openSettings(path, { client: { onboardingCompletedAt: null } });
    await using _app = app;
    // The page would stand over the setup from its first moment on.
    await expect.poll(setup, STARTING).not.toBeNull();
    expect(intro()).toBeNull();
    expect(localStorage.getItem(WELCOME_SEEN_KEY)).toBeNull();
  });
});

describe("seen again", () => {
  it.each([
    ["the button", null],
    ["Enter", "{Enter}"],
    ["Esc", "{Escape}"],
  ])("from About Void Code, closed with %s", async (_name, keys) => {
    const { app, router } = await openSettings("/settings/void-about");
    await using _app = app;
    const open = () => document.querySelector<HTMLElement>("[data-void-open-welcome]");
    await expect.poll(open, STARTING).not.toBeNull();
    open()!.focus();
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => intro()?.dataset.voidWelcomeIntro).toBe("again");
    await expect.poll(() => intro()!.contains(document.activeElement)).toBe(true);
    if (keys === null) await page.getByRole("button", { name: "Back to the app" }).click();
    else await userEvent.keyboard(keys);
    await expect.poll(intro).toBeNull();
    // Still in the settings, and the button has the focus again.
    expect(router.state.location.pathname).toBe("/settings/void-about");
    await expect.poll(() => document.activeElement).toBe(open());
    expect(localStorage.getItem(WELCOME_SEEN_KEY)).toBeNull();
  });
});

// Last, since the page keeps its language from here on.
describe("the language", () => {
  it("speaks German", async () => {
    startI18n();
    const { app } = await firstStart({}, { language: "de" });
    await using _app = app;
    window.dispatchEvent(new Event("languagechange"));
    await expect
      .poll(() => intro()?.querySelector("h1")?.textContent, STARTING)
      .toBe("Willkommen bei Void Code");
    expect(words().textContent).toContain("Du hast die Idee, deine Agenten schreiben den Code.");
    expect(go()!.textContent).toBe("Los geht's");
  });
});
