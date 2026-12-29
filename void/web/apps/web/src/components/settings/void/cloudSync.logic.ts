// Void Code: what the Cloud Sync page makes of the answers of its service (void/features/cloud-sync/service.mjs), as
// plain functions: how it stands, which step helps with an error, and what the user ticked to be fetched.

/** A code and the sentence for it, which the service words in the window's language. */
export interface CloudError {
  readonly code: string;
  readonly text: string;
}

export type CloudRunKind = "save" | "fetch" | "sync";

export interface CloudRunning {
  readonly kind:
    | CloudRunKind
    | "preview_save"
    | "preview_fetch"
    | "connect"
    | "disconnect"
    | "password"
    | "look";
  readonly paused: boolean;
  readonly phase: "look" | "read" | "backup" | "fetch" | "save" | null;
  readonly done: number;
  readonly total: number;
  readonly bytes: number;
  readonly title: string | null;
}

export type CloudSelection =
  | { readonly all: true }
  | { readonly all?: undefined; readonly projects: readonly (string | null)[] };

export interface CloudReportSummary {
  readonly kind: CloudRunKind;
  readonly startedAt: number;
  readonly endedAt: number;
  readonly end: "done" | "cancelled" | "failed";
  readonly error: CloudError | null;
  readonly headline: string;
  /** Something did not come along yet; the report says what. */
  readonly waits: boolean;
}

export interface CloudReport extends CloudReportSummary {
  readonly lines: readonly {
    readonly tone: "good" | "info" | "warning";
    readonly text: string;
    readonly thread: string | null;
  }[];
}

/** The answer of "GET state": how things stand. */
export interface CloudSyncState {
  /** waiting: Void Code is still starting. */
  readonly state: "waiting" | "ready" | "error";
  readonly error: CloudError | null;
  readonly connected: boolean;
  /** Whether this PC can keep the way into the cloud; only a Linux computer may have no keyring for it. */
  readonly storage?: "ready" | "locked" | "no_keyring";
  /** This PC was disconnected while its keyring did not answer, and that may still have the sign-in. */
  readonly leftover?: boolean;
  readonly cloud: { readonly kind: "folder" | "webdav" | "nextcloud" } | null;
  readonly device: { readonly name: string };
  readonly selection: CloudSelection;
  /** Other folders in the cloud with the name of Cloud Sync, such as “Void Code (1)”. */
  readonly twins: readonly string[];
  /** A new password was cut off on its way; the next run says which one counts. */
  readonly passwordOpen: boolean;
  readonly running: CloudRunning | null;
  readonly unfinished: {
    readonly kind: CloudRunKind;
    readonly paused: boolean;
    readonly failed: string | null;
  } | null;
  readonly report: CloudReportSummary | null;
  readonly preview: {
    readonly kind: "save" | "fetch";
    readonly at: number | null;
  } | null;
  readonly login: {
    readonly state: "waiting" | "granted" | "failed";
    readonly error: CloudError | null;
  } | null;
}

/** What the first look into a cloud finds. */
export interface CloudLook {
  /** Another PC has set it up already. */
  readonly vault: boolean;
  /** This PC has its key. */
  readonly known: boolean;
  /** Its password is not the first one any more. */
  readonly changed: boolean;
  readonly twins: readonly string[];
}

export type CloudSuggestion =
  | {
      readonly kind: "mapped" | "same_id" | "same_git" | "same_name";
      readonly folder: string;
      readonly projectId?: string | null;
    }
  | { readonly kind: "clone"; readonly folder: string; readonly url: string }
  | { readonly kind: "choose" | "none" };

export interface CloudProject {
  readonly id: string;
  readonly title: string;
  /** Its threads go on in a project that this PC has. */
  readonly here: boolean;
  readonly selected: boolean;
  /** What was confirmed for it before; `folder` null: without a project. */
  readonly chosen: { readonly folder: string | null } | null;
  readonly suggestions: readonly CloudSuggestion[];
}

/** The answer of "GET projects": which ones take part and where they are on this PC. */
export interface CloudProjects {
  readonly projects: readonly CloudProject[];
  readonly withoutProject: { readonly selected: boolean };
}

export type CloudFetchState = "new" | "newer" | "conflict" | "same" | "deleted_here";

