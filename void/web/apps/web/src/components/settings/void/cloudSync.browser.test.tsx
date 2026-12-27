// Cloud Sync's page, its setup and the choice of threads, in a real browser against an invented service
// (cloudSyncTestFixtures.ts): what one sees, and which orders the service gets for it.
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "../../../index.css";

import { render } from "../../../../test/render";
import { ensureLocalApi } from "~/localApi";
import { fakeCloud } from "./cloudSync.fakeService";
import { connected, IN_CLOUD, project, PROJECTS, reportOf, RUNNING } from "./cloudSyncTestFixtures";
import { ExtensionSettingsPage } from "./ExtensionSettingsPage";

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- only the windows of the system, which a test cannot open
vi.mock("~/localApi", { spy: true });

const PASSWORD = "four words in a row";
const words = (element: Element | null | undefined) =>
  (element?.textContent ?? "").replace(/\s+/g, " ").trim();
const rows = () =>
  [...document.querySelectorAll('section h2, [data-slot="settings-row"] h3')].map((element) =>
    element.tagName === "H2" ? `# ${words(element)}` : words(element),
  );
const status = () => document.querySelector<HTMLElement>("[data-void-cloud-status]");
const statusKind = () => status()?.dataset.voidCloudStatus;
const buttons = (inside: Element | null | undefined) =>
  [...(inside?.querySelectorAll("button") ?? [])].map(words);
const button = (name: string) => page.getByRole("button", { name, exact: true });
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');

const open = (locale?: string) =>
  render(<ExtensionSettingsPage id="cloud-sync" desktop />, locale ? { locale } : {});

/** Answers of the system, which only the desktop app has: the folder window, a question, the browser. */
function system(answers: { readonly folder?: string | null; readonly agree?: boolean } = {}) {
  const asked: string[] = [];
  const opened: string[] = [];
  let picked = 0;
  const real = ensureLocalApi();
  const spy = vi.mocked(ensureLocalApi).mockReturnValue({
    ...real,
    dialogs: {
      ...real.dialogs,
      pickFolder: async () => {
        picked += 1;
        return answers.folder ?? null;
      },
      confirm: async (text: string) => {
        asked.push(text);
        return answers.agree ?? true;
      },
    },
    shell: {
      ...real.shell,
      openExternal: async (url: string) => {
        opened.push(url);
      },
    },
  });
  return { asked, opened, picked: () => picked, [Symbol.dispose]: () => spy.mockRestore() };
}

/** The page asks how it stands when the window comes to the front. */
const lookAgain = () => window.dispatchEvent(new Event("focus"));

const openSetup = async () => {
  await expect.poll(statusKind).toBe("not_connected");
  status()!.querySelector("button")!.click();
  await expect.poll(() => document.querySelector('[data-void-setup="cloud-sync"]')).not.toBeNull();
};
const pick = (name: string) => page.getByRole("radio", { name, exact: true }).click();

