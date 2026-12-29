// The pages of Void Code's own features and About Void Code, in a real browser against invented answers of their
// services: every setting is a row of its own, in its order, and nothing got lost on the way there.
import { describe, expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "../../../index.css";

import { render } from "../../../../test/render";
import { SidebarProvider } from "../../ui/sidebar";
import { WhatsNewDialog } from "../../void/VoidWhatsNew";
import { ExtensionSettingsPage } from "./ExtensionSettingsPage";
import type { ExtensionPageId, ExtensionView } from "./extensions.logic";
import { VoidAboutPanel } from "./VoidAboutPanel";
import { FEATURES, fakeServices, TELEGRAM } from "./voidFeaturePages.fixtures";

const words = (element: Element | null) => (element?.textContent ?? "").replace(/\s+/g, " ").trim();

/** The page as a list: "# heading" and the title of each row under it. */
const outline = () =>
  [...document.querySelectorAll('section h2, [data-slot="settings-row"] h3')].map((element) =>
    element.tagName === "H2" ? `# ${words(element)}` : words(element),
  );

const row = (title: string) =>
  [...document.querySelectorAll<HTMLElement>('[data-slot="settings-row"]')].find(
    (element) => words(element.querySelector("h3")) === title,
  );

const open = (id: ExtensionPageId) => render(<ExtensionSettingsPage id={id} desktop />);

const withChange = (id: ExtensionPageId, change: Partial<ExtensionView>) => ({
  ...FEATURES,
  [id]: { ...FEATURES[id], ...change },
});

const MISSING: ExtensionView["checks"] = [
  {
    id: "engine",
    title: { en: "Helper program" },
    detail: { en: "Not built yet." },
    required: true,
    state: "missing",
  },
];

describe("the page of a feature", () => {
  it("has the switch first, then its settings, then the setup with the way out", async () => {
    using _services = fakeServices();
    await using _screen = await open("computer-use");
    await expect
      .poll(outline)
      .toEqual([
        "# Computer Use",
        "Computer Use",
        "Keep the chat in view",
        "Show when sharing the screen",
        "# Setup",
        "Everything is in place",
        "Remove from all agents",
      ]);
    // The search jumps to the section by this id.
    expect(document.querySelector("section#computer-use")).not.toBeNull();
    // How to stop it is a matter of safety, so it stands on the page and not only behind "Details".
    expect(words(row("Computer Use")!)).toContain("Esc stops them at once");
  });

  it("says who made a feature that is someone else's", async () => {
    using _services = fakeServices();
    await using _screen = await open("token-optimizer");
    await expect
      .poll(outline)
      .toEqual([
        "# Token Optimizer",
        "Token Optimizer",
        "Limits in the usage views",
        "# Setup",
        "Everything is in place",
        "About Token Optimizer",
        "Remove from Claude",
      ]);
    expect(words(row("About Token Optimizer")!)).toContain(
      "Version 5.11.71 · By Alex Greenshpun · License: PolyForm Noncommercial 1.0.0",
    );
  });

  it("keeps the setup and the way out while it is off, without its settings", async () => {
    using _services = fakeServices(withChange("computer-use", { enabled: false }));
    await using _screen = await open("computer-use");
    await expect
      .poll(outline)
      .toEqual([
        "# Computer Use",
        "Computer Use",
        "# Setup",
        "Everything is in place",
        "Remove from all agents",
      ]);
  });

  it("names what is missing and opens the setup from there", async () => {
    using _services = fakeServices(
      withChange("computer-use", { enabled: false, ready: false, checks: MISSING, actions: [] }),
    );
    await using _screen = await open("computer-use");
    await expect
      .poll(outline)
      .toEqual(["# Computer Use", "Computer Use", "# Setup", "Still to set up: Helper program"]);
    expect(words(row("Still to set up: Helper program")!)).toContain("Not built yet.");
    document.querySelector<HTMLElement>('[data-void-open-setup="computer-use"]')!.click();
    await expect
      .poll(() => document.querySelector('[data-void-setup="computer-use"]'))
      .not.toBeNull();
  });

  it("says in the row of a step that it failed, and only there", async () => {
    using _services = fakeServices(
      withChange("computer-use", {
        enabled: false,
        operation: {
          action: "remove",
          phase: "failed",
          message: { en: "Claude did not answer." },
          step: null,
          log: [],
          startedAt: 1,
          finishedAt: 2,
        },
      }),
    );
    await using _screen = await open("computer-use");
    await expect.element(page.getByRole("alert")).toHaveTextContent("Claude did not answer.");
    expect(words(row("Remove from all agents")!)).toContain("Claude did not answer.");
    expect(words(row("Everything is in place")!)).not.toContain("Claude did not answer.");
  });

  it.each(["computer-use", "telegram", "cloud-sync"] as const)(
    "has one line and a locked switch where the system does not have it yet: %s",
    async (id) => {
      using _services = fakeServices(
        withChange(id, {
          enabled: false,
          ready: false,
          unsupported: true,
          checks: [],
          options: [],
          actions: [],
        }),
      );
      await using _screen = await open(id);
      await expect.element(page.getByText("Not available on Linux yet")).toBeVisible();
      const { name } = FEATURES[id];
      expect(outline()).toEqual([`# ${name}`, name]);
      await expect.element(page.getByRole("switch")).toBeDisabled();
      expect(document.querySelector('[data-void-status="quiet"]')).not.toBeNull();
      expect(document.querySelector('[data-void-icon="off"]')).not.toBeNull();
    },
  );

  it("says why it did not load", async () => {
    using _services = fakeServices(
      withChange("computer-use", {
        enabled: false,
        ready: false,
        loadError: "file missing",
        checks: [],
        actions: [],
      }),
    );
    await using _screen = await open("computer-use");
    await expect
      .element(page.getByText("Couldn't load Computer Use: file missing"))
      .toBeInTheDocument();
    expect(outline()).toEqual(["# Computer Use", "Computer Use"]);
  });

  it("outside the desktop app says where it runs", async () => {
    using _services = fakeServices();
    await using _screen = await render(<ExtensionSettingsPage id="telegram" desktop={false} />);
    await expect
      .element(page.getByText("runs only in the Void Code app on the PC", { exact: false }))
      .toBeInTheDocument();
  });
});

const TELEGRAM_PAGE = [
  "# Telegram Remote",
  "Telegram Remote",
  "Connected · @my_void_bot",
  "# Notifications",
  "When to report",
  "Quiet hours",
  "Approvals still ring",
  "# Display",
  "How threads appear",
  "Pictures for finished runs, /threads and /status",
  "Live card while a thread runs",
  "Content",
  "# Voice messages",
  "Turn voice messages into text",
  "Show what was understood",
  "Answer with a voice message",
  "Who speaks",
  "Speaking voice",
  "Speed",
  "# Security",
  "Paired since 12/01/2026 with @sam",
  "PIN for starting and approving from the phone",
  "Token 123456:••••",
  "Attempts by others: none",
  "Lock Telegram Remote",
  "# Keep the PC awake",
  "Keep the PC awake while threads run and I'm away",
  "# Advanced",
  "Finished runs",
  "Always ask which thread a message is for",
  "Language of the bot",
  "Set up the bot again",
  "Copy diagnostics",
  "# Setup",
  "Everything is in place",
];

async function openTelegram() {
  const screen = await open("telegram");
  await expect.element(page.getByRole("button", { name: "Advanced" })).toBeVisible();
  await page.getByRole("button", { name: "Advanced" }).click();
  await expect.poll(() => row("Copy diagnostics")).toBeDefined();
  return screen;
}

describe("Telegram Remote", () => {
  it("has every setting as a row", async () => {
    using _services = fakeServices();
    await using _screen = await openTelegram();
    await expect.poll(outline).toEqual(TELEGRAM_PAGE);
    await expect
      .poll(() => words(row("Turn voice messages into text")!))
      .toContain("Speech recognition is ready.");
  });

  // In parts: on a busy computer all of them at once take longer than a test may.
  it.each<readonly [readonly (readonly [string, string])[], readonly object[]]>([
    [
      [
        ["When to report", "Always"],
        ["How threads appear", "One tab per thread"],
        ["Content", "Hint only"],
        ["Answer with a voice message", "Never"],
      ],
      [{ mode: "always" }, { view: "topic" }, { detail: "hint" }, { voiceReplies: "off" }],
    ],
    [
      [
        ["Speed", "Faster"],
        ["Finished runs", "All"],
        ["Language of the bot", "Deutsch"],
      ],
      [{ voiceSpeed: 1.3 }, { doneMode: "all" }, { lang: "de" }],
    ],
  ])("sends each choice to the service: %j", async (choices, sent) => {
    using services = fakeServices();
    await using _screen = await openTelegram();
    for (const [setting, option] of choices) {
      await page.getByRole("combobox", { name: setting, exact: true }).click();
      await page.getByRole("option", { name: option, exact: true }).click();
    }
    await expect
      .poll(() =>
        services.sent.filter(({ path }) => path === "telegram/settings").map(({ body }) => body),
      )
      .toEqual(sent);
  });

  it.each<readonly [readonly string[], readonly object[]]>([
    [
      ["Approvals still ring", "Pictures for finished runs, /threads and /status"],
      [{ quiet: { approvalsLoud: false } }, { imageCards: false }],
    ],
    [
      ["Live card while a thread runs", "Always ask which thread a message is for"],
      [{ liveCards: false }, { alwaysAsk: true }],
    ],
    [
      ["Turn voice messages into text", "Show what was understood"],
      [{ voiceIn: false }, { voiceEcho: true }],
    ],
  ])("sends each switch to the service: %j", async (switches, sent) => {
    using services = fakeServices();
    await using _screen = await openTelegram();
    for (const name of switches) await page.getByRole("switch", { name, exact: true }).click();
    await expect
      .poll(() =>
        services.sent.filter(({ path }) => path === "telegram/settings").map(({ body }) => body),
      )
      .toEqual(sent);
  });

  it.each([
    ["no_keyring", "No keyring can be reached", "turn on “Secret Service”", "Check again"],
    ["keyring_locked", "Your keyring is locked", "Your token is still there.", "Unlock"],
  ] as const)("says on Linux what helps: %s", async (kind, title, help, button) => {
    using services = fakeServices(FEATURES, {
      ...TELEGRAM,
      platform: "linux",
      configured: false,
      owner: null,
      connection: { state: kind },
    });
    await using _screen = await open("telegram");
    await expect.poll(() => words(row(title) ?? null)).toContain(help);
    await page.getByRole("button", { name: button, exact: true }).click();
    await expect.poll(() => services.sent.map(({ path }) => path)).toContain("telegram/retry");
  });

  it.each([
    ["no_keyring", "No keyring can be reached", "Check again"],
    ["keyring_locked", "Your keyring is locked", "Unlock"],
  ] as const)("says it in the setup too, where no token helps: %s", async (kind, title, button) => {
    using services = fakeServices(
      withChange("telegram", {
        enabled: false,
        ready: false,
        checks: [
          {
            id: "token",
            title: { en: "Your bot" },
            detail: { en: title },
            required: true,
            state: "error",
          },
        ],
      }),
      {
        ...TELEGRAM,
        platform: "linux",
        configured: false,
        owner: null,
        connection: { state: kind },
      },
    );
    await using _screen = await open("telegram");
    await expect.poll(() => document.querySelector("[data-void-open-setup]")).not.toBeNull();
    document.querySelector<HTMLElement>("[data-void-open-setup]")!.click();
    await expect.element(page.getByRole("dialog").getByText(title)).toBeVisible();
    expect(page.getByPlaceholder("123456789:AAH…").query()).toBeNull();
    await page.getByRole("button", { name: button, exact: true }).click();
    await expect.poll(() => services.sent.map(({ path }) => path)).toContain("telegram/retry");
  });

  it("offers no Windows voice on Linux, and says when the window decides who is at the PC", async () => {
    using _services = fakeServices(FEATURES, {
      ...TELEGRAM,
      platform: "linux",
      presenceByWindow: true,
      settings: { ...TELEGRAM.settings, voiceEngine: "t3" },
    });
    await using _screen = await openTelegram();
    await expect.poll(outline).toEqual(TELEGRAM_PAGE.filter((title) => title !== "Who speaks"));
    expect(words(row("When to report")!)).toContain("another window in front for 3 minutes");
    await expect
      .poll(() => words(row("Speaking voice")!))
      .toContain("Until there is one, answers come as text only.");
    expect(words(document.body)).not.toContain("Windows");
  });

  it("sends to the extension host what belongs to it", async () => {
    using services = fakeServices();
    await using _screen = await openTelegram();
    await page.getByRole("switch", { name: "Quiet hours" }).click();
    await page
      .getByRole("switch", { name: "Keep the PC awake while threads run and I'm away" })
      .click();
    await expect
      .poll(() => services.sent.filter(({ path }) => path !== "telegram/voice/status"))
      .toEqual([
        { path: "extensions/telegram/options", body: { id: "quietHours", value: false } },
        { path: "extensions/telegram/options", body: { id: "keepAwake", value: false } },
      ]);
  });

  it("shows none of its settings while it is off", async () => {
    using _services = fakeServices(withChange("telegram", { enabled: false }));
    await using _screen = await open("telegram");
    await expect
      .poll(outline)
      .toEqual(["# Telegram Remote", "Telegram Remote", "# Setup", "Everything is in place"]);
  });

  it("offers what is not there yet without letting anyone choose it", async () => {
    using _services = fakeServices();
    await using _screen = await openTelegram();
    await page.getByRole("combobox", { name: "When to report", exact: true }).click();
    await expect
      .element(page.getByRole("option", { name: "Only threads I follow (coming soon)" }))
      .toHaveAttribute("aria-disabled", "true");
  });

  it("with a tab per thread explains the tabs and cleans them up", async () => {
    using services = fakeServices(FEATURES, {
      ...TELEGRAM,
      settings: { ...TELEGRAM.settings, view: "topic" },
      topics: { enabled: false, active: false },
    });
    await using _screen = await openTelegram();
    const at = TELEGRAM_PAGE.indexOf("How threads appear") + 1;
    await expect
      .poll(outline)
      .toEqual(TELEGRAM_PAGE.toSpliced(at, 0, "Remove tabs of finished threads"));
    expect(words(row("How threads appear")!)).toContain("Every thread gets its own tab");
    expect(words(row("How threads appear")!)).toContain("has not turned tabs on");
    row("Remove tabs of finished threads")!.querySelector("button")!.click();
    await expect
      .poll(() => services.sent.map(({ path }) => path))
      .toContain("telegram/topics/cleanup");
  });

  it("before it is paired shows what is missing and none of the settings", async () => {
    using _services = fakeServices(
      withChange("telegram", {
        ready: false,
        checks: [
          {
            id: "paired",
            title: { en: "Paired with your Telegram" },
            detail: { en: "Not paired yet." },
            required: true,
            state: "missing",
          },
        ],
      }),
      { ...TELEGRAM, owner: null, connection: { state: "not_paired" } },
    );
    await using _screen = await open("telegram");
    await expect
      .poll(outline)
      .toEqual([
        "# Telegram Remote",
        "Telegram Remote",
        "Not paired with your Telegram yet",
        "# Setup",
        "Still to set up: Paired with your Telegram",
      ]);
    // One button leads on, where the state is said; the setup below only names what is missing.
    expect(words(row("Not paired with your Telegram yet")!)).toContain("Pair");
    expect(page.getByRole("button", { name: "Set up" }).query()).toBeNull();
    expect(document.querySelector("[data-void-open-setup]")).toBeNull();
  });

  it("says what to check when another program uses the bot", async () => {
    using _services = fakeServices(FEATURES, {
      ...TELEGRAM,
      connection: { state: "conflict", reason: "webhook" },
    });
    await using _screen = await open("telegram");
    const conflict = "Another program or another PC is using this bot";
    await expect.poll(() => row(conflict)).toBeDefined();
    expect(words(row(conflict)!)).toContain("Only one program at a time");
    expect(words(row(conflict)!)).toContain("Remove webhook");
  });
});

describe("About Void Code", () => {
  it("leaves the version and the list of licences to T3 Code's rows", async () => {
    // "First steps" leads to the sidebar, which the panel finds around it in the app.
    await using _screen = await render(
      <SidebarProvider>
        <VoidAboutPanel />
      </SidebarProvider>,
    );
    expect(outline()).toEqual([
      "# About Void Code",
      "New in Void Code",
      "First steps",
      "Welcome animation",
      "Source code",
      "# Licenses",
      "Void Code",
      "T3 Code",
      "Token Optimizer and Clawd",
    ]);
    expect(document.querySelector('a[href*="open-source-licenses"]')).toBeNull();
    // The smoke test reads the version here.
    expect(document.querySelector("[data-void-about-version]")).not.toBeNull();
  });
});

describe("New in Void Code", () => {
  it("leads to the page of the feature that still has to be set up", async () => {
    using _services = fakeServices(
      withChange("telegram", { enabled: false, ready: false, checks: MISSING }),
    );
    const entries = [
      {
        version: "0.1.16-void.10",
        items: [
          {
            title: { en: "Answer from the phone" },
            text: { en: "Your threads reach you on Telegram." },
            extension: "telegram",
          },
        ],
      },
    ];
    await using screen = await render(
      <WhatsNewDialog entries={entries} onClose={() => undefined} />,
    );
    await page.getByRole("button", { name: "Set up" }).click();
    await expect.poll(() => screen.router?.state.location.pathname).toBe("/settings/telegram");
  });
});