export interface CloudFetchThread {
  readonly id: string;
  readonly title: string;
  readonly project: { readonly id: string; readonly title: string } | null;
  /** The PC this state comes from. */
  readonly from: string | null;
  readonly updatedAt: string | number | null;
  readonly selected: boolean;
  readonly bytes: number | null;
  readonly state: CloudFetchState;
  readonly waits: string | null;
}

export interface CloudSaveThread {
  readonly id: string;
  readonly selected: boolean;
  readonly bytes: number | null;
  /** new, changed, saved, set_back, or why it has to wait. */
  readonly state: string;
}

export interface CloudPreview<T> {
  readonly kind: "save" | "fetch";
  /** When it was finished; null while it is being made. */
  readonly at: number | null;
  readonly threads: readonly T[];
  readonly bytes: number;
  /** Sentences about what the look noticed, such as a PC whose threads have not all arrived. */
  readonly notes: readonly string[];
  /** So there may be more than it lists. */
  readonly waits: boolean;
  readonly error: CloudError | null;
}

/** Whether the page asks every second instead of now and then. */
export const needsFastPoll = (state: CloudSyncState | null, boost: boolean) =>
  boost ||
  state === null ||
  state.state === "waiting" ||
  state.running !== null ||
  state.login?.state === "waiting";

export type CloudShape = "dot" | "ring" | "spinner" | "pause" | "triangle";

export type CloudStatus =
  /** It does not answer (any more). */
  | { readonly kind: "unreachable"; readonly shape: "triangle" }
  | { readonly kind: "starting"; readonly shape: "spinner" }
  | { readonly kind: "broken"; readonly shape: "triangle"; readonly error: CloudError }
  | { readonly kind: "not_connected"; readonly shape: "ring" }
  /** Linux without a keyring: no cloud can be connected. */
  | { readonly kind: "no_keyring"; readonly shape: "triangle" }
  | { readonly kind: "running"; readonly shape: "spinner" | "pause"; readonly run: CloudRunning }
  /** The user paused it, and Void Code was restarted since. */
  | { readonly kind: "paused"; readonly shape: "pause" }
  /** Cut off, and it did not go on by itself. */
  | { readonly kind: "interrupted"; readonly shape: "triangle" }
  | {
      readonly kind: "failed";
      readonly shape: "triangle";
      readonly error: CloudError;
      readonly run: CloudRunKind;
      /** It goes on where it stopped instead of from the start. */
      readonly open: boolean;
    }
  | { readonly kind: "never"; readonly shape: "ring" }
  | { readonly kind: "cancelled"; readonly shape: "ring"; readonly at: number }
  | {
      readonly kind: "done";
      readonly shape: "dot" | "ring" | "triangle";
      readonly run: CloudRunKind;
      readonly waits: boolean;
      /** There is a second folder, so another PC may use that one. */
      readonly split: boolean;
      readonly at: number;
    };

export function cloudStatus(state: CloudSyncState | null, unreachable: boolean): CloudStatus {
  if (unreachable) return { kind: "unreachable", shape: "triangle" };
  if (state === null || state.state === "waiting") return { kind: "starting", shape: "spinner" };
  if (state.state === "error" && state.error)
    return { kind: "broken", shape: "triangle", error: state.error };
  const { running, unfinished, report } = state;
  // Its first look into a cloud belongs to the setup, which shows it itself.
  if (running && (state.connected || running.kind === "connect"))
    return { kind: "running", shape: running.paused ? "pause" : "spinner", run: running };
  if (!state.connected)
    return state.storage === "no_keyring"
      ? { kind: "no_keyring", shape: "triangle" }
      : { kind: "not_connected", shape: "ring" };
  if (unfinished?.paused) return { kind: "paused", shape: "pause" };
  if (report?.end === "failed" && report.error)
    return {
      kind: "failed",
      shape: "triangle",
      error: report.error,
      run: unfinished?.kind ?? report.kind,
      open: unfinished !== null,
    };
  if (unfinished) return { kind: "interrupted", shape: "triangle" };
  if (report === null) return { kind: "never", shape: "ring" };
  if (report.end === "cancelled") return { kind: "cancelled", shape: "ring", at: report.endedAt };
  const { kind, waits, endedAt } = report;
  const split = state.twins.length > 0;
  const shape = split ? "triangle" : waits ? "ring" : "dot";
  return { kind: "done", shape, run: kind, waits, split, at: endedAt };
}