describe("the page", () => {
  it("shows only the switch while it is off, and the way to the setup once it is on", async () => {
    using service = fakeCloud({}, { enabled: false });
    await using _screen = await open();
    await expect.poll(rows).toEqual(["# Cloud Sync", "Cloud Sync"]);
    expect(service.sent).toEqual([]);
    await page.getByRole("switch", { name: "Turn on Cloud Sync" }).click();
    await expect.poll(statusKind).toBe("not_connected");
    expect(buttons(status())).toEqual(["Set up"]);
  });

  it("has everything in its order once it is connected", async () => {
    using service = fakeCloud(connected({ report: reportOf({ waits: true }) }));
    service.now.report = reportOf();
    await using _screen = await open();
    await expect
      .poll(rows)
      .toEqual([
        "# Cloud Sync",
        "Cloud Sync",
        "Synced. Something is still to follow, see below.",
        "Only one way",
        "# Last sync",
        "# Projects",
        "Take all projects along",
        "Docs",
        "Garden plan",
        "Website",
        "# Good to know",
        "When are threads synced?",
        "Continued the same thread on both PCs?",
        "Files of threads without a project",
        "What does the agent remember on the other PC?",
        "Deleted a thread or a side chat?",
        "# Your cloud",
        "A folder in your cloud",
        "Disconnect",
      ]);
    expect(words(document.querySelector("[data-void-cloud-report]"))).toContain(
      "12 threads saved. 3 threads brought up to date.",
    );
    expect(words(document.body)).toContain("This PC is called “Laptop” on the others.");
  });

  it("syncs, shows how far it is, pauses, goes on and stops", async () => {
    using service = fakeCloud(connected());
    await using _screen = await open();
    await expect.poll(statusKind).toBe("never");
    await button("Sync now").click();
    await expect.poll(statusKind).toBe("running");
    expect(service.order("run")).toEqual({ kind: "sync" });
    expect(words(status())).toContain("48 of 148 threads · 220 MB · Build the start page");
    expect(status()!.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe(
      "32",
    );
    // One direction is no choice while it runs.
    expect(rows()).not.toContain("Only one way");
    await button("Pause").click();
    await expect.poll(() => words(status()!.querySelector("h3"))).toContain("Paused.");
    await button("Continue").click();
    await expect.poll(() => buttons(status())).toEqual(["Pause", "Stop"]);
    // The next button has the keyboard, not the one that is gone.
    expect(words(document.activeElement)).toBe("Pause");
    const live = status()!.querySelector('[role="status"]');
    await button("Stop").click();
    await expect.poll(statusKind).toBe("cancelled");
    expect(words(live)).toBe("The last sync was stopped");
    expect(status()!.querySelector('[role="status"]')).toBe(live);
    expect(service.sent.map(({ path }) => path)).toEqual(["run", "pause", "resume", "cancel"]);
  });

  it("only saves when that is asked", async () => {
    using service = fakeCloud(connected());
    await using _screen = await open();
    await button("Only save").click();
    await expect.poll(() => service.order("run")).toEqual({ kind: "save" });
  });

  it("goes on with a run that was cut off, or forgets it", async () => {
    using service = fakeCloud(
      connected({ unfinished: { kind: "save", paused: false, failed: null } }),
    );
    await using _screen = await open();
    await expect.poll(statusKind).toBe("interrupted");
    expect(buttons(status())).toEqual(["Stop", "Continue"]);
    await button("Continue").click();
    await expect.poll(statusKind).toBe("running");
    expect(service.sent.at(-1)?.path).toBe("resume");

    service.set({ running: null, unfinished: { kind: "save", paused: true, failed: null } });
    lookAgain();
    await expect.poll(statusKind).toBe("paused");
    await button("Stop").click();
    await expect.poll(statusKind).toBe("cancelled");
    expect(service.sent.at(-1)?.path).toBe("cancel");
  });

  const failure = (code: string, text: string, open = false) =>
    connected({
      report: reportOf({ kind: "fetch", end: "failed", error: { code, text }, headline: text }),
      unfinished: open ? { kind: "fetch", paused: false, failed: code } : null,
    });

  it("asks before it fetches without a safety copy", async () => {
    using service = fakeCloud(failure("no_space_for_backup", "There is not enough space."));
    using own = system();
    await using _screen = await open();
    await expect
      .poll(() => words(status()!.querySelector("h3")))
      .toBe("There is not enough space.");
    expect(buttons(status())).toEqual(["Fetch without the copy…", "Try again"]);
    await button("Fetch without the copy…").click();
    await expect.poll(() => service.order("run")).toEqual({ kind: "fetch", withoutBackup: true });
    expect(own.asked).toHaveLength(1);
  });

  it("offers the step that helps with an error", async () => {
    using service = fakeCloud(failure("offline", "The cloud cannot be reached.", true));
    await using _screen = await open();
    await expect.poll(() => buttons(status())).toEqual(["Continue"]);
    service.set(failure("full", "There is no space left in the cloud."));
    await userEvent.click(document.body);
    lookAgain();
    await expect.poll(() => buttons(status())).toEqual(["Try again"]);
    service.set(failure("denied", "The cloud refuses the sign-in."));
    lookAgain();
    await expect.poll(() => buttons(status())).toEqual(["Connect again"]);
    await button("Connect again").click();
    await expect.poll(() => words(dialog()?.querySelector("h2"))).toBe("Connect your cloud");
  });

  it("tries again when its notes could not be opened", async () => {
    using service = fakeCloud({ state: "error", error: { code: "other", text: "It broke." } });
    await using _screen = await open();
    await expect.poll(statusKind).toBe("broken");
    await button("Try again").click();
    await expect.poll(statusKind).toBe("not_connected");
    expect(service.sent.at(-1)?.path).toBe("retry");
  });

  it("says that the service does not answer only after a while", async () => {
    using service = fakeCloud(connected());
    service.now.silent = true;
    await using _screen = await open();
    await expect.poll(statusKind).toBe("starting");
    await expect.poll(statusKind, { timeout: 12_000 }).toBe("unreachable");
    service.now.silent = false;
    await button("Try again").click();
    await expect.poll(statusKind).toBe("never");
  });

  it("takes single projects out and gives one its folder", async () => {
    using service = fakeCloud(connected());
    service.now.projects = {
      ...PROJECTS,
      projects: [...PROJECTS.projects, project("blog", "Blog")],
    };
    using _own = system({ folder: "E:\\Garden" });
    await using _screen = await open();
    await page.getByRole("switch", { name: "Take all projects along" }).click();
    await expect
      .poll(() => service.order("selection"))
      .toEqual({ projects: ["website", "docs", "garden", "blog", null] });
    // The one of this PC says where it is and has nothing to choose.
    await expect.element(page.getByText("D:\\Projects\\Blog")).toBeVisible();
    expect(document.querySelector('[aria-label="Folder for Blog"]')).toBeNull();
    await page.getByRole("switch", { name: "Take Docs along" }).click();
    await expect
      .poll(() => service.order("selection"))
      .toEqual({ projects: ["website", "garden", "blog", null] });
    await page.getByRole("switch", { name: "Threads without a project" }).click();
    await expect
      .poll(() => service.order("selection"))
      .toEqual({ projects: ["website", "garden", "blog"] });

    await page.getByRole("combobox", { name: "Folder for Garden plan" }).click();
    await page.getByRole("option", { name: "Choose a folder…" }).click();
    await expect
      .poll(() => service.order("project"))
      .toEqual({ id: "garden", folder: "E:\\Garden" });
    await expect
      .element(page.getByRole("combobox", { name: "Folder for Garden plan" }))
      .toHaveTextContent("E:\\Garden");
    // Found by git: offered with its folder, but only taken with a yes.
    await expect
      .element(page.getByRole("combobox", { name: "Folder for Website" }))
      .toHaveTextContent("D:\\Projects\\Website");
    await button("Yes, use it").click();
    await expect
      .poll(() => service.order("project"))
      .toEqual({ id: "website", folder: "D:\\Projects\\Website", projectId: "website-here" });
  });

  it("disconnects only after asking, and says what is left to do by hand", async () => {
    using service = fakeCloud(connected({ cloud: { kind: "nextcloud" } }));
    {
      using own = system({ agree: false });
      await using _screen = await open();
      await button("Disconnect").click();
      await expect.poll(() => own.asked).toHaveLength(1);
      expect(service.order("disconnect")).toBeUndefined();
    }
    using _own = system();
    await using _screen = await open();
    await button("Disconnect").click();
    await expect.poll(statusKind).toBe("not_connected");
    expect(service.order("disconnect")).toEqual({});
  });
});

describe("the setup on the first PC", () => {
  it("finds the cloud folder, sets a password and saves", async () => {
    using service = fakeCloud();
    await using _screen = await open();
    await openSetup();
    await expect.element(page.getByText("C:\\Users\\ada\\OneDrive")).toBeVisible();
    await expect.element(button("Next")).toBeDisabled();
    await pick("OneDrive");
    await button("Next").click();
    await expect.element(page.getByRole("heading", { name: "Set a password" })).toBeVisible();
    expect(service.order("look")).toEqual({
      access: { kind: "folder", folder: "C:\\Users\\ada\\OneDrive" },
    });
    await expect
      .element(
        page.getByText("Without this password nobody gets to the data any more", { exact: false }),
      )
      .toBeVisible();
    await expect.element(page.getByLabelText("Name of this PC")).toHaveValue("Laptop");

    const connect = button("Connect");
    await page.getByLabelText("New password").fill("too short");
    await page.getByLabelText("Once more").fill("too short");
    await expect.element(connect).toBeDisabled();
    await page.getByLabelText("New password").fill(PASSWORD);
    await expect.element(page.getByText("The two are not the same yet.")).toBeVisible();
    await expect.element(connect).toBeDisabled();
    await page.getByLabelText("Once more").fill(PASSWORD);
    await page.getByLabelText("Name of this PC").fill("Study");
    await connect.click();
    await expect.element(page.getByRole("heading", { name: "Save your threads" })).toBeVisible();
    expect(service.order("connect")).toEqual({
      access: { kind: "folder", folder: "C:\\Users\\ada\\OneDrive" },
      password: PASSWORD,
      deviceName: "Study",
    });
    await expect
      .element(page.getByText("146 threads go to the cloud now, at most 1.1 GB.", { exact: false }))
      .toBeVisible();
    await button("Save threads").click();
    await expect.poll(dialog).toBeNull();
    expect(service.order("run")).toEqual({ kind: "save" });
    await expect.poll(statusKind).toBe("running");
  });

  it("takes any other folder", async () => {
    using service = fakeCloud();
    service.now.clouds = [];
    using _own = system({ folder: "\\\\nas\\ada" });
    await using _screen = await open();
    await openSetup();
    await button("Choose…").click();
    await expect.element(page.getByText("\\\\nas\\ada")).toBeVisible();
    await button("Next").click();
    await expect
      .poll(() => service.order("look"))
      .toEqual({ access: { kind: "folder", folder: "\\\\nas\\ada" } });
  });

  it("opens no window for whoever goes through the choices with the arrow keys", async () => {
    using service = fakeCloud();
    using own = system({ folder: "E:\\Sync" });
    await using _screen = await open();
    await openSetup();
    await pick("Google Drive");
    await userEvent.keyboard("{ArrowDown}");
    await expect.element(page.getByRole("radio", { name: "Another folder" })).toBeChecked();
    expect(own.picked()).toBe(0);
    await userEvent.keyboard("{ArrowDown}");
    await expect.element(page.getByLabelText("Address of your Nextcloud")).toBeVisible();
    await userEvent.keyboard("{ArrowUp}");
    await button("Next").click();
    await expect.element(page.getByText("E:\\Sync")).toBeVisible();
    expect(service.order("look")).toBeUndefined();
    await button("Next").click();
    await expect
      .poll(() => service.order("look"))
      .toEqual({ access: { kind: "folder", folder: "E:\\Sync" } });
  });

  it("says what waits when nothing can go along yet, and where the other PC may be", async () => {
    using service = fakeCloud();
    service.now.save = [{ id: "thread:b", selected: true, bytes: null, state: "busy" }];
    await using _screen = await open();
    await openSetup();
    await pick("OneDrive");
    await button("Next").click();
    await expect
      .element(page.getByText("Do you use Cloud Sync on another PC already?", { exact: false }))
      .toBeVisible();
    await page.getByLabelText("New password").fill(PASSWORD);
    await page.getByLabelText("Once more").fill(PASSWORD);
    await button("Connect").click();
    await expect
      .element(page.getByText("No thread can go along right now", { exact: false }))
      .toBeVisible();
  });

  it("stops a sign-in that has just begun when the window closes, and opens no browser", async () => {
    using service = fakeCloud();
    using own = system();
    await using _screen = await open();
    await openSetup();
    await pick("Nextcloud");
    await page.getByLabelText("Address of your Nextcloud").fill("cloud.example.com");
    using _held = service.hold("login");
    await button("Sign in with the browser").click();
    await expect.poll(() => service.order("login")).toBeDefined();
    await button("Later").click();
    await expect.poll(() => service.sent.at(-1)?.path).toBe("login/cancel");
    service.release();
    await openSetup();
    await expect.element(page.getByText("C:\\Users\\ada\\OneDrive")).toBeVisible();
    expect(own.opened).toEqual([]);
  });

  it("signs in to a Nextcloud in the browser, which can be cancelled", async () => {
    using service = fakeCloud();
    using own = system();
    await using _screen = await open();
    await openSetup();
    await pick("Nextcloud");
    await page.getByLabelText("Address of your Nextcloud").fill("cloud.example.com");
    await button("Sign in with the browser").click();
    await expect.poll(() => own.opened).toEqual(["https://cloud.example.com/login/v2/flow/abc"]);
    await button("Cancel").click();
    await expect.poll(() => service.sent.at(-1)?.path).toBe("login/cancel");
    await expect
      .element(page.getByLabelText("Address of your Nextcloud"))
      .toHaveValue("cloud.example.com");

    await button("Sign in with the browser").click();
    await expect.element(button("Open the page again")).toBeVisible();
    service.set({ login: { state: "granted", error: null } });
    await expect.element(page.getByRole("heading", { name: "Set a password" })).toBeVisible();
    expect(service.order("look")).toEqual({ access: { kind: "nextcloud" } });
  });

  it("says why the sign-in did not work, and closing takes it back", async () => {
    using service = fakeCloud();
    using _own = system();
    await using _screen = await open();
    await openSetup();
    await pick("Nextcloud");
    await page.getByLabelText("Address of your Nextcloud").fill("cloud.example.com");
    await button("Sign in with the browser").click();
    await expect.element(button("Open the page again")).toBeVisible();
    service.set({
      login: { state: "failed", error: { code: "expired", text: "The sign-in took too long." } },
    });
    await expect.element(page.getByText("The sign-in took too long.")).toBeVisible();
    await button("Later").click();
    await expect.poll(() => service.sent.at(-1)?.path).toBe("login/cancel");
  });

  it("asks before a password goes through the network unprotected", async () => {
    using service = fakeCloud();
    using own = system();
    service.now.refuse.look = { refuse: "insecure_local", text: "Not encrypted." };
    await using _screen = await open();
    await openSetup();
    await pick("Another server");
    await page.getByLabelText("Address", { exact: true }).fill("http://192.168.1.20/dav");
    await page.getByLabelText("User name").fill("ada");
    await expect.element(button("Next")).toBeDisabled();
    await page.getByLabelText("Password of the server").fill("secret");
    await button("Next").click();
    await expect.element(page.getByRole("heading", { name: "Set a password" })).toBeVisible();
    expect(own.asked).toHaveLength(1);
    const access = {
      kind: "webdav",
      address: "http://192.168.1.20/dav",
      name: "ada",
      password: "secret",
    };
    expect(service.sent.filter(({ path }) => path === "look").map(({ body }) => body)).toEqual([
      { access },
      { access: { ...access, localHttp: true } },
    ]);
  });

  it("does not connect when nobody agrees to that", async () => {
    using service = fakeCloud();
    using _own = system({ agree: false });
    service.now.refuse.look = { refuse: "insecure_local", text: "Not encrypted." };
    await using _screen = await open();
    await openSetup();
    await pick("Another server");
    await page.getByLabelText("Address", { exact: true }).fill("http://192.168.1.20/dav");
    await page.getByLabelText("User name").fill("ada");
    await page.getByLabelText("Password of the server").fill("secret");
    await button("Next").click();
    await expect.element(button("Next")).toBeEnabled();
    expect(service.sent.filter(({ path }) => path === "look")).toHaveLength(1);
  });

  it("offers a new start where the key in the cloud is broken", async () => {
    using service = fakeCloud();
    using own = system();
    service.now.refuse.look = { refuse: "altered", text: "The key in the cloud is damaged." };
    await using _screen = await open();
    await openSetup();
    await pick("OneDrive");
    await button("Next").click();
    await expect.element(page.getByText("The key in the cloud is damaged.")).toBeVisible();
    await button("Start anew…").click();
    await expect.element(page.getByRole("heading", { name: "Set a password" })).toBeVisible();
    expect(own.asked).toHaveLength(1);
    await page.getByLabelText("New password").fill(PASSWORD);
    await page.getByLabelText("Once more").fill(PASSWORD);
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => service.order("connect")).toMatchObject({ replaceVault: true });
  });

  it("turns it on first when it was switched off meanwhile", async () => {
    using service = fakeCloud();
    await using _screen = await open();
    await openSetup();
    service.now.extension = { ...service.now.extension, enabled: false };
    lookAgain();
    await expect.element(page.getByText("Cloud Sync is off.", { exact: false })).toBeVisible();
    await page.getByRole("dialog").getByRole("button", { name: "Turn on" }).click();
    await expect.element(page.getByRole("radio", { name: "OneDrive" })).toBeVisible();
  });
});

