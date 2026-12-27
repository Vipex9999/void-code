// The page Skills & Plugins against the example answers of its service (fixtures/skills.json), in a real browser.
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render, stubGlobal } from "../../../../../test/render";
import "../../../../index.css";
import { toastManager } from "../../../ui/toast";
import fixtures from "./fixtures/skills.json";
import { SkillsPanel } from "./SkillsPanel";

type Answer = object | ((body: unknown) => object);

const first = fixtures["GET /v1/skills"];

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
    return Response.json(typeof answer === "function" ? answer(body) : answer);
  });
  return {
    answers,
    toasts,
    asks: (route: string) => asked.filter((entry) => entry.route === route),
    [Symbol.dispose]() {
      network[Symbol.dispose]();
      spy.mockRestore();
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