/** What helps with an error, the most likely first. */
export type CloudStep =
  /** The same once more. */
  | "retry"
  /** Sign in again, or choose another cloud: the setup. */
  | "connect"
  | "without_backup"
  | "update";

const STEPS: Readonly<Record<string, readonly CloudStep[]>> = {
  no_space_for_backup: ["retry", "without_backup"],
  too_new: ["update"],
  denied: ["connect"],
  wrong_password: ["connect"],
  other_vault: ["connect"],
  decrypt_failed: ["connect"],
  bad_file: ["connect"],
  redirected: ["connect"],
  not_connected: ["connect"],
  no_login: ["connect"],
  altered: ["connect"],
  not_ours: ["connect"],
  no_cloud: ["connect", "retry"],
  certificate: ["connect", "retry"],
  insecure: ["connect"],
  insecure_local: ["connect"],
  forbidden: ["retry", "connect"],
  vault_missing: ["retry", "connect"],
  // Nothing on this page changes it.
  blocked: [],
  unsupported_platform: [],
  test_copy: [],
};

export const stepsFor = (code: string): readonly CloudStep[] =>
  Object.hasOwn(STEPS, code) ? STEPS[code]! : ["retry"];

/** Errors of the setup after which a new start is offered: the key in the cloud stays closed, or is not there. */
export const mayStartAnew = (code: string) =>
  ["wrong_password", "truncated", "altered", "vault_missing"].includes(code);

/** The mistake is in the password, so it belongs to its field. */
export const isPasswordError = (code: string) =>
  code === "wrong_password" || code === "weak_password";

export const MIN_PASSWORD = 12;

/** What is wrong with a new password, or null. Said only about what was typed. */
export function newPasswordProblem(
  password: string,
  repeated: string,
): "short" | "different" | null {
  if (password.length > 0 && password.length < MIN_PASSWORD) return "short";
  return repeated !== "" && !password.startsWith(repeated) ? "different" : null;
}

export const isNewPassword = (password: string, repeated: string) =>
  password.length >= MIN_PASSWORD && password === repeated;

/** How far a run is, 0 to 1; null when that is not known yet. */
export const progressOf = ({ done, total }: Pick<CloudRunning, "done" | "total">) =>
  total > 0 ? Math.min(1, done / total) : null;

/** Where the threads of a project go on here; "ask": nothing was chosen yet; "gone": the chosen folder is not there. */
export type CloudPlace =
  | { readonly kind: "folder"; readonly folder: string; readonly known: boolean }
  | { readonly kind: "clone"; readonly folder: string; readonly url: string }
  /** In a project of this PC whose folder cannot be seen right now, such as one on a drive that is not plugged in. */
  | { readonly kind: "here" }
  | { readonly kind: "none" }
  | { readonly kind: "ask" }
  | { readonly kind: "gone"; readonly folder: string };

/** What is settled. A suggestion is none yet: the threads wait until somebody confirms the folder. */
export function placeOf({ here, chosen, suggestions }: CloudProject): CloudPlace {
  if (chosen && chosen.folder === null) return { kind: "none" };
  const settled = suggestions.find(({ kind }) => kind === "mapped" || kind === "same_id");
  if (settled && "folder" in settled && settled.kind !== "clone")
    return { kind: "folder", folder: settled.folder, known: true };
  if (here) return { kind: "here" };
  return chosen?.folder ? { kind: "gone", folder: chosen.folder } : { kind: "ask" };
}

/** What is preselected for a project when threads are fetched. */
export function proposedPlace(project: CloudProject, canClone = true): CloudPlace {
  const place = placeOf(project);
  if (place.kind !== "ask") return place;
  const [first] = project.suggestions;
  if (first?.kind === "clone")
    return !canClone ? place : { kind: "clone", folder: first.folder, url: first.url };
  if (first && "folder" in first) return { kind: "folder", folder: first.folder, known: false };
  return place;
}

export const needsFolder = ({ kind }: CloudPlace) => kind === "ask" || kind === "gone";