describe("the setup on the second PC", () => {
  it("asks for the password that is there and then what to fetch", async () => {
    using service = fakeCloud();
    service.now.vault = true;
    service.now.refuse.connect = { refuse: "wrong_password", text: "The password does not fit." };
    await using _screen = await open();
    await openSetup();
    await pick("OneDrive");
    await button("Next").click();
    await expect.element(page.getByRole("heading", { name: "Enter the password" })).toBeVisible();
    expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain("Once more");
    const password = page.getByLabelText("Your Cloud Sync password");
    await password.fill("not the right one");
    await button("Connect").click();
    await expect.element(page.getByText("The password does not fit.")).toBeVisible();
    await expect.element(button("Start anew…")).toBeVisible();
    // Ready to be typed again.
    await expect.element(password).toHaveFocus();
    await password.fill(PASSWORD);
    await expect.poll(() => words(dialog())).not.toContain("The password does not fit.");
    await button("Connect").click();
    await expect.element(page.getByRole("heading", { name: "Fetch threads" })).toBeVisible();
    await expect.element(page.getByText("16 threads from Office PC")).toBeVisible();
  });

  it("offers to begin with this PC when the cloud is still empty", async () => {
    using service = fakeCloud();
    service.now.vault = true;
    service.now.fetch = [];
    await using _screen = await open();
    await openSetup();
    await pick("OneDrive");
    await button("Next").click();
    await page.getByLabelText("Your Cloud Sync password").fill(PASSWORD);
    await button("Connect").click();
    service.now.refuse.run = { refuse: "offline", text: "The cloud cannot be reached." };
    await button("Save this PC's threads").click();
    await expect.element(page.getByText("The cloud cannot be reached.")).toBeVisible();
    service.sent.length = 0;
    await button("Save this PC's threads").click();
    await expect.poll(() => service.order("run")).toEqual({ kind: "save" });
    await expect.poll(dialog).toBeNull();
  });
});

