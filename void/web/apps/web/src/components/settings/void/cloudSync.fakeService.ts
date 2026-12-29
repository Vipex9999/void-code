// An invented service of Cloud Sync and the orders it got, for cloudSync.browser.test.tsx. The names, folders and
// addresses are made up. A test sets how things stand and moves them on.
import { stubGlobal } from "../../../../test/render";
import { FRESH, IN_CLOUD, PROJECTS, reportOf, RUNNING, TO_SAVE } from "./cloudSyncTestFixtures";
import type { CloudPreview, CloudReport, CloudSyncState } from "./cloudSync.logic";
import type { ExtensionView } from "./extensions.logic";
import { cloudSyncUrl } from "./useCloudSync";
import { extensionHostUrl } from "./useExtensions";
import { FEATURES } from "./voidFeaturePages.fixtures";

const LOOKED = { bytes: 0, notes: [], waits: false, error: null };

type Refusal = { readonly refuse: string; readonly text: string };

/** The service and, for the switch, the host of the features. `now` is changed by a test, `sent` what the page asked. */
export function fakeCloud(
  start: Partial<CloudSyncState> = {},
  extension: Partial<ExtensionView> = {},
) {
  const now = {
    state: { ...FRESH, ...start } as CloudSyncState,
    extension: { ...FEATURES["cloud-sync"], ...extension },
    silent: false,
    report: null as CloudReport | null,
    projects: PROJECTS,
    clouds: [
      { name: "OneDrive", folder: "C:\\Users\\ada\\OneDrive" },
      { name: "Google Drive", folder: "G:\\My Drive" },
    ],
    /** What `look` finds: another PC was here before. */
    vault: false,
    /** This PC has the key of it. */
    known: false,
    changed: false,
    /** The keyring of a Linux computer does not answer when this PC is disconnected. */
    keyringAway: false,
    fetch: IN_CLOUD,
    save: TO_SAVE,
    /** What the look noticed about other PCs. */
    notes: [] as readonly string[],
    /** The next answer to an order, by its path. */
    refuse: {} as Record<string, Refusal | undefined>,
  };
  const sent: { readonly path: string; readonly body: unknown }[] = [];
  const set = (state: Partial<CloudSyncState>) => {
    now.state = { ...now.state, ...state };
  };
  const previews: Record<"save" | "fetch", () => CloudPreview<unknown>> = {
    save: () => ({ ...LOOKED, kind: "save", at: Date.now(), threads: now.save }),
    fetch: () => ({
      ...LOOKED,
      kind: "fetch",
      at: Date.now(),
      threads: now.fetch,
      notes: now.notes,
      waits: now.notes.length > 0,
    }),
  };
  let preview: CloudPreview<unknown> | null = null;
  /** An order whose answer waits, as when the cloud is slow. */
  let held: { readonly path: string; readonly over: Promise<void>; release: () => void } | null =
    null;

  const orders: Record<string, (body: Record<string, unknown>) => object | void> = {
    look: () => ({
      vault: now.vault,
      known: now.known,
      changed: now.changed,
      twins: now.state.twins,
    }),
    login: () => {
      set({ login: { state: "waiting", error: null } });
      return { url: "https://cloud.example.com/login/v2/flow/abc" };
    },
    "login/cancel": () => set({ login: null }),
    connect: ({ access, deviceName, replaceVault }) => {
      const { kind } = access as { kind: "folder" | "webdav" | "nextcloud" };
      set({ connected: true, cloud: { kind }, device: { name: String(deviceName) }, login: null });
      return { created: !now.vault || replaceVault === true };
    },
    password: () => set({ passwordOpen: false }),
    disconnect: () => {
      set({ connected: false, cloud: null, leftover: now.keyringAway });
      return { passwordRemoved: null, accessRemoved: !now.keyringAway };
    },
    selection: (body) => {
      const chosen = body as { projects?: readonly (string | null)[] };
      const has = (id: string | null) => !chosen.projects || chosen.projects.includes(id);
      set({ selection: body as unknown as CloudSyncState["selection"] });
      now.projects = {
        projects: now.projects.projects.map((one) => ({ ...one, selected: has(one.id) })),
        withoutProject: { selected: has(null) },
      };
    },
    project: ({ id, folder }) => {
      now.projects = {
        ...now.projects,
        projects: now.projects.projects.map((one) =>
          one.id !== id
            ? one
            : {
                ...one,
                chosen: { folder: folder as string | null },
                suggestions: [
                  ...(typeof folder === "string"
                    ? [{ kind: "mapped" as const, folder, projectId: null }]
                    : []),
                  ...one.suggestions.filter((entry) => entry.kind !== "mapped"),
                ],
              },
        ),
      };
    },
    preview: ({ kind }) => {
      preview = previews[kind as "save" | "fetch"]();
    },
    run: ({ kind }) =>
      set({
        running: { ...RUNNING, kind: kind as "save", phase: kind === "fetch" ? "fetch" : "save" },
        unfinished: null,
        report: null,
      }),
    pause: () => set({ running: now.state.running && { ...now.state.running, paused: true } }),
    resume: () =>
      set({
        running: now.state.running
          ? { ...now.state.running, paused: false }
          : { ...RUNNING, kind: now.state.unfinished?.kind ?? "sync" },
        unfinished: null,
      }),
    cancel: () => {
      const { running, unfinished } = now.state;
      const kind = unfinished?.kind ?? running?.kind;
      const stopped = kind === "save" || kind === "fetch" || kind === "sync";
      set({
        running: null,
        unfinished: null,
        ...(stopped ? { report: reportOf({ kind, end: "cancelled", endedAt: Date.now() }) } : {}),
      });
    },
    retry: () => set({ state: "ready", error: null }),
  };

  const before = globalThis.fetch;
  const network = stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.href);
    if (url.href.startsWith(extensionHostUrl())) {
      if (init?.method === "POST" && url.pathname.endsWith("/enabled"))
        now.extension = {
          ...now.extension,
          enabled: JSON.parse(String(init.body)).enabled === true,
        };
      return Response.json({ ok: true, extensions: [now.extension], extension: now.extension });
    }
    if (!url.href.startsWith(cloudSyncUrl())) {
      if (url.origin === location.origin) return before(input, init);
      throw new TypeError("Failed to fetch");
    }
    if (now.silent || !now.extension.enabled) throw new TypeError("Failed to fetch");
    const path = url.pathname.replace(/^\/v1\/cloud-sync\//, "");
    if (init?.method === "POST") {
      const body = JSON.parse(String(init.body));
      sent.push({ path, body });
      const refusal = now.refuse[path];
      if (refusal) {
        now.refuse[path] = undefined;
        if (held?.path === path) await held.over;
        return Response.json(
          { ok: false, error: refusal.refuse, text: refusal.text },
          { status: 409 },
        );
      }
      const answer = orders[path]?.(body);
      if (held?.path === path) await held.over;
      return Response.json({ ok: true, ...answer });
    }
    const answers: Record<string, () => object> = {
      state: () => now.state,
      report: () => ({ report: now.report }),
      projects: () => now.projects,
      clouds: () => ({ folders: now.clouds }),
      preview: () => ({ preview }),
    };
    return Response.json({ ok: true, ...answers[path]?.() });
  });
  return {
    now,
    sent,
    set,
    /** The last order of that kind, or undefined. */
    order: (path: string) => sent.findLast((entry) => entry.path === path)?.body,
    /** Lets the answers to that order wait until release(). */
    hold: (path: string) => {
      const { promise, resolve } = Promise.withResolvers<void>();
      held = { path, over: promise, release: resolve };
      return { [Symbol.dispose]: resolve };
    },
    release: () => held?.release(),
    /** Ends what runs with this report. */
    end: (report: CloudReport) => {
      now.report = report;
      set({ running: null, report });
    },
    [Symbol.dispose]: () => network[Symbol.dispose](),
  };
}
