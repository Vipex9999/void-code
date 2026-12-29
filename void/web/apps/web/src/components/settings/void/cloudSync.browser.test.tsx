// Cloud Sync's page, its setup and the choice of threads, in a real browser against an invented service
// (cloudSyncTestFixtures.ts): what one sees, and which orders the service gets for it.
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "../../../index.css";

import { render } from "../../../../test/render";
import { ensureLocalApi } from "~/localApi";
import { toastManager } from "../../ui/toast";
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

  it("says on Linux that a keyring is missing, and goes on once there is one", async () => {
    using service = fakeCloud({ storage: "no_keyring" });
    await using _screen = await open();
    await expect.poll(statusKind).toBe("no_keyring");
    expect(words(status())).toContain("No keyring can be reached");
    expect(words(status())).toContain("turn on “Secret Service”");
    expect(buttons(status())).toEqual(["Check again"]);
    service.set({ storage: "ready" });
    await button("Check again").click();
    await expect.poll(statusKind).toBe("not_connected");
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
        "Password",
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

  it("says that the keyring may still have the sign-in, until that is gone", async () => {
    using service = fakeCloud(connected());
    service.now.keyringAway = true;
    using _own = system();
    using said = vi.spyOn(toastManager, "add");
    await using _screen = await open();
    await button("Disconnect").click();
    await expect.poll(statusKind).toBe("not_connected");
    expect(said).toHaveBeenLastCalledWith(
      expect.objectContaining({
        type: "warning",
        description: expect.stringContaining("Your keyring did not answer"),
      }),
    );
    expect(words(status())).toContain("deletes the old sign-in from it as soon as it can");
    service.set({ leftover: false });
    window.dispatchEvent(new Event("focus"));
    await expect.poll(() => words(status())).toContain("Choose your cloud and a password");
  });
});

describe("another password", () => {
  const openDialog = async () => {
    await button("Change password…").click();
    await expect.element(page.getByRole("heading", { name: "Change the password" })).toBeVisible();
  };
  const type = async (password: string) => {
    await page.getByLabelText("New password").fill(password);
    await page.getByLabelText("Once more").fill(password);
  };

  it("is set without the old one, and says what that means on the other PCs", async () => {
    using service = fakeCloud(connected());
    using said = vi.spyOn(toastManager, "add");
    await using _screen = await open();
    await openDialog();
    expect(words(dialog())).toContain("Your other PCs stay connected");
    const change = button("Change password");
    await expect.element(change).toBeDisabled();
    await type("too short");
    await expect.element(change).toBeDisabled();
    await type(PASSWORD);
    service.now.refuse.password = { refuse: "offline", text: "The cloud cannot be reached." };
    await change.click();
    await expect.element(page.getByText("The cloud cannot be reached.")).toBeVisible();
    await change.click();
    await expect.poll(dialog).toBeNull();
    expect(service.order("password")).toEqual({ password: PASSWORD });
    expect(said).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ type: "success", title: "Password changed" }),
    );
  });

  it("says that nobody knows yet which one counts, until the next sync", async () => {
    using service = fakeCloud(connected({ passwordOpen: true }));
    using said = vi.spyOn(toastManager, "add");
    await using _screen = await open();
    await expect
      .element(page.getByText("The last change did not come to an end.", { exact: false }))
      .toBeVisible();
    // The window says it when it is closed before the answer is there.
    service.now.refuse.password = { refuse: "password_unsure", text: "Keep both passwords." };
    await openDialog();
    await type(PASSWORD);
    using _held = service.hold("password");
    await button("Change password").click();
    await button("Cancel").click();
    await expect.poll(dialog).toBeNull();
    service.release();
    await expect
      .poll(() => said.mock.calls)
      .toMatchObject([[{ type: "error", description: "Keep both passwords." }]]);
  });

  it("cannot be set while something runs", async () => {
    using _service = fakeCloud(connected({ running: RUNNING }));
    await using _screen = await open();
    await expect.element(button("Change password…")).toBeDisabled();
  });
});

describe("two folders in the cloud", () => {
  const twins = ["Void Code (1)"];
  const notice = () => document.querySelector("[data-void-cloud-twins]");

  it("says so on the page instead of a green dot, with every step out of it", async () => {
    using _service = fakeCloud(connected({ report: reportOf(), twins }));
    await using _screen = await open();
    await expect
      .poll(() => words(status()?.querySelector("h3")))
      .toBe("Synced, but your cloud has two folders. See below.");
    expect(words(notice())).toContain("your cloud also has “Void Code (1)”");
    expect(notice()!.querySelectorAll("li")).toHaveLength(5);
    await button("Choose another folder…").click();
    await expect.element(page.getByRole("heading", { name: "Connect your cloud" })).toBeVisible();
  });

  it("says so in the setup and where threads are missing", async () => {
    using service = fakeCloud({ twins });
    service.now.vault = true;
    service.now.fetch = [];
    await using _screen = await open();
    await openSetup();
    await pick("Google Drive");
    await button("Next").click();
    await expect.poll(() => words(notice())).toContain("“Void Code (1)”");
    expect(notice()!.querySelector("ol")!.getBoundingClientRect().height).toBe(0);
    await button("What to do").click();
    await expect.element(page.getByText("delete the old folders", { exact: false })).toBeVisible();
    await page.getByLabelText("Your Cloud Sync password").fill(PASSWORD);
    await button("Connect").click();
    await expect
      .element(page.getByText("There are no threads in the cloud yet.", { exact: false }))
      .toBeVisible();
    expect(words(dialog()!.querySelector("[data-void-cloud-twins]"))).toContain("“Void Code (1)”");
  });
});