describe("the choice of threads", () => {
  const openChoice = async () => {
    await button("Only fetch…").click();
    await expect.element(page.getByText("16 threads from Office PC")).toBeVisible();
  };
  const group = (id: string) =>
    document.querySelector<HTMLElement>(`[data-void-cloud-group="${id}"]`)!;
  const footer = () => words(dialog()!.querySelector('[data-slot="dialog-footer"]'));

  it("lists every project with its folder and what waits for one", async () => {
    using _service = fakeCloud(connected());
    await using _screen = await open();
    await openChoice();
    // Nothing here can fetch from git, so "Docs" asks for a folder like "Garden plan".
    expect(words(group("docs"))).toContain("Choose the folder of this project first.");
    expect(words(group("garden"))).toContain("Choose the folder of this project first.");
    expect(words(group("website"))).toContain("12 threads · project found on this PC");
    expect(words(group("website"))).toContain("1 continued on both PCs");
    await expect
      .element(page.getByRole("checkbox", { name: "Garden plan", exact: true }))
      .toBeDisabled();
    expect(footer()).toContain("13 threads, 67 MB.");
  });

  it("shows the threads of a project, a few first", async () => {
    using _service = fakeCloud(connected());
    await using _screen = await open();
    await openChoice();
    await button("Website 12 threads · project found on this PC · 1 continued on both PCs").click();
    await expect.element(page.getByText("Repair the search")).toBeVisible();
    expect(words(group("website"))).toContain("Continued on both PCs, comes as a second thread");
    expect(words(group("website"))).toContain("Newer state");
    expect(words(group("website"))).not.toContain("Here already");
    await button("Show 8 more").click();
    await expect.element(page.getByText("Small change 9")).toBeInTheDocument();
  });

  it("fetches everything without a list, and tells the folders before", async () => {
    using service = fakeCloud(connected());
    service.now.fetch = IN_CLOUD.filter(({ project: from }) => from?.id === "website");
    await using _screen = await open();
    await button("Only fetch…").click();
    await expect.element(button("Fetch threads")).toBeEnabled();
    await button("Fetch threads").click();
    await expect.poll(dialog).toBeNull();
    expect(service.sent.slice(-2)).toEqual([
      {
        path: "project",
        body: { id: "website", folder: "D:\\Projects\\Website", projectId: "website-here" },
      },
      { path: "run", body: { kind: "fetch" } },
    ]);
  });

  it("fetches only what is ticked, also something that was deleted here", async () => {
    using service = fakeCloud(connected());
    await using _screen = await open();
    await openChoice();
    await page.getByRole("checkbox", { name: "Website", exact: true }).click();
    await expect
      .element(page.getByText("What you leave out here comes along", { exact: false }))
      .toBeVisible();
    await page.getByRole("combobox", { name: "Folder for Garden plan" }).click();
    await page.getByRole("option", { name: "Without a project" }).click();
    await page.getByRole("button", { name: /^Without a project/ }).click();
    await page.getByRole("checkbox", { name: "Thrown away here" }).click();
    await button("Fetch threads").click();
    await expect.poll(dialog).toBeNull();
    expect(service.order("project")).toEqual({ id: "garden", folder: null });
    expect(service.order("run")).toEqual({
      kind: "fetch",
      threads: ["thread:5", "thread:6", "thread:7"],
    });
  });

  it("says so when everything is here, and when the look fails", async () => {
    using service = fakeCloud(connected());
    service.now.refuse.preview = { refuse: "offline", text: "The cloud cannot be reached." };
    service.now.fetch = IN_CLOUD.filter(({ state }) => state === "same");
    await using _screen = await open();
    await button("Only fetch…").click();
    await expect.element(page.getByText("The cloud cannot be reached.")).toBeVisible();
    await button("Try again").click();
    await expect
      .element(page.getByText("Everything in the cloud is on this PC already."))
      .toBeVisible();
    await button("Done").click();
    await expect.poll(dialog).toBeNull();
  });
});

