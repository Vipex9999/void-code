// The page Skills & Plugins against the example answers of its service (fixtures/skills.json), in a real browser.
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render, stubGlobal } from "../../../../../test/render";
import "../../../../index.css";
import { toastManager } from "../../../ui/toast";
import fixtures from "./fixtures/skills.json";
import { SkillsPanel } from "./SkillsPanel";

type Answer = object | ((body: unknown, url: URL) => object);

// The question about taking the skills over is already answered; its own tests ask it again.
const open = fixtures["GET /v1/skills"];
const first = { ...open, setup: { state: "declined", backupAt: null } };

/** The service for one test: what it answers for "GET ", "POST switch" …, what it was asked, and the messages shown. */
function service(initial: Readonly<Record<string, Answer>> = { "GET ": first }) {
  const answers: Record<string, Answer> = { ...initial };
  const asked: { readonly route: string; readonly body: unknown }[] = [];
  const toasts: object[] = [];
  const spy = vi.spyOn(toastManager, "add").mockImplementation((toast) => {
    toasts.push(toast);
    return "toast";
  });
  const network = stubGlobal("fetch", async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    const route = `${init?.method ?? "GET"} ${url.pathname.replace(/^\/v1\/skills\/?/, "")}`;
    const body: unknown = init?.body ? JSON.parse(String(init.body)) : null;
    asked.push({ route, body });
    const answer = answers[route];
    if (!answer) throw new TypeError("Failed to fetch");
    return Response.json(typeof answer === "function" ? answer(body, url) : answer);
  });
  return {
    answers,
    toasts,
    asks: (route: string) => asked.filter((entry) => entry.route === route),
    [Symbol.dispose]() {
      network[Symbol.dispose]();
      spy.mockRestore();
      window.localStorage.removeItem("void:skills-setup");
    },
  };
}

/** An element with these words in it, among others. */
const text = (words: string) => page.getByText(words, { exact: false });
const row = (id: string) => page.getByRole("switch", { name: `Turn on ${id}`, exact: true });

describe("the list", () => {
  // This one first: a later test finds the last known list, as the page does when it is opened again.
  it("says when its service does not answer, and tries again on request", async () => {
    using host = service({});
    await using _screen = await render(<SkillsPanel desktop />);
    await expect.element(text("Void Code's service didn't answer")).toBeVisible();
    const again = page.getByRole("button", { name: "Try again" }).element() as HTMLElement;
    host.answers["GET "] = first;
    // At once: the page also asks by itself when its window gets the focus, and the button is gone then.
    again.click();
    await expect.element(text("15 of 19 on")).toBeVisible();
  });

  it("is empty with words, not with a blank page", async () => {
    using _host = service({ "GET ": { ...first, skills: [], plugins: [], problems: [] } });
    await using _screen = await render(<SkillsPanel desktop />);
    await expect.element(text("No skills yet")).toBeVisible();
  });

  it("searches, and leads back when nothing is found", async () => {
    using _host = service();
    await using _screen = await render(<SkillsPanel desktop />);
    await page.getByRole("searchbox", { name: "Search skills" }).fill("sourdough");
    await expect.element(text("1 shown")).toBeInTheDocument();
    await page.getByRole("searchbox", { name: "Search skills" }).fill("nothing like it");
    await page.getByRole("button", { name: "Show all skills" }).click();
    await expect.element(text("19 shown")).toBeInTheDocument();
  });

  it("switches a skill off and shows what the service then says", async () => {
    using host = service();
    host.answers["POST switch"] = () => {
      host.answers["GET "] = {
        ...first,
        skills: first.skills.map((skill) =>
          skill.name === "docx" ? { ...skill, on: false, loaded: false } : skill,
        ),
      };
      return { ok: true, results: [{ id: "claude-cloud:docx", ok: true, error: null }] };
    };
    await using _screen = await render(<SkillsPanel desktop />);
    await row("docx").click();
    await expect.element(text("14 of 19 on")).toBeVisible();
    await expect.element(row("docx")).not.toBeChecked();
    expect(host.asks("POST switch")[0]?.body).toEqual({ ids: ["claude-cloud:docx"], on: false });
    expect(host.toasts).toEqual([]);
  });

  it("goes back and says why when a switch did not work", async () => {
    using host = service();
    host.answers["POST switch"] = {
      ok: true,
      results: [{ id: "claude-cloud:docx", ok: false, error: "settings-unreadable" }],
    };
    await using _screen = await render(<SkillsPanel desktop />);
    await row("docx").click();
    await vi.waitFor(() => expect(host.toasts).toHaveLength(1));
    expect(host.toasts[0]).toMatchObject({
      type: "error",
      title: "Couldn't switch docx",
      description: "Claude's settings file is damaged. Void Code leaves it as it is.",
    });
    await expect.element(row("docx")).toBeChecked();
  });

  it("changes nothing while skills are being taken over", async () => {
    using _host = service({
      "GET ": fixtures["GET /v1/skills (counting, while skills are being taken over)"],
    });
    await using _screen = await render(<SkillsPanel desktop />);
    await expect.element(text("Counting uses…")).toBeVisible();
    await expect.element(text("Skills are being taken over: 1 of 3")).toBeVisible();
    await expect.element(row("bread-baking")).toHaveAttribute("aria-disabled", "true");
  });
});