/** Projects that take part but do not know yet where, first; the rest by name. */
export function sortedProjects(
  projects: readonly CloudProject[],
  locale: string,
): readonly CloudProject[] {
  const waits = (project: CloudProject) => project.selected && needsFolder(placeOf(project));
  return projects.toSorted(
    (a, b) =>
      Number(waits(b)) - Number(waits(a)) ||
      a.title.localeCompare(b.title, locale, { sensitivity: "base", numeric: true }),
  );
}

/** The new choice when one project (null: the threads without one) is switched. */
export function selectionWith(
  { projects, withoutProject }: CloudProjects,
  id: string | null,
  on: boolean,
): { readonly projects: readonly (string | null)[] } {
  const chosen = [
    ...projects.filter((project) => project.selected).map((project) => project.id),
    ...(withoutProject.selected ? [null] : []),
  ].filter((entry) => entry !== id);
  return { projects: on ? [...chosen, id] : chosen };
}

/** "github.com" from an address of git, for "Get it from …". */
export function gitHost(url: string): string {
  const host = /^[a-z]+:\/\/(?:[^/@]*@)?([^/:]+)/i.exec(url) ?? /^(?:[^@]*@)?([^:/]+):/.exec(url);
  const name = host?.[1]?.toLowerCase() ?? url;
  return name === "github.com" ? "GitHub" : name === "gitlab.com" ? "GitLab" : name;
}

export interface FetchGroup {
  /** null: threads without a project. */
  readonly project: CloudProject | null;
  readonly title: string;
  /** What can be fetched, the latest first. */
  readonly threads: readonly CloudFetchThread[];
  /** How many are here already as they are in the cloud. */
  readonly same: number;
}

const timeOf = (at: CloudFetchThread["updatedAt"]) => {
  const time = typeof at === "string" ? Date.parse(at) : (at ?? 0);
  return Number.isFinite(time) ? time : 0;
};

/** The threads in the cloud by project, as the user ticks them. Projects of which nothing is new are left out. */
export function fetchGroups(
  threads: readonly CloudFetchThread[],
  { projects }: CloudProjects,
  locale: string,
): readonly FetchGroup[] {
  const groups = new Map<string | null, CloudFetchThread[]>();
  for (const thread of threads) {
    const id = thread.project?.id ?? null;
    groups.set(id, [...(groups.get(id) ?? []), thread]);
  }
  return [...groups]
    .map(([id, all]): FetchGroup => {
      const known = projects.find((project) => project.id === id);
      const title = known?.title ?? all[0]?.project?.title ?? "";
      return {
        project:
          id === null
            ? null
            : (known ?? {
                id,
                title,
                here: false,
                selected: true,
                chosen: null,
                suggestions: [{ kind: "choose" }, { kind: "none" }],
              }),
        title,
        threads: all
          .filter(({ state }) => state !== "same")
          .toSorted((a, b) => timeOf(b.updatedAt) - timeOf(a.updatedAt)),
        same: all.filter(({ state }) => state === "same").length,
      };
    })
    .filter((group) => group.threads.length > 0)
    .toSorted(
      (a, b) =>
        Number(a.project === null) - Number(b.project === null) ||
        a.title.localeCompare(b.title, locale, { sensitivity: "base", numeric: true }),
    );
}

/** What a run fetches by itself; a thread the user deleted here only comes back when it is ticked. */
export const isProposed = ({ selected, state }: CloudFetchThread) =>
  selected && state !== "same" && state !== "deleted_here";

/** What a new start in the cloud would throw away: all that is not here as it is there, the latest first. */
export const onlyInCloud = (threads: readonly CloudFetchThread[]): readonly CloudFetchThread[] =>
  threads.filter(({ state }) => state !== "same").toSorted((a, b) => threadTime(b) - threadTime(a));

export type FetchPlaces = ReadonlyMap<string, CloudPlace>;

/** What is ticked and has a place to go to. */
export const fetchable = (
  groups: readonly FetchGroup[],
  ticked: ReadonlySet<string>,
  places: FetchPlaces,
): readonly CloudFetchThread[] =>
  groups.flatMap(({ project, threads }) =>
    project && needsFolder(places.get(project.id) ?? { kind: "ask" })
      ? []
      : threads.filter(({ id }) => ticked.has(id)),
  );