describe("what the look noticed", () => {
  it("does not say that everything is here while a PC has not fully arrived", async () => {
    using service = fakeCloud(connected());
    service.now.notes = ["The newest state of “Office PC” has not fully arrived in the cloud yet."];
    service.now.fetch = [];
    await using _screen = await open();
    await button("Only fetch…").click();
    await expect.element(page.getByText("There is nothing to fetch right now.")).toBeVisible();
    await expect.element(page.getByText("has not fully arrived", { exact: false })).toBeVisible();
    service.now.notes = [];
    service.now.fetch = IN_CLOUD;
    await button("Try again").click();
    await expect.element(page.getByText("16 threads from Office PC")).toBeVisible();
  });
});

describe("in every window", () => {
  const SHORTEST = 320;
  /** Nothing sticks out to the side, and no button is cut off. */
  const fits = () => {
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(innerWidth);
    for (const element of document.querySelectorAll<HTMLElement>("button, input, h2, h3, p")) {
      const box = element.getBoundingClientRect();
      if (box.width === 0) continue;
      expect(box.right, words(element)).toBeLessThanOrEqual(innerWidth + 1);
      expect(box.left, words(element)).toBeGreaterThanOrEqual(-1);
    }
  };

  it.each([
    ["en", "light"],
    ["de", "dark"],
  ] as const)(`fits into ${SHORTEST} pixels in %s, %s`, async (locale, theme) => {
    const size = { width: innerWidth, height: innerHeight };
    await page.viewport(SHORTEST, 700);
    document.documentElement.classList.toggle("dark", theme === "dark");
    try {
      using service = fakeCloud(connected({ report: reportOf() }));
      service.now.report = reportOf();
      {
        await using _screen = await open(locale);
        await expect.poll(rows).toHaveLength(19);
        fits();
        service.set({ running: RUNNING });
        lookAgain();
        await expect.poll(statusKind).toBe("running");
        fits();
        service.set({ running: null });
        lookAgain();
        await expect.poll(statusKind).toBe("done");
        await page
          .getByRole("button", { name: locale === "de" ? "Nur holen…" : "Only fetch…" })
          .click();
        await expect
          .poll(() => document.querySelectorAll("[data-void-cloud-group]").length)
          .toBe(4);
        fits();
      }
      service.set({ connected: false, cloud: null, report: null });
      service.now.vault = false;
      await using _screen = await open(locale);
      await openSetup();
      await expect.poll(() => document.querySelectorAll('[role="radio"]').length).toBe(5);
      await page
        .getByRole("radio", { name: locale === "de" ? "Anderer Server" : "Another server" })
        .click();
      fits();
      await pick("OneDrive");
      await page.getByRole("button", { name: locale === "de" ? "Weiter" : "Next" }).click();
      await expect.poll(() => document.querySelectorAll('input[type="password"]').length).toBe(2);
      fits();
    } finally {
      document.documentElement.classList.remove("dark");
      await page.viewport(size.width, size.height);
    }
  });
});