describe("the plugins", () => {
  it("show what they bring, and Void Code's own ones lead to their page", async () => {
    using _host = service();
    await using _screen = await render(<SkillsPanel desktop />);
    await page.getByRole("tab", { name: /Plugins/ }).click();
    await page.getByRole("button", { name: "bookshop", exact: true }).click();
    await expect.element(text("mail, warehouse")).toBeVisible();
    await expect
      .element(page.getByRole("link", { name: "Open Token Optimizer" }))
      .toHaveAttribute("href", "/settings/token-optimizer");
    expect(row("Token Optimizer").query()).toBeNull();
  });
});

describe("turning off what is unused", () => {
  it("asks first, and only turns off what is ticked", async () => {
    using host = service();
    host.answers["POST switch"] = (body) => ({
      ok: true,
      results: (body as { ids: string[] }).ids.map((id) => ({ id, ok: true, error: null })),
    });
    await using _screen = await render(<SkillsPanel desktop />);
    await page.getByRole("button", { name: "Turn off unused …" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("checkbox", { name: /find-skills/ }).click();
    expect(host.asks("POST switch")).toEqual([]);
    await dialog.getByRole("button", { name: /^Turn off \d+$/ }).click();
    await expect.element(dialog).not.toBeInTheDocument();
    const { ids, on } = host.asks("POST switch")[0]!.body as { ids: string[]; on: boolean };
    expect(on).toBe(false);
    expect(ids).toContain("bookshop@synced");
    expect(ids).not.toContain("claude-own:find-skills");
    expect(ids).not.toContain("door-guard@synced");
  });
});

describe("the details of a skill", () => {
  const item = fixtures["GET /v1/skills/item?id=claude-own%3Abird-calls"];
  const openSkill = async () => {
    const screen = await render(<SkillsPanel desktop />);
    await page.getByRole("button", { name: "bird-calls", exact: true }).first().click();
    return screen;
  };
  const field = page.getByRole("textbox", { name: "Text of bird-calls" });
  const button = (name: string) => page.getByRole("button", { name, exact: true });

  it("shows the text without running what is in it", async () => {
    using _host = service({
      "GET ": first,
      "GET item": { ...item, markdown: `${item.markdown}\n<button>Not a button</button>` },
    });
    await using _screen = await openSkill();
    await expect.element(page.getByRole("heading", { name: "Bird calls" })).toBeVisible();
    await expect.element(text("Not a button")).toBeVisible();
    expect(button("Not a button").query()).toBeNull();
    await expect.element(text("Text changed")).toBeVisible();
  });

  it("saves the edited text and names the one it started from", async () => {
    using host = service({ "GET ": first, "GET item": item });
    host.answers["POST save"] = fixtures["POST /v1/skills/save"];
    await using _screen = await openSkill();
    await button("Edit").click();
    await expect.element(button("Save")).toBeDisabled();
    await field.fill("# New text");
    await button("Save").click();
    await expect.element(field).not.toBeInTheDocument();
    expect(host.asks("POST save")[0]?.body).toEqual({
      id: "claude-own:bird-calls",
      markdown: "# New text",
      baseHash: item.hash,
    });
  });

  it("overwrites nothing when another program changed it, and keeps what was written here", async () => {
    using host = service({ "GET ": first, "GET item": item });
    host.answers["POST save"] = fixtures["POST /v1/skills/save (changed meanwhile, status 409)"];
    await using _screen = await openSkill();
    await button("Edit").click();
    await field.fill("# Mine");
    await button("Save").click();
    await expect.element(text("nothing was saved")).toBeVisible();
    await expect.element(field).toHaveValue("# Mine");
    await expect.element(button("Save")).toBeDisabled();
    host.answers["GET item"] = { ...item, markdown: "# Theirs", hash: "other" };
    await button("Load the new text").click();
    await expect.element(page.getByRole("heading", { name: "Theirs" })).toBeVisible();
    expect(host.asks("POST save")).toHaveLength(1);
  });

  it("says that a text is too long, and keeps it in the field", async () => {
    using host = service({ "GET ": first, "GET item": item });
    host.answers["POST save"] = fixtures["POST /v1/skills/save (too long, status 413)"];
    await using _screen = await openSkill();
    await button("Edit").click();
    await field.fill("# Very long");
    await button("Save").click();
    await expect.element(text("too long to be saved")).toBeVisible();
    await expect.element(field).toHaveValue("# Very long");
    // Shortened, it can be saved right away.
    host.answers["POST save"] = fixtures["POST /v1/skills/save"];
    await field.fill("# Short");
    await button("Save").click();
    await expect.element(field).not.toBeInTheDocument();
  });

  it("asks before it throws away an edited text", async () => {
    using _host = service({ "GET ": first, "GET item": item });
    await using _screen = await openSkill();
    await button("Edit").click();
    await field.fill("# Mine");
    await button("Close").click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Cancel" }).click();
    await expect.element(field).toHaveValue("# Mine");
    await button("Close").click();
    await button("Discard").click();
    await expect.element(field).not.toBeInTheDocument();
  });

  it("puts a skill away only after a question, and offers the way back", async () => {
    using host = service({ "GET ": first, "GET item": item });
    host.answers["POST archive"] = fixtures["POST /v1/skills/archive"];
    host.answers["POST undo"] = fixtures["POST /v1/skills/undo"];
    await using _screen = await openSkill();
    await button("Put away …").click();
    expect(host.asks("POST archive")).toEqual([]);
    await button("Put away").click();
    await vi.waitFor(() => expect(host.toasts).toHaveLength(1));
    const [toast] = host.toasts as { title: string; actionProps: { onClick: () => void } }[];
    expect(toast?.title).toBe("bird-calls is put away");
    toast?.actionProps.onClick();
    await vi.waitFor(() => expect(host.asks("POST undo")[0]?.body).toEqual({ changeId: "c5" }));
  });

  it("closes the message about it once the skill is back from the archive", async () => {
    using host = service({ "GET ": first, "GET item": item });
    const archived = fixtures["POST /v1/skills/archive"];
    host.answers["POST archive"] = () => {
      const { changeId } = archived;
      const entry = { name: "bird-calls", source: "claude-own", at: first.scannedAt, changeId };
      host.answers["GET "] = { ...first, archived: [entry] };
      return archived;
    };
    host.answers["POST undo"] = fixtures["POST /v1/skills/undo"];
    const close = vi.spyOn(toastManager, "close").mockImplementation(() => {});
    try {
      await using _screen = await openSkill();
      await button("Put away …").click();
      await button("Put away").click();
      await page.getByRole("button", { name: "Archived (1)" }).click();
      expect(close).not.toHaveBeenCalled();
      await page.getByRole("button", { name: "Bring back bird-calls", exact: true }).click();
      await vi.waitFor(() => expect(close).toHaveBeenCalledExactlyOnceWith("toast"));
    } finally {
      close.mockRestore();
    }
  });

  it("only shows a skill from claude.ai", async () => {
    using host = service();
    const docx = first.skills.find(({ name }) => name === "docx")!;
    host.answers["GET item"] = { ...item, skill: docx, history: [] };
    await using _screen = await render(<SkillsPanel desktop />);
    await button("docx").click();
    await expect.element(text("comes from claude.ai")).toBeVisible();
    expect(button("Edit").query()).toBeNull();
    expect(button("Put away …").query()).toBeNull();
  });
});

describe("archived skills", () => {
  const section = page.getByRole("button", { name: "Archived (2)" });
  const bring = page.getByRole("button", { name: "Bring back seed-catalog", exact: true });

  it("wait closed below the list, and only where there are some", async () => {
    using _host = service();
    await using _screen = await render(<SkillsPanel desktop />);
    await expect.element(section).toHaveAttribute("aria-expanded", "false");
    expect(bring.query()).toBeNull();
    await section.click();
    await expect.element(bring).toBeVisible();
    await expect.element(text("seed-catalog")).toBeVisible();
    // Nothing is ever deleted for good from here.
    expect(page.getByRole("button", { name: /delete/i }).query()).toBeNull();
  });

  it("are not shown when there are none", async () => {
    using _host = service({ "GET ": { ...first, archived: [] } });
    await using _screen = await render(<SkillsPanel desktop />);
    await expect.element(text("15 of 19 on")).toBeVisible();
    expect(page.getByRole("button", { name: /^Archived/ }).query()).toBeNull();
  });

  it("stay reachable when no skill is left", async () => {
    using _host = service({ "GET ": { ...first, skills: [] } });
    await using _screen = await render(<SkillsPanel desktop />);
    await expect.element(text("No skills yet")).toBeVisible();
    await expect.element(section).toBeVisible();
  });

  it("come back on request, and open their folder", async () => {
    using host = service();
    host.answers["POST open-folder"] = fixtures["POST /v1/skills/open-folder"];
    host.answers["POST undo"] = () => {
      host.answers["GET "] = {
        ...first,
        archived: first.archived.filter(({ name }) => name !== "seed-catalog"),
      };
      return fixtures["POST /v1/skills/undo"];
    };
    await using _screen = await render(<SkillsPanel desktop />);
    await section.click();
    await page.getByRole("button", { name: "Open folder of seed-catalog" }).click();
    await vi.waitFor(() =>
      expect(host.asks("POST open-folder")[0]?.body).toEqual({ changeId: "c3" }),
    );
    await bring.click();
    await expect.element(page.getByRole("button", { name: "Archived (1)" })).toBeVisible();
    expect(host.asks("POST undo")[0]?.body).toEqual({ changeId: "c3" });
    expect(host.toasts).toEqual([{ type: "success", title: "seed-catalog is back" }]);
  });

  it("stay listed and say why when they cannot come back", async () => {
    using host = service();
    host.answers["POST undo"] = { ok: false, error: "name-taken" };
    await using _screen = await render(<SkillsPanel desktop />);
    await section.click();
    await bring.click();
    await vi.waitFor(() => expect(host.toasts).toHaveLength(1));
    expect(host.toasts[0]).toMatchObject({
      type: "error",
      title: "Couldn't bring seed-catalog back",
      description: "There is already a skill with this name in that place.",
    });
    await expect.element(bring).toBeEnabled();
  });
});

describe("discovering skills", () => {
  const start = fixtures["GET /v1/skills/discover?q=&lang=en"];
  const hits = fixtures["GET /v1/skills/discover?q=pdf&lang=en"];
  const report = fixtures["POST /v1/skills/discover/preview"];
  const inTheWay =
    fixtures[
      "POST /v1/skills/discover/preview (with something to know, and one of that name is there)"
    ];
  const file = fixtures["GET /v1/skills/discover/file?token=…&path=SKILL.md"];
  const forgotten = fixtures["POST /v1/skills/discover/forget"];
  const search = page.getByRole("searchbox", { name: "Search skills to install" });
  const dialog = page.getByRole("dialog");
  const button = (name: string) => dialog.getByRole("button", { name, exact: true });
  const [pdf] = start.skills;
  const discover = (more: Readonly<Record<string, Answer>> = {}) =>
    service({
      "GET ": first,
      "GET discover": start,
      "GET discover/file": file,
      "POST discover/forget": forgotten,
      "POST discover/preview": report,
      ...more,
    });
  const lookAt = async (props: Partial<Parameters<typeof SkillsPanel>[0]> = {}) => {
    const screen = await render(<SkillsPanel desktop tab="discover" {...props} />);
    await page.getByRole("button", { name: `Install ${pdf!.title}`, exact: true }).click();
    return screen;
  };

  it("offers a few to start with, and says which ones are there", async () => {
    using _host = discover();
    await using _screen = await render(<SkillsPanel desktop />);
    await page.getByRole("tab", { name: "Discover" }).click();
    await expect.element(text("Good to start with")).toBeVisible();
    // docx is there as claude.ai's copy.
    await expect.element(text("There already, from claude.ai")).toBeVisible();
    const docx = start.skills.find(({ name }) => name === "docx")!;
    expect(
      page.getByRole("button", { name: `Install ${docx.title}`, exact: true }).query(),
    ).toBeNull();
  });

  it("searches on this computer alone, and shows what of it is there", async () => {
    using host = discover();
    await using _screen = await render(<SkillsPanel desktop tab="discover" />);
    await expect.element(text("Good to start with")).toBeVisible();
    host.answers["GET discover"] = hits;
    await search.fill("bird pdf");
    await expect.element(text("2 hits")).toBeVisible();
    await expect.element(text("What you type stays here")).toBeVisible();
    host.answers["GET discover"] = { ...hits, found: 0, skills: [] };
    await search.fill("bird");
    await expect.element(text("There is nothing for this yet.")).toBeVisible();
    await expect.element(page.getByRole("heading", { name: "You have already" })).toBeVisible();
    await page.getByRole("button", { name: "Show bird-calls", exact: true }).first().click();
    await expect.element(dialog).toBeVisible();
    // Every question went to Void Code's own service; the stand-in for the net answers nothing else.
    expect(host.asks("GET discover").length).toBeGreaterThan(1);
  });

  it("installs only after it was looked at, and exactly that", async () => {
    using host = discover();
    host.answers["POST discover/install"] = () => {
      host.answers["GET "] = {
        ...first,
        skills: [
          ...first.skills,
          {
            ...first.skills[0]!,
            id: "library:pdf",
            name: "pdf",
            origin: { ...pdf, source: "list", license: "Apache-2.0" },
          },
        ],
      };
      return fixtures["POST /v1/skills/discover/install"];
    };
    await using _screen = await lookAt();
    await expect.element(text("Installing starts nothing")).toBeVisible();
    await expect.element(text("No known warning signs")).toBeVisible();
    expect(host.asks("POST discover/preview")[0]?.body).toEqual({ id: pdf!.id });
    expect(host.asks("POST discover/install")).toEqual([]);
    await button("Install").click();
    await expect.element(dialog).not.toBeInTheDocument();
    expect(host.asks("POST discover/install")[0]?.body).toEqual({
      token: report.token,
      replace: [],
    });
    expect(host.toasts[0]).toMatchObject({
      type: "success",
      title: `${pdf!.title} is installed`,
    });
    await expect.element(text("Installed")).toBeVisible();
    expect(host.asks("POST discover/forget")).toEqual([]);
  });

  it("shows a file as plain text and draws nothing in it", async () => {
    using _host = discover();
    await using _screen = await lookAt();
    await button("Read the instructions").click();
    await expect.element(text("<b>Start here.</b>")).toBeVisible();
    expect(dialog.element().querySelector("b, script, iframe, img")).toBeNull();
  });

  it("lets go of what was looked at when the window closes without installing", async () => {
    using host = discover();
    await using _screen = await lookAt();
    await expect.element(button("Install")).toBeEnabled();
    await button("Cancel").click();
    await vi.waitFor(() =>
      expect(host.asks("POST discover/forget")[0]?.body).toEqual({ token: report.token }),
    );
    expect(host.asks("POST discover/install")).toEqual([]);
  });

  it("replaces a skill of the same name only by name, and says where the old one goes", async () => {
    using host = discover({
      "POST discover/preview": inTheWay,
      "POST discover/install": fixtures["POST /v1/skills/discover/install"],
    });
    await using _screen = await lookAt();
    await expect.element(text("yours goes to the archive")).toBeVisible();
    await expect.element(text("It needs a key or an account of a service.")).toBeVisible();
    await expect.element(text("Without asking: Bash(git:*), Read")).toBeVisible();
    expect(button("Install").query()).toBeNull();
    await button("Replace").click();
    await vi.waitFor(() =>
      expect(host.asks("POST discover/install")[0]?.body).toEqual({
        token: inTheWay.token,
        replace: ["library:tide-table"],
      }),
    );
  });

  it("offers no way to install what the check stopped", async () => {
    using _host = discover({
      "POST discover/preview":
        fixtures["POST /v1/skills/discover/preview (stopped, nothing to install)"],
    });
    await using _screen = await lookAt();
    await expect.element(text("Void Code doesn't install this skill")).toBeVisible();
    await expect.element(text("It holds a program.")).toBeVisible();
    await expect.element(text("SKILL.md, line 12")).toBeVisible();
    expect(button("Install").query()).toBeNull();
    expect(button("Replace").query()).toBeNull();
    expect(text("What the check can't tell").query()).toBeNull();
  });

  it("says when GitHub can't be reached, and tries again on request", async () => {
    using host = discover({
      "POST discover/preview":
        fixtures["POST /v1/skills/discover/preview (no connection, status 409)"],
    });
    await using _screen = await lookAt();
    await expect.element(text("There is no connection to GitHub")).toBeVisible();
    await expect.element(button("Install")).toBeDisabled();
    host.answers["POST discover/preview"] = report;
    await button("Try again").click();
    await expect.element(button("Install")).toBeEnabled();
  });

  it("looks again when it was looked at too long ago", async () => {
    using host = discover({
      "POST discover/install":
        fixtures["POST /v1/skills/discover/install (looked at too long ago, status 409)"],
    });
    await using _screen = await lookAt();
    await button("Install").click();
    await expect.element(text("You looked at it a while ago")).toBeVisible();
    await vi.waitFor(() => expect(host.asks("POST discover/preview")).toHaveLength(2));
    await expect.element(button("Install")).toBeEnabled();
  });

  it("takes a search along from the list of skills", async () => {
    using _host = discover({ "GET discover": hits });
    await using _screen = await render(<SkillsPanel desktop />);
    await page.getByRole("searchbox", { name: "Search skills" }).fill("pdf");
    await page.getByRole("button", { name: "2 more to install" }).click();
    await expect.element(search).toHaveValue("pdf");
    await expect.element(text("2 hits")).toBeVisible();
  });

  it("gets a skill from a link: which one, where it names several, and then the same look first", async () => {
    const several = fixtures["POST /v1/skills/discover/preview (a link that names several)"];
    using host = discover({
      "POST discover/preview": (body) =>
        "path" in (body as object)
          ? { ...report, name: "star-map", from: { ...report.from, source: "link" } }
          : several,
      "POST discover/install": fixtures["POST /v1/skills/discover/install"],
    });
    await using _screen = await render(<SkillsPanel desktop tab="discover" />);
    await page.getByRole("button", { name: "GitHub link …" }).click();
    const field = dialog.getByRole("textbox", { name: "Link to the skill on GitHub" });
    await field.fill("https://example.com/a/b");
    await expect.element(button("Look")).toBeDisabled();
    await field.fill(" https://github.com/night-sky/skills ");
    await button("Look").click();
    await expect.element(text("There are 2 skills behind this link.")).toBeVisible();
    const link = "https://github.com/night-sky/skills";
    expect(host.asks("POST discover/preview")[0]?.body).toEqual({ link });
    expect(button("Install").query()).toBeNull();
    await button("skills/star-map").click();
    await expect.element(text("Install star-map?")).toBeVisible();
    await expect.element(text("Not in Void Code's list")).toBeVisible();
    expect(host.asks("POST discover/preview")[1]?.body).toEqual({ link, path: "skills/star-map" });
    expect(host.asks("POST discover/install")).toEqual([]);
    await button("Install").click();
    await expect.element(dialog).not.toBeInTheDocument();
    expect(host.toasts[0]).toMatchObject({ title: "star-map is installed" });
  });

  it("takes a link that was pasted into the search, and says what is wrong with it", async () => {
    using host = discover({ "POST discover/preview": { ok: false, error: "no-skill-there" } });
    await using _screen = await render(
      <SkillsPanel desktop tab="discover" query="github.com/night-sky/empty" />,
    );
    await page.getByRole("button", { name: "Paste link …" }).click();
    await expect
      .element(dialog.getByRole("textbox", { name: "Link to the skill on GitHub" }))
      .toHaveValue("github.com/night-sky/empty");
    await button("Look").click();
    await expect.element(text("There is no skill behind this link")).toBeVisible();
    await expect.element(button("Install")).toBeDisabled();
    await button("Other link").click();
    await expect.element(button("Look")).toBeEnabled();
    expect(host.asks("POST discover/preview")).toHaveLength(1);
  });

  it("starts a thread with what was looked for", async () => {
    using _host = discover();
    const prompts: string[] = [];
    await using _screen = await render(
      <SkillsPanel
        desktop
        tab="discover"
        query="water my plants"
        onStartThread={(prompt) => void prompts.push(prompt)}
      />,
    );
    await page.getByRole("button", { name: "Open thread" }).click();
    expect(prompts[0]).toContain("It should be able to do this: water my plants");
  });

  it("fits into a narrow window", async () => {
    using _host = discover({ "POST discover/preview": inTheWay });
    await page.viewport(320, 700);
    try {
      await using _screen = await lookAt();
      await expect.element(button("Replace")).toBeVisible();
      expect(document.documentElement.scrollWidth).toBe(320);
      expect(dialog.element().scrollWidth).toBeLessThanOrEqual(320);
    } finally {
      await page.viewport(1280, 900);
    }
  });
});

describe("a newer version of a skill", () => {
  const PREVIEW = "POST /v1/skills/discover/preview";
  const newer = fixtures[`${PREVIEW} (a newer version of one that is here)`];
  const own = fixtures[`${PREVIEW} (a newer version with a new script, of one the user changed)`];
  const stopped = fixtures[`${PREVIEW} (a newer version that is stopped)`];
  const review = page.getByRole("region", { name: "New version of garden-planner" });
  const button = (name: string) => review.getByRole("button", { name, exact: true });
  const news = text("There is a new version of 1 skill.");
  const updating = (preview: object, more: Readonly<Record<string, Answer>> = {}) =>
    service({
      "GET ": first,
      "POST discover/preview": preview,
      "GET discover/file": (_body, url) =>
        url.searchParams.get("path") === "SKILL.md"
          ? url.searchParams.get("old") === "1"
            ? fixtures["GET /v1/skills/discover/file?token=…&path=SKILL.md&old=1"]
            : fixtures["GET /v1/skills/discover/file?token=…&path=SKILL.md (of the newer version)"]
          : { ok: true, text: "print(1)\n", cut: false },
      "POST discover/forget": fixtures["POST /v1/skills/discover/forget"],
      ...more,
    });
  /** The list once the newer version is here, or the user stays with theirs. */
  const settled = (update: object | null) => ({
    ...first,
    skills: first.skills.map((skill) =>
      skill.id === "library:garden-planner"
        ? { ...skill, origin: { ...skill.origin, update } }
        : skill,
    ),
  });
  const look = async () => {
    const screen = await render(<SkillsPanel desktop />);
    await page.getByRole("button", { name: "Look", exact: true }).click();
    return screen;
  };

  it("shows every line that changes before anything is replaced", async () => {
    using host = updating(newer);
    host.answers["POST discover/update"] = () => {
      host.answers["GET "] = settled(null);
      return fixtures["POST /v1/skills/discover/update"];
    };
    await using _screen = await look();
    await expect.element(text("1 shown")).toBeInTheDocument();
    await expect
      .element(text("2 files changed · no new or changed scripts · no known warning signs"))
      .toBeVisible();
    await expect.element(text("Ask for the first and the last frost, see FROST.md.")).toBeVisible();
    await expect.element(text("Ask for the last frost, see frost.md.")).toBeVisible();
    await expect.element(text("Leave a third of the bed empty.")).toBeVisible();
    await expect.element(button("frost.md → FROST.md renamed")).toBeVisible();
    await expect.element(text("The text is the same.")).toBeVisible();
    // What is the same further away is left out.
    expect(text("Garden planner").query()).toBeNull();
    expect(host.asks("POST discover/preview")[0]?.body).toEqual({
      update: "library:garden-planner",
    });
    expect(host.asks("POST discover/update")).toEqual([]);
    await button("Update").click();
    await expect.element(review).not.toBeInTheDocument();
    expect(host.asks("POST discover/update")[0]?.body).toEqual({ token: newer.token, mine: false });
    expect(host.toasts[0]).toMatchObject({
      type: "success",
      title: "garden-planner is up to date",
    });
    await expect.element(news).not.toBeInTheDocument();
    await expect.element(text("19 shown")).toBeInTheDocument();
    expect(host.asks("POST discover/forget")).toEqual([]);
  });

  it("shows a long change to its end when asked to", async () => {
    const long = Array.from({ length: 400 }, (_, at) => `new line ${at}`).join("\n");
    using _host = updating(newer, {
      "GET discover/file": (_body, url) => {
        const old = url.searchParams.get("old") === "1";
        return { ok: true, text: old ? "" : long, cut: !old };
      },
    });
    await using _screen = await look();
    const more = page.getByRole("button", { name: "Show 100 more lines" }).first();
    await expect.element(more).toBeVisible();
    expect(text("new line 399").query()).toBeNull();
    await more.click();
    await expect.element(text("new line 399").first()).toBeInTheDocument();
    await expect.element(text("The rest is too long to show here.").first()).toBeInTheDocument();
  });

  it("can wait, and then lets go of what was loaded", async () => {
    using host = updating(newer);
    await using _screen = await look();
    await button("Later").click();
    await vi.waitFor(() =>
      expect(host.asks("POST discover/forget")[0]?.body).toEqual({ token: newer.token }),
    );
    await expect.element(news).toBeVisible();
    await page.getByRole("button", { name: "Show all skills" }).click();
    await expect.element(text("19 shown")).toBeInTheDocument();
  });

  it("never replaces what the user changed without their word, and names new scripts first", async () => {
    using host = updating(own, {
      "POST discover/update": fixtures["POST /v1/skills/discover/update"],
      "POST discover/skip": () => {
        host.answers["GET "] = settled({ date: newer.from.date, skipped: true });
        return fixtures["POST /v1/skills/discover/skip"];
      },
    });
    await using _screen = await look();
    await expect.element(text("You changed this skill yourself.")).toBeVisible();
    await expect.element(text("1 new script")).toBeVisible();
    await expect.element(text("1 changed script")).toBeVisible();
    await expect.element(text("scripts/moon.py").first()).toBeVisible();
    await expect
      .element(text("Your agent may use some tools for it without asking."))
      .toBeVisible();
    await expect.element(text("Without asking: Bash(python:*)")).toBeVisible();
    await expect.element(text("print(1)")).toBeVisible();
    expect(button("Update").query()).toBeNull();
    await button("Take the new one").click();
    await expect.element(review).not.toBeInTheDocument();
    expect(host.asks("POST discover/update")[0]?.body).toEqual({ token: own.token, mine: true });
    await page.getByRole("button", { name: "new version", exact: true }).click();
    await button("Keep mine").click();
    await expect.element(news).not.toBeInTheDocument();
    expect(host.asks("POST discover/skip")[0]?.body).toEqual({ token: own.token });
    expect(host.asks("POST discover/update")).toHaveLength(1);
  });

  it("looks again when the skill was changed in the meantime", async () => {
    using host = updating(newer, {
      "POST discover/update":
        fixtures["POST /v1/skills/discover/update (the user changed it, status 409)"],
    });
    await using _screen = await look();
    await expect.element(button("Update")).toBeEnabled();
    host.answers["POST discover/preview"] = own;
    await button("Update").click();
    await expect.element(text("so it was not replaced")).toBeVisible();
    await expect.element(button("Keep mine")).toBeEnabled();
    expect(host.toasts).toEqual([]);
  });

  it("offers no newer version the check stopped", async () => {
    using _host = updating(stopped);
    await using _screen = await look();
    await expect.element(text("Void Code doesn't install the new version")).toBeVisible();
    await expect.element(text("It holds characters nobody can see.")).toBeVisible();
    await expect.element(text("Your version stays as it is.")).toBeVisible();
    expect(button("Update").query()).toBeNull();
  });

  it("asks about a skill from a link only when told to", async () => {
    using host = updating(fixtures[`${PREVIEW} (there is no newer version)`]);
    await using _screen = await render(<SkillsPanel desktop />);
    await expect.element(news).toBeVisible();
    expect(host.asks("POST discover/preview")).toEqual([]);
    await page.getByRole("button", { name: "More for star-map" }).click();
    await page.getByRole("menuitem", { name: "Look for a new version" }).click();
    await expect.element(text("You have the newest version.")).toBeVisible();
    expect(host.asks("POST discover/preview")[0]?.body).toEqual({ update: "library:star-map" });
  });

  it("fits into a narrow window", async () => {
    using _host = updating(own);
    await page.viewport(320, 700);
    try {
      await using _screen = await look();
      await expect.element(button("Take the new one")).toBeVisible();
      await expect.element(text("print(1)")).toBeVisible();
      expect(document.documentElement.scrollWidth).toBe(320);
    } finally {
      await page.viewport(1280, 900);
    }
  });
});

describe("taking skills over", () => {
  const proposal = fixtures["GET /v1/skills/setup"];
  const started = fixtures["POST /v1/skills/setup"];
  const operation = started.operation;
  const dialog = page.getByRole("dialog");
  const button = (name: string) => dialog.getByRole("button", { name, exact: true });
  const taking = (now: object) => ({
    ...open,
    setup: { state: "running", backupAt: null },
    operation: { ...operation, ...now },
  });
  const finished = (results: object[], more: object = {}) => ({
    ...open,
    setup: { state: "done", backupAt: operation.startedAt },
    operation: {
      ...operation,
      phase: "done",
      current: null,
      done: results.length,
      results,
      finishedAt: operation.startedAt + 1000,
      ...more,
    },
  });
  const worked = (id: string) => ({ id, ok: true, error: null });

  it("asks by itself, and again next time after Later", async () => {
    using host = service({ "GET ": open, "GET setup": proposal, "POST setup/later": { ok: true } });
    await using _screen = await render(<SkillsPanel desktop />);
    await expect.element(text("Your own skills")).toBeVisible();
    await button("Later").click();
    await expect.element(dialog).not.toBeInTheDocument();
    expect(host.asks("POST setup/later")).toHaveLength(1);
    await page.getByRole("button", { name: "Take over skills …" }).click();
    await expect.element(text("Your own skills")).toBeVisible();
  });

  it("sends what is ticked, with the version chosen for a conflict", async () => {
    using host = service({ "GET ": open, "GET setup": proposal });
    host.answers["POST setup"] = () => {
      host.answers["GET "] = taking({});
      return started;
    };
    await using _screen = await render(<SkillsPanel desktop />);
    await dialog.getByRole("checkbox", { name: "route-notes" }).click();
    await dialog.getByRole("checkbox", { name: "chrome-browser" }).click();
    await dialog.getByRole("combobox").click();
    await page.getByRole("option", { name: "Keep the one from Antigravity" }).click();
    await button("Take over").click();
    await expect.element(text("Taking over…")).toBeVisible();
    const { choices } = host.asks("POST setup")[0]!.body as {
      choices: { id: string; action: string; keep?: string }[];
    };
    const ids = choices.map(({ id }) => id);
    expect(ids).not.toContain("claude-own:route-notes");
    expect(ids).not.toContain("claude-own:find-skills");
    expect(ids).not.toContain("claude-cloud:chrome-browser");
    expect(choices).toContainEqual({
      id: "claude-own:bird-calls",
      action: "adopt",
      keep: "antigravity:bird-calls",
    });
    expect(choices).toContainEqual({ id: "bookshop@synced", action: "off" });
  });

  it("follows it skill by skill, names what did not work, and takes it back", async () => {
    using host = service({
      "GET ": taking({ done: 1, current: "codex:changelog-writer", results: [] }),
      "GET setup": proposal,
    });
    await using _screen = await render(<SkillsPanel desktop />);
    await page.getByRole("button", { name: "Show", exact: true }).click();
    await expect.element(dialog.getByText("changelog-writer")).toBeVisible();
    host.answers["GET "] = finished([
      worked("claude-own:route-notes"),
      { id: "claude-own:bird-calls", ok: false, error: "in-use" },
    ]);
    await expect.element(text("1 of 2 worked")).toBeVisible();
    await expect.element(text("Another program has a file of it open")).toBeVisible();
    expect(dialog.getByText("route-notes").query()).toBeNull();
    host.answers["POST setup/undo"] = () => {
      host.answers["GET "] = {
        ...finished([worked("claude-own:route-notes")], { kind: "undo", startedAt: 5 }),
        setup: { state: "declined", backupAt: null },
      };
      return fixtures["POST /v1/skills/setup/undo"];
    };
    await button("Undo").click();
    await expect.element(text("Everything is back where it was")).toBeVisible();
    await button("Done").click();
    await expect.element(dialog).not.toBeInTheDocument();
  });

  it("says when Void Code was restarted in the middle of it", async () => {
    using host = service({ "GET ": taking({}), "GET setup": proposal });
    await using _screen = await render(<SkillsPanel desktop />);
    await page.getByRole("button", { name: "Show", exact: true }).click();
    await expect.element(text("Taking over…")).toBeVisible();
    host.answers["GET "] = open;
    await expect.element(text("restarted in the middle")).toBeVisible();
  });

  it("stays with the choice when another change is in the way", async () => {
    using _host = service({
      "GET ": open,
      "GET setup": proposal,
      "POST setup": fixtures["POST /v1/skills/setup (while one is running, status 409)"],
    });
    await using _screen = await render(<SkillsPanel desktop />);
    await button("Take over").click();
    await expect.element(text("Skills are being taken over right now")).toBeVisible();
    await expect.element(button("Take over")).toBeEnabled();
  });

  it("takes nothing over when asked to, and does not ask for later then", async () => {
    using host = service({ "GET ": open, "GET setup": proposal });
    host.answers["POST setup"] = () => {
      host.answers["GET "] = first;
      return fixtures["POST /v1/skills/setup (nothing chosen)"];
    };
    await using _screen = await render(<SkillsPanel desktop />);
    await button("Show").click();
    await button("Take over nothing").click();
    await expect.element(dialog).not.toBeInTheDocument();
    expect(host.asks("POST setup")[0]?.body).toEqual({ choices: [] });
    expect(host.asks("POST setup/later")).toEqual([]);
  });

  it("opens on request even after the answer, and says when it is closed", async () => {
    using _host = service({ "GET ": first, "GET setup": proposal });
    const closed = vi.fn();
    await using _screen = await render(<SkillsPanel desktop setup onSetupClose={closed} />);
    await button("Later").click();
    expect(closed).toHaveBeenCalledOnce();
  });

  it("counts what a plugin brings in words that fit one skill, and none", async () => {
    const bringing = async (skills: string[]) => {
      using _host = service({
        "GET ": {
          ...open,
          plugins: open.plugins.map((plugin) =>
            plugin.id === "bookshop@synced" ? { ...plugin, skills } : plugin,
          ),
        },
        "GET setup": proposal,
      });
      await using _screen = await render(<SkillsPanel desktop />);
      const words =
        skills.length === 0
          ? "Plugin: connections to mail, warehouse"
          : "Plugin: 1 skill, connections to mail, warehouse";
      await expect.element(dialog.getByText(words, { exact: true })).toBeVisible();
    };
    await bringing(["orders"]);
    await bringing([]);
  });
});
