// The settings menu in the whole app: seven areas on the left, their tabs above the page, and what is switched on.
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { openCommandPalette } from "~/commandPaletteBus";
import { isCommandPaletteMounted } from "~/commandPaletteStore";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { startI18n } from "~/i18n/runtime";
import type { FakeDriver } from "../../../../test/fakeEnvironment";
import { fakeExtensionHost, openSettings } from "../../../../test/voidSettingsApp";
import type { ExtensionView } from "./extensions.logic";
import { voidAreas } from "./voidSettingsPlaces";

// Only what lies outside the app is swapped, the way T3 Code's own tests of the whole app do it: the sign-in, the
// connection to an environment, and that this is the desktop app.
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- see above
vi.mock("~/environments/primary/auth", { spy: true });
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- see above
vi.mock("../../../../../../packages/client-runtime/src/connection/driver.ts", async (original) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    original<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- see above
vi.mock(import("~/env"), async (original) => ({ ...(await original()), isElectron: true }));

const feature = (id: string, name: string, parts: Partial<ExtensionView> = {}): ExtensionView => ({
  id,
  name,
  description: { en: name },
  summary: { en: `What ${name} is for.` },
  author: null,
  license: null,
  homepage: null,
  version: "1.0.0",
  enabled: false,
  ready: true,
  loadError: null,
  checkedAt: 1,
  checks: [],
  actions: [],
  operation: null,
  ...parts,
});
const host = (computerUse: Partial<ExtensionView> = {}, telegram: Partial<ExtensionView> = {}) =>
  fakeExtensionHost([
    feature("computer-use", "Computer Use", computerUse),
    feature("telegram", "Telegram Remote", telegram),
    feature("cloud-sync", "Cloud Sync"),
    feature("token-optimizer", "Token Optimizer"),
  ]);
const BROKEN: Partial<ExtensionView> = {
  enabled: true,
  ready: false,
  checks: [{ id: "engine", title: { en: "Engine" }, required: true, state: "missing" }],
};

const area = (id: string) =>
  document.querySelector<HTMLElement>(`[data-settings-section="${id}"]`)!;
const tab = (path: string) => document.querySelector<HTMLElement>(`[data-settings-tab="${path}"]`)!;
const tabs = () =>
  Array.from(document.querySelectorAll<HTMLElement>("[data-settings-tab]"), (element) =>
    element.getAttribute("data-settings-tab"),
  );
const active = (what: "tab" | "section") =>
  Array.from(
    document.querySelectorAll<HTMLElement>(`[data-settings-${what}][aria-current="page"]`),
    (element) => element.getAttribute(`data-settings-${what}`),
  );
const breadcrumb = () =>
  page.getByRole("navigation", { name: "Settings breadcrumb" }).element().textContent;
const strip = () => document.querySelector<HTMLElement>("[data-settings-tabs]")!;
const inView = (element: HTMLElement) => {
  const box = element.getBoundingClientRect();
  const view = strip().getBoundingClientRect();
  return box.left >= view.left - 1 && box.right <= view.right + 1;
};

describe("the menu", () => {
  it.each(voidAreas({ tools: false, secrets: false }).map(({ id, tabs: own }) => ({ id, own })))(
    "opens the first tab of the area $id",
    async ({ id, own }) => {
      const { app, router } = await openSettings("/settings/keybindings", { host: host() });
      await using _app = app;
      await expect.poll(() => document.querySelectorAll("[data-settings-section]").length).toBe(7);
      expect(active("section")).toEqual(["general"]);
      expect(active("tab")).toEqual(["/settings/keybindings"]);
      area(id).click();
      await expect.poll(() => router.state.location.pathname).toBe(own[0]!.path);
      await expect.poll(tabs).toEqual(own.map(({ path }) => path));
      expect(active("section")).toEqual([id]);
      expect(active("tab")).toEqual([own[0]!.path]);
      await expect.poll(breadcrumb).toBe(`Settings/${area(id).textContent!}`);
    },
  );

  it("shows the tab for MCP servers only where the gateway is on", async () => {
    const { app } = await openSettings("/settings/providers", {
      host: host(),
      server: { mcpGatewayEnabled: true },
    });
    await using _app = app;
    // The switch is a setting of the server, whose answer takes longer than the page on a busy computer.
    await expect.poll(tabs, { timeout: 10_000 }).toContain("/settings/tools");
  });

  it("keeps the tab of the page a detail page was opened from, and that page's own name", async () => {
    const { app } = await openSettings("/settings/open-source-licenses", { host: host() });
    await using _app = app;
    await expect.poll(() => active("tab")).toEqual(["/settings/void-about"]);
    expect(active("section")).toEqual(["system"]);
    await expect.poll(breadcrumb).toBe("Settings/Open source licenses");
  });

  it("works with the keyboard alone", async () => {
    const { app, router } = await openSettings("/settings/general", { host: host() });
    await using _app = app;
    await expect.poll(tabs).toHaveLength(4);
    area("general").focus();
    await userEvent.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}");
    expect(document.activeElement).toBe(area("agents"));
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => router.state.location.pathname).toBe("/settings/providers");
    tab("/settings/providers").focus();
    await userEvent.keyboard("{ArrowRight}{ArrowRight}{ArrowLeft}");
    expect(document.activeElement).toBe(tab("/settings/models"));
    // Moving alone opens nothing.
    expect(router.state.location.pathname).toBe("/settings/providers");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => router.state.location.pathname).toBe("/settings/models");
    expect(document.activeElement).toBe(tab("/settings/models"));
    await userEvent.keyboard("{End}");
    expect(document.activeElement).toBe(tab("/settings/devices"));
    await userEvent.keyboard("{Home}{ArrowLeft}");
    expect(document.activeElement).toBe(tab("/settings/providers"));
  });
});

