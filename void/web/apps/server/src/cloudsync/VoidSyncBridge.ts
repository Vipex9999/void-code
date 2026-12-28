/**
 * What the Cloud Sync extension may ask of the server.
 *
 * The extension runs in this process (void/extensions), so the way to it is an object in it and not
 * another address: nothing here can be reached from the network. The object only waits. Nothing is
 * read or written before the extension calls it, and it goes when the server stops.
 */
import { CommandId, ProjectId, ThreadId } from "@t3tools/contracts";
import type * as Digest from "effect/crypto/Digest";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import type * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import type * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as NodeWorkerThreads from "node:worker_threads";

import type * as ServerConfig from "../config.ts";
import type * as EventSink from "../orchestration-v2/EventSink.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import type * as ProviderSessionManager from "../orchestration-v2/ProviderSessionManager.ts";
import * as ThreadCommandExecutor from "../orchestration-v2/ThreadCommandExecutor.ts";
import * as ThreadViewers from "../orchestration-v2/ThreadViewers.ts";
import * as ProjectService from "../project/ProjectService.ts";
import type * as ServerSettings from "../serverSettings.ts";
import {
  inSnapshot,
  listOf,
  membersOf,
  membersAtRest,
  voidSyncExport,
  type VoidSyncExport,
  type VoidSyncExportOptions,
  VoidSyncExportRefused,
  type VoidSyncListed,
  type VoidSyncPlace,
  type VoidSyncPlacement,
  voidSyncRevision,
  type VoidSyncSection,
} from "./VoidSyncExport.ts";
import { type VoidSyncHost, voidSyncHost } from "./VoidSyncHost.ts";
import {
  endSessions,
  voidSyncImport,
  type VoidSyncImport,
  type VoidSyncImportOptions,
  VoidSyncImportRefused,
  type VoidSyncImportStep,
  type VoidSyncPlaced,
} from "./VoidSyncImport.ts";
import { voidSyncIsMuted } from "./VoidSyncMuted.ts";
import { voidSyncReadiness } from "./VoidSyncReady.ts";

export const VOID_SYNC_BRIDGE = Symbol.for("void.cloud-sync.v1");

type Later<A> = A | Promise<A>;
interface Stoppable {
  /** Ends the work. Before the new state is written nothing stays of it. */
  readonly signal?: AbortSignal;
}

export interface VoidSyncBridgeExport extends Stoppable {
  readonly threadId: string;
  readonly place: (place: VoidSyncPlace) => Later<VoidSyncPlacement>;
  readonly onSection?: (section: VoidSyncSection) => Later<void>;
  readonly includeDeleted?: boolean;
}

export interface VoidSyncBridgePackage
  extends
    Omit<
      VoidSyncImportOptions<never, never>,
      "place" | "placeFiles" | "placeSessions" | "onStep" | "upgrades"
    >,
    Stoppable {
  readonly place: VoidSyncBridgeExport["place"];
  readonly placeFiles?: (placed: VoidSyncPlaced) => Later<void>;
  readonly placeSessions?: (placed: VoidSyncPlaced) => Later<void>;
  readonly onStep?: (step: VoidSyncImportStep, result?: VoidSyncImport) => Later<void>;
}

/** Why something was not done, as `reason` and `detail`. Anything else is a fault. */
export class VoidSyncBridgeRefused extends Schema.TaggedError<VoidSyncBridgeRefused>()(
  "VoidSyncBridgeRefused",
  {
    threadId: Schema.String,
    reason: Schema.String,
    detail: Schema.NullOr(Schema.String),
    message: Schema.String,
  },
) {}
const refusedAs = ({
  threadId,
  reason,
  detail,
  message,
}: VoidSyncExportRefused | VoidSyncImportRefused) =>
  new VoidSyncBridgeRefused({ threadId, reason, detail, message });