/** The body of the run: without a list it takes everything there is, also what arrives until then. */
export function fetchRequest(
  groups: readonly FetchGroup[],
  chosen: readonly CloudFetchThread[],
): { readonly kind: "fetch"; readonly threads?: readonly string[] } {
  const ids = new Set(chosen.map(({ id }) => id));
  const usual = groups.every(({ threads }) =>
    threads.every((thread) => ids.has(thread.id) === isProposed(thread)),
  );
  return usual ? { kind: "fetch" } : { kind: "fetch", threads: [...ids] };
}

/** The places that have to be told to the service: what is settled there already is not. */
export const placesToTell = (groups: readonly FetchGroup[], places: FetchPlaces) =>
  groups.flatMap(({ project }) => {
    const place = project && places.get(project.id);
    if (!place || needsFolder(place)) return [];
    const before = placeOf(project);
    const same =
      before.kind === place.kind &&
      (!("folder" in before) || !("folder" in place) || before.folder === place.folder);
    return same ? [] : [{ project, place }];
  });

export const sumBytes = (threads: readonly { readonly bytes: number | null }[]) =>
  threads.reduce((sum, { bytes }) => sum + (bytes ?? 0), 0);

/** What a first save takes along. */
export const saveSummary = (threads: readonly CloudSaveThread[]) => {
  const chosen = threads.filter(({ selected }) => selected);
  const now = chosen.filter(({ state }) => state === "new" || state === "changed");
  return {
    count: now.length,
    bytes: sumBytes(now),
    waiting: chosen.filter(({ state }) => !["new", "changed", "saved"].includes(state)).length,
  };
};

/** The computers the threads come from, the one with most of them first. */
export function sourcesOf(threads: readonly CloudFetchThread[]): readonly string[] {
  const counts = new Map<string, number>();
  for (const { from } of threads) if (from) counts.set(from, (counts.get(from) ?? 0) + 1);
  return [...counts].toSorted((a, b) => b[1] - a[1]).map(([name]) => name);
}

/** "1.2 GB", as Windows counts. */
export function bytesText(bytes: number, locale: string): string {
  const units = ["KB", "MB", "GB", "TB"];
  let value = Math.max(bytes, 0) / 1024;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const digits = unit >= 2 && value < 100 ? 1 : 0;
  const shown = new Intl.NumberFormat(locale, { maximumFractionDigits: digits }).format(
    bytes > 0 && value < 1 ? 1 : value,
  );
  return `${shown} ${units[unit]}`;
}

const DAY_MS = 86_400_000;
const midnight = (at: number) => new Date(at).setHours(0, 0, 0, 0);

/** "today", "yesterday", "Monday" or "October 3", with the year when it is another one. */
export function dayText(at: number, now: number, locale: string): string {
  // Rounded: a day of the change to summer time has 23 hours.
  const days = Math.round((midnight(now) - midnight(at)) / DAY_MS);
  if (days <= 1)
    return new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(
      -Math.max(days, 0),
      "day",
    );
  if (days < 7) return new Intl.DateTimeFormat(locale, { weekday: "long" }).format(at);
  return new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "long",
    ...(new Date(at).getFullYear() === new Date(now).getFullYear() ? {} : { year: "numeric" }),
  }).format(at);
}

export const timeText = (at: number, locale: string) =>
  new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" }).format(at);

export const threadTime = (thread: CloudFetchThread) => timeOf(thread.updatedAt);

/** A path as short as one still knows the folder by it. */
export function shortPath(folder: string): string {
  if (folder.length <= 34) return folder;
  const parts = folder.split(/[\\/]/).filter(Boolean);
  const mark = folder.includes("\\") ? "\\" : "/";
  const end = parts.slice(-2).join(mark);
  return `…${mark}${end.length <= 40 ? end : parts.at(-1)}`;
}

/** What the setup sends as the way into a cloud. Password and address stay in this window's memory only until then. */
export type CloudAccess =
  | { readonly kind: "folder"; readonly folder: string }
  | {
      readonly kind: "webdav";
      readonly address: string;
      readonly name: string;
      readonly password: string;
      readonly localHttp?: boolean;
    }
  | { readonly kind: "nextcloud" };
