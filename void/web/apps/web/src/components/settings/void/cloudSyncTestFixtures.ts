// Invented answers of the service of Cloud Sync for its tests: threads, projects and reports of nobody. The service
// that gives them is in cloudSync.fakeService.ts.
import type {
  CloudFetchThread,
  CloudProject,
  CloudProjects,
  CloudReport,
  CloudRunning,
  CloudSaveThread,
  CloudSyncState,
} from "./cloudSync.logic";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

export const FRESH: CloudSyncState = {
  state: "ready",
  error: null,
  connected: false,
  storage: "ready",
  cloud: null,
  device: { name: "Laptop" },
  selection: { all: true },
  twins: [],
  passwordOpen: false,
  running: null,
  unfinished: null,
  report: null,
  preview: null,
  login: null,
};

export const reportOf = (parts: Partial<CloudReport> = {}): CloudReport => ({
  kind: "sync",
  startedAt: Date.now() - 20 * MINUTE,
  endedAt: Date.now() - 18 * MINUTE,
  end: "done",
  error: null,
  waits: false,
  headline: "12 threads saved. 3 threads brought up to date.",
  lines: [
    {
      tone: "info",
      text: "Both PCs went on with “Repair the search”. The other version is next to it as “Repair the search (from Office PC, Dec 26, 10:41 PM)”.",
      thread: "thread:2",
    },
    {
      tone: "info",
      text: "“Tidy up the tests” is still working and follows afterwards.",
      thread: "thread:9",
    },
  ],
  ...parts,
});

export const RUNNING: CloudRunning = {
  kind: "sync",
  paused: false,
  phase: "save",
  done: 48,
  total: 148,
  bytes: 220 * 1024 * 1024,
  title: "Build the start page",
};

export const project = (
  id: string,
  title: string,
  parts: Partial<CloudProject> = {},
): CloudProject => ({
  id,
  title,
  here: true,
  selected: true,
  chosen: null,
  suggestions: [
    { kind: "same_id", folder: `D:\\Projects\\${title}`, projectId: id },
    { kind: "choose" },
    { kind: "none" },
  ],
  ...parts,
});

/** One that is here, one whose folder was found, one only git has, one nobody knows here. */
export const PROJECTS: CloudProjects = {
  projects: [
    project("website", "Website", {
      here: false,
      suggestions: [
        { kind: "same_git", folder: "D:\\Projects\\Website", projectId: "website-here" },
        { kind: "clone", folder: "D:\\Projects\\Website-2", url: "https://github.com/ada/website" },
        { kind: "choose" },
        { kind: "none" },
      ],
    }),
    project("docs", "Docs", {
      here: false,
      suggestions: [
        { kind: "clone", folder: "D:\\Projects\\Docs", url: "https://github.com/ada/docs" },
        { kind: "choose" },
        { kind: "none" },
      ],
    }),
    project("garden", "Garden plan", {
      here: false,
      suggestions: [{ kind: "choose" }, { kind: "none" }],
    }),
  ],
  withoutProject: { selected: true },
};

const MB = 1024 * 1024;
const thread = (
  id: string,
  title: string,
  from: { id: string; title: string } | null,
  parts: Partial<CloudFetchThread> = {},
): CloudFetchThread => ({
  id,
  title,
  project: from,
  from: "Office PC",
  updatedAt: new Date(Date.now() - DAY).toISOString(),
  selected: true,
  bytes: 4 * MB,
  state: "new",
  waits: null,
  ...parts,
});
const WEBSITE = { id: "website", title: "Website" };

export const IN_CLOUD: readonly CloudFetchThread[] = [
  thread("thread:1", "Build the start page", WEBSITE, { state: "newer", bytes: 21 * MB }),
  thread("thread:2", "Repair the search", WEBSITE, {
    state: "conflict",
    updatedAt: new Date(Date.now() - 3 * DAY).toISOString(),
  }),
  thread("thread:3", "Check the old notes", WEBSITE, {
    updatedAt: new Date(Date.now() - 80 * DAY).toISOString(),
  }),
  ...Array.from({ length: 9 }, (_, index) =>
    thread(`thread:w${index}`, `Small change ${index + 1}`, WEBSITE, {
      updatedAt: new Date(Date.now() - (90 + index) * DAY).toISOString(),
    }),
  ),
  thread("thread:20", "Here already", WEBSITE, { state: "same" }),
  thread("thread:4", "Write the introduction", { id: "docs", title: "Docs" }),
  thread("thread:5", "Sketch the beds", { id: "garden", title: "Garden plan" }),
  thread("thread:6", "Compare two routers", null, { bytes: 2 * MB }),
  thread("thread:7", "Thrown away here", null, { state: "deleted_here" }),
];

export const TO_SAVE: readonly CloudSaveThread[] = [
  ...Array.from({ length: 146 }, (_, index) => ({
    id: `thread:s${index}`,
    selected: true,
    bytes: 8 * MB,
    state: "new",
  })),
  { id: "thread:b", selected: true, bytes: null, state: "busy" },
  { id: "thread:x", selected: false, bytes: 90 * MB, state: "new" },
];

export const connected = (parts: Partial<CloudSyncState> = {}): Partial<CloudSyncState> => ({
  connected: true,
  cloud: { kind: "folder" },
  ...parts,
});