export interface VoidSyncBridge {
  /** Done as soon as the server takes commands. Nothing may be brought in before. */
  readonly ready: Promise<void>;
  /** Over with the first step of the server's end. Nobody waits for whoever listens. */
  readonly closing: AbortSignal;
  /** Folders and agent accounts of this PC, as they are now. */
  readonly host: () => Promise<VoidSyncHost>;
  /** The migration this PC's database is at. Packages of a newer one are refused. */
  readonly schema: () => Promise<number>;
  /** Every thread that makes a package of its own, deleted ones included. */
  readonly listThreads: () => Promise<ReadonlyArray<VoidSyncListed>>;
  /** Moves with everything that happens to the thread. Unchanged means nothing to do. */
  readonly revision: (threadId: string) => Promise<number>;
  /** Null when the thread can be taken now, otherwise why not. */
  readonly quietState: (threadId: string) => Promise<{
    readonly reason: string;
    readonly detail: string | null;
  } | null>;
  readonly exportThread: (options: VoidSyncBridgeExport) => Promise<VoidSyncExport>;
  readonly applyPackage: (options: VoidSyncBridgePackage) => Promise<VoidSyncImport>;
  /** Ends the thread's sessions, so its next message starts from what is in their files. */
  readonly detach: (threadId: string) => Promise<void>;
  /** Somebody has the thread or one below it open, here or on a phone. */
  readonly isViewed: (threadId: string) => Promise<boolean>;
  /** The project of a folder, made when there is none. */
  readonly ensureProject: (project: {
    readonly folder: string;
    readonly title: string;
  }) => Promise<{ readonly projectId: string; readonly created: boolean }>;
  /** The projects here, "No project" included. That one has the folder of all threads without one. */
  readonly listProjects: () => Promise<
    ReadonlyArray<{ readonly projectId: string; readonly title: string; readonly folder: string }>
  >;
  /** Deletes a side chat or a subagent's thread, whose turns went into a copy before. */
  readonly deleteThread: (threadId: string) => Promise<void>;
  /** The size of the database, for whoever wants to copy it. */
  readonly databaseSize: () => Promise<number>;
  /** Writes a copy of the whole database into a file that is not there yet, and reads it once. */
  readonly backup: (options: { readonly file: string } & Stoppable) => Promise<void>;
  /** Whether a run came here from another PC, where it was reported already. */
  readonly isMuted: (threadId: string, runId: string | null) => boolean;
}

/** What a function of the extension failed with, handed back as it was. */
class ExtensionFailed extends Schema.TaggedError<ExtensionFailed>()("VoidSyncExtensionFailed", {
  cause: Schema.Defect(),
}) {}
const later = <A>(call: () => Later<A>) =>
  Effect.tryPromise({
    try: async () => call(),
    catch: (cause) => new ExtensionFailed({ cause }),
  });

type Services =
  | Digest.Digest
  | EventSink.EventSinkV2
  | FileSystem.FileSystem
  | Orchestrator.OrchestratorV2
  | Path.Path
  | ProjectService.ProjectService
  | ProviderSessionManager.ProviderSessionManagerV2
  | ServerConfig.ServerConfig
  | ServerSettings.ServerSettingsService
  | SqlClient.SqlClient
  | ThreadCommandExecutor.ThreadCommandExecutor
  | ThreadViewers.ThreadViewers;

const isRefused = Schema.is(Schema.Union([VoidSyncExportRefused, VoidSyncImportRefused]));
const isExtensionFailed = Schema.is(ExtensionFailed);

/**
 * On a thread and a connection of its own: a gigabyte takes seconds, and neither the server nor its
 * database may wait for that. With WAL those who write go on meanwhile.
 */
const COPY = `
const { workerData } = require("node:worker_threads");
const { DatabaseSync } = require("node:sqlite");
const from = new DatabaseSync(workerData.from, { readOnly: true });
from.exec("PRAGMA busy_timeout = 5000");
from.prepare("VACUUM INTO ?").run(workerData.to);
from.close();
const copy = new DatabaseSync(workerData.to, { readOnly: true });
const found = copy.prepare("PRAGMA quick_check(1)").get().quick_check;
copy.close();
if (found !== "ok") throw new Error("The copy of the database is damaged.");
`;
const copyDatabase = (from: string, to: string, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    signal?.throwIfAborted();
    const worker = new NodeWorkerThreads.Worker(COPY, { eval: true, workerData: { from, to } });
    const stop = () => {
      reject(signal!.reason);
      void worker.terminate();
    };
    signal?.addEventListener("abort", stop, { once: true });
    worker.once("error", reject);
    worker.once("exit", (code) => {
      signal?.removeEventListener("abort", stop);
      if (code === 0) resolve();
      else reject(new Error("The copy of the database was not finished."));
    });
  });
/** The file of the database, as SQLite itself names it. */
const databaseFile = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const files = yield* sql<{ readonly name: string; readonly file: string }>`
    PRAGMA database_list
  `;
  return files.find(({ name }) => name === "main")!.file;
});