describe("what is switched on", () => {
  it("has a golden dot at its tab, which follows the switch, and asks the host once for all", async () => {
    const extensions = host({ enabled: true });
    const { app } = await openSettings("/settings/computer-use", {
      host: extensions,
      client: { snapShotEnabled: true },
      server: { enableDeviceSupport: true },
    });
    await using _app = app;
    const state = () => tab("/settings/computer-use").getAttribute("data-void-switch");
    await expect.poll(state).toBe("on");
    await expect
      .element(
        page.elementLocator(strip()).getByRole("img", { name: "Computer Use is on", exact: true }),
      )
      .toBeVisible();
    await expect
      .element(page.elementLocator(strip()).getByRole("img", { name: "Test devices are on" }))
      .toBeVisible();
    // The menu, the tabs and the page show it, and the host was asked for it once.
    expect(extensions.asked()).toBe(1);
    const onOff = page.getByRole("switch", { name: "Turn on Computer Use" });
    await onOff.click();
    await expect.poll(state).toBeNull();
    await onOff.click();
    await expect.poll(state).toBe("on");
    expect(extensions.asked()).toBe(1);
    area("general").click();
    await expect.poll(() => tab("/settings/snap-shot")?.dataset.voidSwitch).toBe("on");
    expect(document.querySelectorAll("[data-void-switch]")).toHaveLength(1);
  });

  it("has a warning sign at its tab and its area when it does not work", async () => {
    const { app } = await openSettings("/settings/general", { host: host({}, BROKEN) });
    await using _app = app;
    const sign = page
      .elementLocator(document.body)
      .getByRole("img", { name: "Telegram Remote needs your help" });
    await expect.element(sign).toBeVisible();
    expect(area("connections").contains(sign.element())).toBe(true);
    area("connections").click();
    await expect.poll(() => tab("/settings/telegram")?.dataset.voidSwitch).toBe("needs-you");
  });

  it("is said in the search, with the place of every result", async () => {
    const { app } = await openSettings("/settings/general", {
      host: host({ enabled: true }, BROKEN),
    });
    await using _app = app;
    const search = page.getByRole("combobox", { name: "Search settings" });
    await search.fill("extensions");
    const results = () =>
      page
        .getByRole("option")
        .elements()
        .map((element) => element.textContent);
    await expect
      .poll(results)
      .toEqual([
        "Skills & pluginsAgents › Skills & plugins",
        "Computer UseAgents › Computer Use · on",
        "Telegram RemoteConnections › Telegram Remote · needs help",
        "Cloud SyncConnections › Cloud Sync · off",
        "Token OptimizerChat › Usage display · off",
      ]);
    // The other setting on that tab is not the feature.
    await search.fill("show usage consumed");
    await expect.poll(results).toContain("Show usage consumedChat › Usage display");
  });
});