describe("a forgotten password", () => {
  const begin = async (service: ReturnType<typeof fakeCloud>, wrong = true) => {
    service.now.vault = true;
    if (service.now.state.connected) await button("Change").click();
    else await openSetup();
    await pick("OneDrive");
    await button("Next").click();
    if (!wrong) return;
    service.now.refuse.connect = { refuse: "wrong_password", text: "The password does not fit." };
    await page.getByLabelText("Your Cloud Sync password").fill("not the right one");
    await button("Connect").click();
    await expect.element(page.getByText("The password does not fit.")).toBeVisible();
  };
  const anew = button("Start anew");
  const newPassword = async () => {
    await page.getByLabelText("New password").fill(PASSWORD);
    await page.getByLabelText("Once more").fill(PASSWORD);
    await button("Connect").click();
  };
  const access = { kind: "folder", folder: "C:\\Users\\ada\\OneDrive" };
  const only = () => document.querySelectorAll("[data-void-cloud-only]").length;

  it("is no loss on a PC that has the key: it sets another one", async () => {
    using service = fakeCloud(connected());
    service.now.known = true;
    await using _screen = await open();
    await begin(service, false);
    await button("Set a new password…").click();
    await expect.element(page.getByRole("heading", { name: "Set a new password" })).toBeVisible();
    await newPassword();
    await expect.element(page.getByRole("heading", { name: "Fetch threads" })).toBeVisible();
    expect(service.order("connect")).toEqual({
      access,
      password: PASSWORD,
      deviceName: "Laptop",
      reset: true,
    });
  });

  it("offers to fetch what only the cloud has before a new start", async () => {
    using service = fakeCloud(connected());
    service.now.known = true;
    service.now.fetch = IN_CLOUD.filter(({ project: from }) => from?.id === "website");
    await using _screen = await open();
    await begin(service, false);
    await button("Start anew…").click();
    await expect
      .element(
        page.getByText("12 threads in the cloud are missing on this PC, or are newer there:"),
      )
      .toBeVisible();
    expect(only()).toBe(5);
    expect(words(dialog())).toContain("and 7 more");
    // Nobody gets past it without having read that.
    await expect.element(anew).toBeDisabled();
    await button("Fetch them first").click();
    await expect.element(page.getByText("12 threads from Office PC")).toBeVisible();
    const website = page.getByRole("checkbox", { name: "Website", exact: true });
    await website.click();
    await expect
      .element(page.getByText("What you leave out here is deleted by the new start."))
      .toBeVisible();
    await website.click();
    await button("Fetch threads").click();
    await expect.element(page.getByText("Fetching threads: 48 of 148")).toBeVisible();
    // It broke off half way: what is left is still said, and why.
    service.now.fetch = service.now.fetch.map((one, index) =>
      index > 0 ? { ...one, state: "same" } : one,
    );
    service.end(
      reportOf({
        kind: "fetch",
        end: "failed",
        error: { code: "offline", text: "The cloud cannot be reached." },
      }),
    );
    await expect
      .element(page.getByText("1 thread in the cloud is missing on this PC, or is newer there:"))
      .toBeVisible();
    expect(words(dialog())).toContain("The cloud cannot be reached.");
    await expect.element(anew).toBeDisabled();
    await button("Fetch them first").click();
    await button("Fetch threads").click();
    await expect.poll(() => service.now.state.running?.kind).toBe("fetch");
    service.now.fetch = service.now.fetch.map((one) => ({ ...one, state: "same" }));
    service.end(reportOf({ kind: "fetch" }));
    await expect
      .element(page.getByText("Everything in the cloud is on this PC, too. Nothing gets lost."))
      .toBeVisible();
    await anew.click();
    await expect.element(page.getByRole("heading", { name: "Set a password" })).toBeVisible();
    // Another PC was quicker: back to the look.
    service.now.refuse.connect = { refuse: "more_came", text: "Another PC has saved meanwhile." };
    await newPassword();
    await expect.element(page.getByText("Another PC has saved meanwhile.")).toBeVisible();
    await button("Look again").click();
    await expect.element(page.getByText("Nothing gets lost.", { exact: false })).toBeVisible();
    await anew.click();
    await newPassword();
    await expect.element(page.getByRole("heading", { name: "Save your threads" })).toBeVisible();
    expect(service.order("connect")).toEqual({
      access,
      password: PASSWORD,
      deviceName: "Laptop",
      replaceVault: true,
      unseen: false,
    });
  });

  it("does not promise anything while a PC has not fully arrived or the look fails", async () => {
    using service = fakeCloud(connected());
    service.now.known = true;
    service.now.fetch = [];
    service.now.notes = ["The newest state of “Office PC” has not fully arrived in the cloud yet."];
    await using _screen = await open();
    await begin(service, false);
    service.now.refuse.preview = { refuse: "offline", text: "The cloud cannot be reached." };
    await button("Start anew…").click();
    await expect.element(page.getByText("The cloud cannot be reached.")).toBeVisible();
    await expect.element(anew).toBeDisabled();
    await button("Try again").click();
    await expect.element(page.getByText("has not fully arrived", { exact: false })).toBeVisible();
    expect(words(dialog())).not.toContain("Nothing gets lost.");
    await expect.element(anew).toBeDisabled();
    await page.getByRole("checkbox").click();
    await anew.click();
    await newPassword();
    await expect
      .poll(() => service.order("connect"))
      .toMatchObject({ replaceVault: true, unseen: false });
  });

  it("points a PC without the key to one that is still connected, before anything is deleted", async () => {
    using service = fakeCloud();
    service.now.changed = true;
    await using _screen = await open();
    await begin(service);
    expect(words(dialog())).toContain("The password of this cloud was changed before");
    expect(words(dialog())).toContain("A PC that is still connected can set a new password");
    expect(buttons(dialog())).not.toContain("Set a new password…");
    await button("Start anew…").click();
    await expect
      .element(page.getByText("Is one of your PCs still connected?", { exact: false }))
      .toBeVisible();
    expect(service.order("preview")).toBeUndefined();
    await expect.element(anew).toBeDisabled();
    await button("Back").click();
    await expect.element(page.getByRole("heading", { name: "Enter the password" })).toBeVisible();
  });

  it("says that the new password is needed when another PC has started anew", async () => {
    const error = { code: "other_vault", text: "Somebody started anew." };
    using service = fakeCloud(connected({ report: reportOf({ end: "failed", error }) }));
    service.now.vault = true;
    await using _screen = await open();
    await button("Connect again").click();
    await pick("OneDrive");
    await button("Next").click();
    await expect
      .element(page.getByText("Enter the password that was set there.", { exact: false }))
      .toBeVisible();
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
    service.now.refuse.look = { refuse: "altered", text: "The key in the cloud is damaged." };
    await using _screen = await open();
    await openSetup();
    await pick("OneDrive");
    await button("Next").click();
    await expect.element(page.getByText("The key in the cloud is damaged.")).toBeVisible();
    await button("Start anew…").click();
    // It may only be on its way.
    await expect
      .element(page.getByText("Wait first until your cloud is done on this PC", { exact: false }))
      .toBeVisible();
    await expect.element(button("Start anew")).toBeDisabled();
    await page.getByRole("checkbox").click();
    await button("Start anew").click();
    await expect.element(page.getByRole("heading", { name: "Set a password" })).toBeVisible();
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
        await expect.poll(rows).toHaveLength(20);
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
        await page.getByRole("button", { name: locale === "de" ? "Abbrechen" : "Cancel" }).click();
        await expect.poll(dialog).toBeNull();
        service.set({ twins: ["Void Code (1)"], passwordOpen: true });
        lookAgain();
        await expect.poll(rows).toHaveLength(21);
        fits();
        await page
          .getByRole("button", { name: locale === "de" ? "Passwort ändern…" : "Change password…" })
          .click();
        await expect.poll(() => document.querySelectorAll('input[type="password"]').length).toBe(2);
        fits();
        await page.getByRole("button", { name: locale === "de" ? "Abbrechen" : "Cancel" }).click();
        await expect.poll(dialog).toBeNull();
        service.now.vault = service.now.known = true;
        await page
          .getByRole("button", { name: locale === "de" ? "Ändern" : "Change", exact: true })
          .click();
        await pick("OneDrive");
        await page.getByRole("button", { name: locale === "de" ? "Weiter" : "Next" }).click();
        await page
          .getByRole("button", { name: locale === "de" ? "Neu anfangen…" : "Start anew…" })
          .click();
        await expect.poll(() => document.querySelectorAll("[data-void-cloud-only]").length).toBe(5);
        fits();
      }
      service.set({ connected: false, cloud: null, report: null, twins: [], passwordOpen: false });
      service.now.vault = service.now.known = false;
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