const make = (closing: AbortSignal) =>
  Effect.gen(function* () {
    const runExit = Effect.runPromiseExitWith(yield* Effect.context<Services>());
    const ask = async <A, E>(effect: Effect.Effect<A, E, Services>, signal?: AbortSignal) => {
      const exit = await runExit(effect, signal === undefined ? undefined : { signal });
      if (Exit.isSuccess(exit)) return exit.value;
      signal?.throwIfAborted();
      const cause = Cause.squash(exit.cause);
      if (isRefused(cause)) throw refusedAs(cause);
      throw isExtensionFailed(cause) ? cause.cause : cause;
    };

    const exportOptions = ({ threadId, place, onSection, includeDeleted }: VoidSyncBridgeExport) =>
      ({
        threadId: ThreadId.make(threadId),
        place: (where) => later(() => place(where)),
        ...(onSection === undefined
          ? {}
          : { onSection: (section) => later(() => onSection(section)) }),
        ...(includeDeleted === undefined ? {} : { includeDeleted }),
      }) satisfies VoidSyncExportOptions<ExtensionFailed, never>;

    return {
      ready: voidSyncReadiness(),
      closing,
      host: () => ask(voidSyncHost),
      schema: () =>
        ask(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) => sql<{ readonly id: number }>`
            SELECT MAX(migration_id) AS id FROM effect_sql_migrations
          `,
          ).pipe(Effect.map(([row]) => row!.id)),
        ),
      listThreads: () => ask(inSnapshot(listOf())),
      revision: (threadId) => ask(voidSyncRevision(ThreadId.make(threadId))),
      quietState: (threadId) =>
        ask(
          inSnapshot(membersAtRest(threadId, false)).pipe(
            Effect.as(null),
            Effect.catchTags({
              VoidSyncExportRefused: ({ reason, detail }) => Effect.succeed({ reason, detail }),
            }),
          ),
        ),
      exportThread: (options) => ask(voidSyncExport(exportOptions(options)), options.signal),
      applyPackage: ({ signal, place, placeFiles, placeSessions, onStep, ...options }) =>
        ask(
          voidSyncImport<ExtensionFailed, never>({
            ...options,
            place: (where) => later(() => place(where)),
            ...(placeFiles === undefined
              ? {}
              : { placeFiles: (placed) => later(() => placeFiles(placed)) }),
            ...(placeSessions === undefined
              ? {}
              : { placeSessions: (placed) => later(() => placeSessions(placed)) }),
            ...(onStep === undefined
              ? {}
              : { onStep: (step, result) => later(() => onStep(step, result)) }),
          }),
          signal,
        ),
      detach: (threadId) =>
        ask(
          Effect.gen(function* () {
            const executor = yield* ThreadCommandExecutor.ThreadCommandExecutor;
            yield* executor.withLock(
              ThreadId.make(threadId),
              Effect.gen(function* () {
                const { ids } = yield* membersAtRest(threadId, false);
                if (yield* endSessions(JSON.stringify(ids))) return;
                return yield* new VoidSyncExportRefused({
                  threadId,
                  reason: "busy",
                  detail: "agent",
                });
              }),
            );
          }),
        ),
      isViewed: (threadId) =>
        ask(
          Effect.gen(function* () {
            const viewers = yield* ThreadViewers.ThreadViewers;
            const { ids } = yield* inSnapshot(membersOf(threadId));
            return ids.some((id) => viewers.isViewed(id));
          }),
        ),
      ensureProject: ({ folder, title }) =>
        ask(
          ProjectService.ProjectService.use((projects) =>
            projects.bootstrap({
              commandId: CommandId.make(`void-cloud-sync:${crypto.randomUUID()}`),
              projectId: ProjectId.make(crypto.randomUUID()),
              title,
              workspaceRoot: folder,
            }),
          ).pipe(Effect.map(({ project, created }) => ({ projectId: project.id, created }))),
        ),
      listProjects: () =>
        ask(
          Effect.flatMap(
            SqlClient.SqlClient,
            (sql) => sql<{
              readonly projectId: string;
              readonly title: string;
              readonly folder: string;
            }>`
            SELECT project_id AS "projectId", title, workspace_root AS folder
            FROM projection_projects WHERE deleted_at IS NULL ORDER BY rowid
          `,
          ),
        ),
      deleteThread: (threadId) =>
        ask(
          Orchestrator.OrchestratorV2.use((orchestrator) =>
            orchestrator.dispatch({
              type: "thread.delete",
              commandId: CommandId.make(`void-cloud-sync:${crypto.randomUUID()}`),
              threadId: ThreadId.make(threadId),
            }),
          ).pipe(Effect.asVoid),
        ),
      databaseSize: () =>
        ask(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const [found] = yield* sql<{ readonly bytes: number }>`
            SELECT page_count * page_size AS bytes FROM pragma_page_count, pragma_page_size
          `;
            return found!.bytes;
          }),
        ),
      backup: async ({ file, signal }) => copyDatabase(await ask(databaseFile), file, signal),
      isMuted: voidSyncIsMuted,
    } satisfies VoidSyncBridge;
  });

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const closing = new AbortController();
    const bridge = yield* make(closing.signal);
    yield* Effect.acquireRelease(
      Effect.sync(() => Reflect.set(globalThis, VOID_SYNC_BRIDGE, bridge)),
      () =>
        Effect.sync(() => {
          closing.abort();
          // A server that starts before the old one is gone has put its own there.
          if (Reflect.get(globalThis, VOID_SYNC_BRIDGE) === bridge) {
            Reflect.deleteProperty(globalThis, VOID_SYNC_BRIDGE);
          }
        }),
    );
  }),
);