describe("a search result", () => {
  it("on another tab of the same area shows its row below the tabs", async () => {
    const { app, router } = await openSettings("/settings/general", { host: host(), height: 500 });
    await using _app = app;
    area("agents").click();
    await expect.poll(() => active("tab")).toEqual(["/settings/providers"]);
    await page.getByRole("combobox", { name: "Search settings" }).fill("thread title instructions");
    await page.getByRole("option").first().click();
    await expect.poll(() => router.state.location.pathname).toBe("/settings/models");
    const row = () => document.getElementById("thread-title-instructions")!;
    await expect.poll(() => document.activeElement === row()).toBe(true);
    await expect
      .poll(() => {
        const box = row().getBoundingClientRect();
        return box.top >= strip().getBoundingClientRect().bottom && box.top < innerHeight;
      })
      .toBe(true);
    expect(active("tab")).toEqual(["/settings/models"]);
  });
});

describe("the command palette", () => {
  it("names the place of a setting and leads there", async () => {
    const { app, router } = await openSettings("/", { host: host() });
    await using _app = app;
    // The start page opens a draft, which closes a palette opened before.
    await expect.poll(() => router.state.location.pathname).toMatch(/^\/draft\//);
    await expect.poll(isCommandPaletteMounted).toBe(true);
    openCommandPalette({ query: "chat width" });
    const result = () => document.querySelector<HTMLElement>("[role=option]");
    await expect.poll(() => result()?.textContent).toBe("Chat widthChat › Input & display");
    result()!.click();
    await expect.poll(() => router.state.location.pathname).toBe("/settings/chat");
    await expect.poll(() => document.activeElement?.id).toBe("chat-width");
  });
});

describe("a narrow window", () => {
  it.each([320, 600, 900])("%s wide scrolls the tabs that do not fit", async (width) => {
    const { app, router } = await openSettings("/settings/computer-use", { host: host(), width });
    await using _app = app;
    await expect.poll(tabs).toHaveLength(7);
    const more = () =>
      Array.from(document.querySelectorAll("[data-settings-tabs-more]"), (element) =>
        element.getAttribute("data-settings-tabs-more"),
      );
    // The active tab is in view by itself, with more on both sides.
    await expect.poll(() => inView(tab("/settings/computer-use"))).toBe(true);
    await expect.poll(more).toEqual(["before", "after"]);
    // The page never scrolls sideways.
    expect(document.documentElement.scrollWidth).toBe(width);
    tab("/settings/computer-use").focus();
    await userEvent.keyboard("{End}");
    expect(document.activeElement).toBe(tab("/settings/devices"));
    await expect.poll(more).toEqual(["before"]);
    await expect.poll(() => inView(tab("/settings/devices"))).toBe(true);
    while (strip().scrollLeft > 1) {
      const at = strip().scrollLeft;
      document.querySelector<HTMLElement>('[data-settings-tabs-more="before"] button')!.click();
      await expect.poll(() => strip().scrollLeft).toBeLessThan(at);
    }
    await expect.poll(more).toEqual(["after"]);
    tab("/settings/devices").click();
    await expect.poll(() => router.state.location.pathname).toBe("/settings/devices");
    await expect.poll(() => inView(tab("/settings/devices"))).toBe(true);
  });

  it("shows all tabs without arrows where they fit", async () => {
    const { app } = await openSettings("/settings/computer-use", { host: host() });
    await using _app = app;
    await expect.poll(tabs).toHaveLength(7);
    expect(document.querySelector("[data-settings-tabs-more]")).toBeNull();
  });

  it("shows every button and shortens the name of the area with dots", async () => {
    const { app } = await openSettings("/settings/access", { host: host(), width: 320 });
    await using _app = app;
    await expect
      .poll(() => document.querySelector("#mobile-app")?.textContent)
      .toContain("Android");
    const scroll = document.querySelector("[data-settings-page-scroll]")!;
    await expect.poll(() => scroll.scrollWidth - scroll.clientWidth).toBe(0);
    const name = page
      .getByRole("navigation", { name: "Settings breadcrumb" })
      .element()
      .querySelector('[aria-current="page"]')!;
    // An ellipsis needs a box that holds its text itself; a flex box only cuts it off.
    expect(getComputedStyle(name).display).toBe("block");
    expect(getComputedStyle(name).textOverflow).toBe("ellipsis");
  });
});

describe("the language", () => {
  it("is said by the page, so a screen reader speaks it", async () => {
    startI18n();
    const speak = async (language: string) => {
      __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, language });
      // The app reads its language again.
      window.dispatchEvent(new Event("languagechange"));
      await expect.poll(() => document.documentElement.lang).toBe(language);
    };
    await speak("de");
    await speak("en");
  });
});
