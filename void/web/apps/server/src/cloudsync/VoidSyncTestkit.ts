/**
 * Two PCs for the tests of Cloud Sync: each has its own server, database and folders, a scripted
 * Claude that keeps its sessions like the CLI does, and one thread with tools, two subagents, a
 * picture and a fork. Every folder is temporary and all data is invented.
 */
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert } from "@effect/vitest";
import type { SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import {
  type ChatAttachment,
  ClaudeSettings,
  CodexSettings,
  CommandId,
  EnvironmentId,
  EventId,
  MessageId,
  type ModelSelection,
  OrchestrationV2AppThreadJson,
  type OrchestrationV2Command,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ThreadProjection,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { readProviderReplayTranscript } from "@t3tools/provider-testing/replayTranscript";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import { createAttachmentId } from "../attachmentStore.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import {
  PUBLISH_AGENT_ACTIVITY_SECRET,
  RELAY_ENVIRONMENT_CREDENTIAL_SECRET,
  RELAY_ISSUER_SECRET,
  RELAY_URL_SECRET,
} from "../cloud/config.ts";
import * as EnvironmentKeys from "../cloud/environmentKeys.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ClaudeAdapterV2 from "../orchestration-v2/Adapters/ClaudeAdapterV2.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import { CLAUDE_MODEL_SELECTION } from "../orchestration-v2/testkit/fixtures/shared.ts";
import { runOrchestratorV2Scenario } from "../orchestration-v2/testkit/OrchestratorScenario.ts";
import {
  layerWithRegistry,
  makeReplayServerConfig,
  type ProviderReplayLayerOptions,
} from "../orchestration-v2/testkit/ProviderReplayHarness.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ThreadSearch from "../orchestration-v2/ThreadSearch.ts";
import * as ThreadViewers from "../orchestration-v2/ThreadViewers.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as RuntimeLayer from "../orchestration-v2/runtimeLayer.ts";
import * as ProjectEnrichmentService from "../project/ProjectEnrichmentService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderInstallationGate from "../provider/ProviderInstallationGate.ts";
import * as AgentAwarenessRelay from "../relay/AgentAwarenessRelay.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import * as VoidSyncBridge from "./VoidSyncBridge.ts";
import {
  makeFingerprint,
  voidSyncExport,
  type VoidSyncExportOptions,
  type VoidSyncSection,
} from "./VoidSyncExport.ts";
import { voidSyncImport, type VoidSyncImportOptions } from "./VoidSyncImport.ts";
import { VOID_SYNC_TABLES, VOID_SYNC_THREADS, voidSyncContent } from "./VoidSyncTables.ts";

export type Row = Readonly<Record<string, unknown>>;
export type Package = ReadonlyMap<string, ReadonlyArray<Row>>;

export const claudeSettings = Schema.decodeSync(ClaudeSettings)({});
export const codexSettings = Schema.decodeSync(CodexSettings)({});
export const layerNode = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
export const json = (value: unknown) => JSON.parse(String(value)) as Record<string, unknown>;

export const SUBAGENT_PROMPT =
  "Spawn 2 subagents, one to read package.json and one to read tsconfig.json";

export const recordedSubagentFrames = Effect.gen(function* () {
  const transcript = yield* readProviderReplayTranscript(
    new URL(
      "../orchestration-v2/testkit/fixtures/subagent/claude_transcript.ndjson",
      import.meta.url,
    ),
  );
  return transcript.entries.flatMap((entry) =>
    entry.type === "emit_inbound" && isRecord(entry.frame) ? [entry.frame] : [],
  );
});

export interface OpenedQuery {
  readonly sessionId: string;
  readonly resumed: boolean;
  readonly cwd: string;
}

/** The folder Claude keeps a working folder's sessions in. */
export const claudeProjectFolder = (cwd: string) => cwd.replace(/[^a-zA-Z0-9]/g, "-");

export const promptText = (message: SDKUserMessage) =>
  typeof message.message.content === "string"
    ? message.message.content
    : message.message.content
        .map((block) => (block.type === "text" ? block.text : `[${block.type}]`))
        .join("\n");

/**
 * Behaves like the CLI where a moved thread can tell: it saves a session under the working folder
 * and resumes one only from there, failing with the CLI's own "not found" otherwise.
 */
export const makeScriptedClaude = Effect.fn("makeScriptedClaude")(function* (claudeDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const subagentFrames = yield* recordedSubagentFrames;
  const opened: Array<OpenedQuery> = [];
  const prompts: Array<{ readonly sessionId: string; readonly text: string }> = [];

  const sessionFile = (cwd: string, sessionId: string) =>
    path.join(claudeDir, "projects", claudeProjectFolder(cwd), `${sessionId}.jsonl`);
  const append = (file: string, line: Record<string, unknown>) =>
    fs
      .makeDirectory(path.dirname(file), { recursive: true })
      .pipe(
        Effect.andThen(fs.writeFileString(file, `${JSON.stringify(line)}\n`, { flag: "a" })),
        Effect.orDie,
      );

  const answer = (sessionId: string, cwd: string, text: string): ReadonlyArray<unknown> => {
    const init = {
      type: "system",
      subtype: "init",
      agents: [],
      apiKeySource: "none",
      claude_code_version: "2.1.111",
      cwd,
      tools: [],
      mcp_servers: [],
      model: CLAUDE_MODEL_SELECTION.model,
      permissionMode: "bypassPermissions",
      slash_commands: [],
      output_style: "default",
      skills: [],
      plugins: [],
      uuid: crypto.randomUUID(),
      session_id: sessionId,
    };
    if (text.endsWith(SUBAGENT_PROMPT)) {
      return [init, ...subagentFrames.map((frame) => ({ ...frame, session_id: sessionId }))];
    }
    const reply = `Answer ${prompts.length} from session ${sessionId}`;
    const usage = { input_tokens: 3, output_tokens: 6 };
    return [
      init,
      {
        type: "assistant",
        message: {
          model: CLAUDE_MODEL_SELECTION.model,
          id: `msg_${crypto.randomUUID()}`,
          type: "message",
          role: "assistant",
          content: [{ type: "text", text: reply }],
          stop_reason: null,
          stop_sequence: null,
          usage,
        },
        parent_tool_use_id: null,
        session_id: sessionId,
        uuid: crypto.randomUUID(),
      },
      {
        type: "result",
        subtype: "success",
        is_error: false,
        duration_ms: 1,
        duration_api_ms: 1,
        num_turns: 1,
        result: reply,
        stop_reason: "end_turn",
        session_id: sessionId,
        total_cost_usd: 0,
        usage,
        modelUsage: {},
        permission_denials: [],
        uuid: crypto.randomUUID(),
      },
    ];
  };

  const runner = ClaudeAdapterV2.ClaudeAgentSdkQueryRunner.of({
    allocateSessionId: Effect.sync(() => crypto.randomUUID()),
    open: Effect.fn("ScriptedClaude.open")(function* (input) {
      const { options } = input;
      const cwd = options.cwd ?? "";
      const sessionId = options.resume ?? options.sessionId ?? "";
      const file = sessionFile(cwd, sessionId);
      const messages = yield* Queue.unbounded<
        SDKMessage,
        ClaudeAdapterV2.ClaudeAgentSdkQueryRunnerError
      >();
      opened.push({ sessionId, resumed: options.resume !== undefined, cwd });
      const known = yield* fs.exists(file).pipe(Effect.orDie);
      if (options.resume !== undefined && !known) {
        yield* Queue.fail(
          messages,
          new ClaudeAdapterV2.ClaudeAgentSdkQueryRunnerError({
            method: "query",
            cause: new ClaudeAdapterV2.ClaudeConversationNotFoundError({
              cause: `No conversation found with session ID: ${sessionId}`,
            }),
          }),
        );
      }
      return {
        messages: Stream.fromQueue(messages),
        offer: Effect.fn("ScriptedClaude.offer")(function* (message) {
          const text = promptText(message);
          prompts.push({ sessionId, text });
          if (options.resume !== undefined && !known) return;
          yield* append(file, { type: "user", sessionId, cwd, message: message.message });
          for (const frame of answer(sessionId, cwd, text)) {
            if (isRecord(frame) && (frame.type === "assistant" || frame.type === "user")) {
              yield* append(file, { ...frame, sessionId, cwd });
            }
            yield* Queue.offer(messages, frame as SDKMessage);
          }
        }),
        setModel: () => Effect.void,
        applyFlagSettings: () => Effect.void,
        setPermissionMode: () => Effect.void,
        renameSession: () => Effect.void,
        stopTask: () => Effect.void,
        backgroundTasks: () => Effect.succeed(true),
        mcpServerStatus: Effect.succeed([]),
        readMcpResource: () => Effect.die("unexpected MCP resource read"),
        mcpAuthenticate: () => Effect.die("unexpected MCP sign-in"),
        mcpSubmitOAuthCallbackUrl: () => Effect.die("unexpected MCP sign-in"),
        reconnectMcpServer: () => Effect.die("unexpected MCP reconnect"),
        callMcpTool: () => Effect.die("unexpected MCP tool call"),
        listPermissionRules: Effect.succeed([]),
        interrupt: Effect.void,
        close: Queue.shutdown(messages).pipe(Effect.asVoid),
      } satisfies ClaudeAdapterV2.ClaudeAgentSdkQuerySession;
    }),
    forkSession: Effect.fn("ScriptedClaude.forkSession")(function* (input) {
      const projects = path.join(claudeDir, "projects");
      for (const folder of yield* fs.readDirectory(projects).pipe(Effect.orDie)) {
        const file = path.join(projects, folder, `${input.sessionId}.jsonl`);
        if (!(yield* fs.exists(file).pipe(Effect.orDie))) continue;
        const sessionId = crypto.randomUUID();
        yield* fs
          .copyFile(file, path.join(projects, folder, `${sessionId}.jsonl`))
          .pipe(Effect.orDie);
        return { sessionId };
      }
      return yield* new ClaudeAdapterV2.ClaudeAgentSdkQueryRunnerError({
        method: "forkSession",
        cause: `No conversation found with session ID: ${input.sessionId}`,
      });
    }),
    subagentLaunchToolUseId: () => Effect.succeed(null),
    subagentModel: () => Effect.succeed(null),
    assertComplete: Effect.void,
  });
  return { runner, opened, prompts, sessionFile };
});

export type Adapter = ProviderAdapter.ProviderAdapterV2["Service"];

/**
 * What the anchor planned for `ProviderTurnStartService` does: it tells the adapter that this
 * session comes from elsewhere, so a missing one fails before the CLI starts.
 */
export const saysSessionIsImported = (adapter: Adapter): Adapter => ({
  ...adapter,
  openSession: (input) =>
    adapter.openSession(input).pipe(
      Effect.map((session) => ({
        ...session,
        resumeThread: (thread) => session.resumeThread({ ...thread, importedNativeSession: true }),
      })),
    ),
});

export interface PcOptions {
  /** Runs Claude with `importedNativeSession` set on every resume. */
  readonly sessionsAreImported?: boolean;
}

export const makePc = Effect.fn("makePc")(function* (name: string, options: PcOptions = {}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* makeReplayServerConfig(`cloud-sync-${name}`);
  const claudeDir = path.join(config.baseDir, "claude");
  yield* fs.makeDirectory(path.join(claudeDir, "projects"), { recursive: true });
  const workspace = yield* checkpointWorkspace(`cloud-sync-${name}`);
  const claude = yield* makeScriptedClaude(claudeDir);
  const registry = ProviderAdapterRegistry.layerFromAdaptersEffect(
    ClaudeAdapterV2.createClaudeAdapterV2(
      {
        instanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID,
        displayName: undefined,
        environment: [{ name: "CLAUDE_CONFIG_DIR", value: claudeDir, sensitive: false }],
        enabled: true,
        config: claudeSettings,
      },
      {},
    ).pipe(
      Effect.map((adapter) => [
        options.sessionsAreImported === true ? saysSessionIsImported(adapter) : adapter,
      ]),
    ),
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(ClaudeAdapterV2.ClaudeAgentSdkQueryRunner, claude.runner),
        IdAllocator.layer,
        ProviderInstallationGate.layer,
        Layer.succeed(ServerConfig.ServerConfig, config),
      ).pipe(Layer.provideMerge(layerNode)),
    ),
  );
  return { name, config, workspace, claude, registry };
});
export type Pc = Pick<
  Effect.Success<ReturnType<typeof makePc>>,
  "name" | "config" | "workspace"
> & {
  readonly registry: Parameters<typeof layerWithRegistry>[1];
};

/**
 * Runs `effect` in this PC's server, which starts for it and stops after it. `local` keeps it from
 * sharing services, and with them the database, with another PC's server that is running around it.
 */
export const onPc = <A, E, R>(
  pc: Pc,
  effect: Effect.Effect<A, E, R>,
  options: ProviderReplayLayerOptions = {},
) =>
  Effect.gen(function* () {
    const database = Layer.succeedContext(
      yield* Layer.build(
        SqlitePersistence.layerFromPath(pc.config.dbPath).pipe(Layer.provide(layerNode)),
      ),
    );
    const server = layerWithRegistry(
      { name: `cloud-sync-${pc.name}`, runtimePolicyOverride: { cwd: pc.workspace } },
      pc.registry,
      { ...options, databaseLayer: database },
    );
    return yield* effect.pipe(
      Effect.provide(
        Layer.mergeAll(
          server,
          ThreadSearch.layer.pipe(Layer.provide(database)),
          // The one the server has: layers are shared by reference.
          ThreadViewers.layer,
          database,
        ),
        { local: true },
      ),
    );
  }).pipe(Effect.scoped);

const NOTHING_KNOWN = {
  repositoryIdentity: null,
  faviconPath: null,
  repositoryIdentityResolved: false,
};
/** The bridge of the server that started last. */
export const bridgeHere = () =>
  Reflect.get(globalThis, VoidSyncBridge.VOID_SYNC_BRIDGE) as
    | VoidSyncBridge.VoidSyncBridge
    | undefined;
/** The projects of the real server. Only what it shows of a folder and its Git is left out. */
const layerProjects = RuntimeLayer.layerProjectService.pipe(
  Layer.provide(
    Layer.mergeAll(
      Layer.succeed(WorkspacePaths.WorkspacePaths, {
        normalizeWorkspaceRoot: (folder) => Effect.succeed(folder),
        resolveRelativePathWithinRoot: () => Effect.die("unused"),
      }),
      Layer.mock(ProjectEnrichmentService.ProjectEnrichmentService)({
        peek: () => Effect.succeed(NOTHING_KNOWN),
        getAvailable: () => Effect.succeed(NOTHING_KNOWN),
        request: () => Effect.void,
        invalidate: () => Effect.void,
        subscribeChanges: Effect.never,
      }),
      ServerSettings.layerTest(),
    ),
  ),
);
/** Puts the bridge of this PC's server into its place, for as long as the scope lasts. */
export const startBridge = (
  pc: Pc,
  settings: Parameters<typeof ServerSettings.layerTest>[0] = {},
) =>
  Layer.build(
    Layer.fresh(VoidSyncBridge.layer).pipe(
      Layer.provide(layerProjects),
      Layer.provide(ServerSettings.layerTest(settings)),
      Layer.provide(Layer.succeed(ServerConfig.ServerConfig, pc.config)),
    ),
  );

export const projectId = ProjectId.make("project-cloud-sync");
export const mainThreadId = ThreadId.make("thread-cloud-sync-main");
export const forkThreadId = ThreadId.make("thread-cloud-sync-fork");

export const addProject = (pc: Pc) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) => sql`
      INSERT INTO projection_projects
        (project_id, title, workspace_root, scripts_json, created_at, updated_at)
      VALUES (${projectId}, 'Example', ${pc.workspace}, '[]',
        '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')
    `,
  );

let commandCount = 0;
export const nextCommandId = () => CommandId.make(`command-cloud-sync-${++commandCount}`);

export const createThread = (
  threadId: ThreadId,
  modelSelection: ModelSelection = CLAUDE_MODEL_SELECTION,
): OrchestrationV2Command => ({
  type: "thread.create",
  createdBy: "user",
  creationSource: "web",
  commandId: nextCommandId(),
  threadId,
  projectId,
  title: "Thread from PC A",
  modelSelection,
  runtimeMode: "full-access",
  interactionMode: "default",
  branch: null,
  worktreePath: null,
});

export const sendMessage = (
  threadId: ThreadId,
  text: string,
  options: {
    readonly attachments?: ReadonlyArray<ChatAttachment>;
    readonly modelSelection?: ModelSelection;
  } = {},
): OrchestrationV2Command => ({
  type: "message.dispatch",
  createdBy: "user",
  creationSource: "web",
  commandId: nextCommandId(),
  threadId,
  messageId: MessageId.make(`message-cloud-sync-${commandCount}`),
  text,
  attachments: [...(options.attachments ?? [])],
  modelSelection: options.modelSelection ?? CLAUDE_MODEL_SELECTION,
  dispatchMode: { type: "start_immediately" },
});

/** Dispatches the commands, waits until the thread rests and returns it. */
export const run = (threadId: ThreadId, ...commands: ReadonlyArray<OrchestrationV2Command>) =>
  runOrchestratorV2Scenario({
    name: "cloud-sync",
    commands,
    steps: [
      ...commands.map((command) => ({ type: "dispatch", command, await: true }) as const),
      { type: "await_thread_idle", threadId },
    ],
    projectionThreadIds: [threadId],
  }).pipe(Effect.map((result) => result.projections.get(threadId)!));

/** Waits for what a turn leaves to do after it, like its snapshot. */
export const effectsDone = Effect.flatMap(SqlClient.SqlClient, (sql) =>
  Effect.sleep("20 millis").pipe(
    Effect.andThen(
      sql`SELECT 1 FROM orchestration_v2_effect_outbox WHERE status IN ('pending', 'running')`,
    ),
    Effect.repeat({ until: (open) => open.length === 0, times: 400 }),
  ),
);

export const runStatuses = (projection: OrchestrationV2ThreadProjection) =>
  projection.runs.map((entry) => entry.status);

export const PICTURE = new Uint8Array(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
    "base64",
  ),
);

export const PROJECTION = "orchestration_v2_projection_";
export const THREADS = VOID_SYNC_THREADS;
/** Table, the column that names the thread, and the key. */
export const TABLES = VOID_SYNC_TABLES.map(
  ({ table, thread, key }) => [table, thread, key.at(-1)!] as const,
);

/** Leaves every folder as it is. */
export const asWritten = () =>
  Effect.succeed({ keepsFolder: false, toPackage: (_table: string, row: Row) => row });

/** The rows of the sections, per table and in the order they were stored. */
export const rowsOf = (sections: ReadonlyArray<VoidSyncSection>): Package => {
  const rows = new Map<string, Array<Row>>(VOID_SYNC_TABLES.map(({ table }) => [table, []]));
  for (const { text } of sections) {
    for (const line of text.trimEnd().split("\n")) {
      const [table, row] = JSON.parse(line) as [string, Row];
      rows.get(table)!.push(row);
    }
  }
  return rows;
};

/** A thread as Cloud Sync takes it, here with the folders as they are. */
export const exportThread = Effect.fn("exportThread")(function* (
  threadId: ThreadId,
  options: Partial<VoidSyncExportOptions<never, never>> = {},
) {
  const sections: Array<VoidSyncSection> = [];
  const result = yield* voidSyncExport({
    threadId,
    place: asWritten,
    onSection: (section) => Effect.sync(() => void sections.push(section)),
    ...options,
  });
  return { ...result, texts: sections, package: rowsOf(sections) };
});

const HERE = "<here>";
const eachString = (row: Row, change: (text: string) => string): Row =>
  Object.fromEntries(
    Object.entries(row).map(([key, value]) => [
      key,
      typeof value === "string" ? change(value) : value,
    ]),
  );
/** Writes the PC's folder as a placeholder and back, as lib/paths.mjs does with more care. */
export const foldersOf = (pc: Pick<Pc, "workspace">) => ({
  place: () =>
    Effect.succeed({
      keepsFolder: false,
      toPackage: (_table: string, row: Row) =>
        eachString(row, (text) => text.replaceAll(pc.workspace, HERE)),
    }),
  fromPackage: (_table: string, row: Row) =>
    eachString(row, (text) => text.replaceAll(HERE, pc.workspace)),
});

export type Exported = Effect.Success<ReturnType<typeof exportThread>>;

/** Brings an exported thread in, as one this PC and the cloud have nothing in common of. */
export const bringIn = <E = never, R = never>(
  pc: Pick<Pc, "workspace">,
  from: Exported,
  options: Partial<VoidSyncImportOptions<E, R>> = {},
) =>
  voidSyncImport<E, R>({
    header: from,
    sections: from.texts.map(({ text }) => text),
    projectId,
    base: null,
    ...foldersOf(pc),
    ...options,
  });

/** The same package with other rows, as if it had been exported like that. */
export const repack = (from: Exported, rows: Package): Exported => {
  const texts = [...rows].map(([table, entries]) => ({
    name: `${table}/1`,
    rows: entries.length,
    text: entries.map((row) => `${JSON.stringify([table, row])}\n`).join(""),
  }));
  const deleted = new Set(
    rows.get(THREADS)!.flatMap((row) => (row.deleted_at === null ? [] : [row.thread_id])),
  );
  const fingerprint = makeFingerprint();
  for (const [table, entries] of rows) {
    const { thread } = VOID_SYNC_TABLES.find((entry) => entry.table === table)!;
    for (const row of entries) {
      const owner = row[thread];
      if (deleted.has(owner) && (table === THREADS || owner !== from.threadId)) continue;
      const content = voidSyncContent(
        table,
        typeof row.payload_json === "string" ? json(row.payload_json) : undefined,
      );
      if (content !== null) fingerprint.add(content);
    }
  }
  return {
    ...from,
    fingerprint: fingerprint.done(),
    rows: Object.fromEntries([...rows].map(([table, entries]) => [table, entries.length])),
    texts,
    package: rows,
  };
};

export const readPackage = (threadId: ThreadId) =>
  exportThread(threadId).pipe(Effect.map((result) => result.package));

/** The keys of the threads' rows in every table that has some, in the order they were stored. */
export const storedKeys = Effect.fn("storedKeys")(function* (threadIds: ReadonlyArray<ThreadId>) {
  const sql = yield* SqlClient.SqlClient;
  const keys: Record<string, ReadonlyArray<string>> = {};
  for (const [table, column, key] of TABLES) {
    const rows = yield* sql<{ readonly id: string }>`
      SELECT ${sql(key)} AS id FROM ${sql(table)} WHERE ${sql(column)} IN ${sql.in(threadIds)}
      ORDER BY rowid
    `;
    if (rows.length > 0) keys[table] = rows.map((row) => row.id);
  }
  return keys;
});

export const insertRows = Effect.fn("insertRows")(function* (
  tables: Iterable<readonly [string, ReadonlyArray<Row>]>,
) {
  const sql = yield* SqlClient.SqlClient;
  for (const [table, rows] of tables) {
    for (const row of rows) yield* sql`INSERT INTO ${sql(table)} ${sql.insert(row)}`;
  }
});

/** One `thread.created` per thread of the package, holding the row that is being written. */
export const createdEvents = Effect.fn("createdEvents")(function* (rows: Package) {
  const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(OrchestrationV2AppThreadJson));
  const occurredAt = yield* DateTime.now;
  return yield* Effect.forEach(rows.get(THREADS)!, (row) =>
    decode(row.payload_json).pipe(
      Effect.map((payload): OrchestrationV2DomainEvent => ({
        id: EventId.make(`void-cloud-sync:${payload.id}:${crypto.randomUUID()}`),
        type: "thread.created",
        threadId: payload.id,
        providerInstanceId: payload.providerInstanceId,
        occurredAt,
        payload,
      })),
    ),
  );
});

/** Writes the rows and the events in the one transaction `onlyIf` runs in. */
export const writePackage = Effect.fn("writePackage")(function* (
  rows: Package,
  write: (rows: Package) => Iterable<readonly [string, ReadonlyArray<Row>]> = (all) => all,
) {
  const sink = yield* EventSink.EventSinkV2;
  const sql = yield* SqlClient.SqlClient;
  return yield* sink.write({
    onlyIf: insertRows(write(rows)).pipe(
      Effect.as(true),
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.orDie,
    ),
    events: yield* createdEvents(rows),
  });
});

/** Changes the rows `when` picks, in their columns and in their payload. */
export const changeRows = (
  rows: Package,
  table: string,
  when: (row: Row, index: number) => boolean,
  change: { readonly columns?: Row; readonly payload?: Row },
): Package =>
  new Map(rows).set(
    table,
    rows.get(table)!.map((row, index) =>
      when(row, index)
        ? {
            ...row,
            ...change.columns,
            payload_json: JSON.stringify({ ...json(row.payload_json), ...change.payload }),
          }
        : row,
    ),
  );

/** The ids the agents know the package's conversations by. */
export const nativeIds = (rows: Package) => [
  ...new Set(
    rows.get(`${PROJECTION}provider_threads`)!.flatMap((row) => {
      const ref = json(row.payload_json).nativeThreadRef;
      return isRecord(ref) && typeof ref.nativeId === "string" ? [ref.nativeId] : [];
    }),
  ),
];

/** Replaces values that are exactly one of the ids, in columns and inside JSON, and no text. */
export const replaceIds = (rows: Package, ids: ReadonlyMap<string, string>): Package => {
  const replace = (value: unknown): unknown => {
    if (typeof value === "string") return ids.get(value) ?? value;
    if (Array.isArray(value)) return value.map(replace);
    if (!isRecord(value)) return value;
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, replace(entry)]));
  };
  return new Map(
    [...rows].map(([table, entries]) => [
      table,
      entries.map((row) =>
        Object.fromEntries(
          Object.entries(row).map(([column, value]) => [
            column,
            column.endsWith("_json") && typeof value === "string"
              ? JSON.stringify(replace(JSON.parse(value)))
              : replace(value),
          ]),
        ),
      ),
    ]),
  );
};

export const newSessionIds = (rows: Package) =>
  replaceIds(rows, new Map(nativeIds(rows).map((id) => [id, crypto.randomUUID()])));

/**
 * A new id for everything in the package, the agents' own conversations included. Also for the
 * sessions, which are only named in it: with the old one the copy would end up in the original's.
 */
export const newIds = (rows: Package) => {
  const ids = new Map<string, string>();
  for (const [table, , key] of TABLES) {
    for (const row of rows.get(table)!) {
      const id = String(row[key]);
      if (!ids.has(id)) ids.set(id, `copy-${ids.size}`);
    }
  }
  for (const row of rows.get(`${PROJECTION}provider_threads`)!) {
    if (row.provider_session_id !== null)
      ids.set(String(row.provider_session_id), `copy-${ids.size}`);
  }
  for (const id of nativeIds(rows)) ids.set(id, crypto.randomUUID());
  return ids;
};

export const count = (table: string) =>
  Effect.flatMap(SqlClient.SqlClient, (sql) =>
    sql<{ readonly n: number }>`SELECT COUNT(*) AS n FROM ${sql(table)}`.pipe(
      Effect.map((rows) => rows[0]!.n),
    ),
  );

/** Every table's rows, to tell what an action changed. */
export const allRows = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_master WHERE type = 'table'
      -- Ids too large for a number, and only the way the search index is stored
      AND name NOT IN ('orchestration_v2_message_search_data', 'orchestration_v2_message_search_idx')
    ORDER BY name
  `;
  const result: Record<string, ReadonlyArray<Row>> = {};
  for (const { name } of tables) result[name] = yield* sql<Row>`SELECT * FROM ${sql(name)}`;
  return result;
});

export const searchHits = (query: string) =>
  ThreadSearch.ThreadSearch.use((search) => search.search({ query })).pipe(
    Effect.map((result) => result.matches.map((match) => match.threadId).toSorted()),
  );

export const projectionOf = (threadId: ThreadId) =>
  Orchestrator.OrchestratorV2.use((orchestrator) => orchestrator.getThreadProjection(threadId));
const STAYS = new Set(VOID_SYNC_TABLES[0]!.fields!.local);

/**
 * A thread as another PC reads it. All that is missing belongs to the PC it ran on: the running
 * session, the snapshots in its Git and what was seen of it there.
 */
export const elsewhere = (
  projection: OrchestrationV2ThreadProjection,
): OrchestrationV2ThreadProjection => ({
  ...projection,
  thread: {
    // T3 Code writes some of what stays there as null and leaves some of it out. No usage limit is
    // left out in a package, also where a fork says it as null.
    ...(Object.fromEntries(
      Object.entries(projection.thread).filter(
        ([field, value]) => !STAYS.has(field) && !(field === "limitRecovery" && value === null),
      ),
    ) as typeof projection.thread),
    worktreePath: null,
    lastVisitedAt: null,
  },
  providerSessions: [],
  checkpoints: projection.checkpoints.map((checkpoint) => ({ ...checkpoint, status: "missing" })),
});

export const shellOf = (threadId: ThreadId) =>
  Orchestrator.OrchestratorV2.use((orchestrator) => orchestrator.getThreadShell(threadId));

export const makeSource = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const pc = yield* makePc("a");
  const attachmentId = createAttachmentId(mainThreadId)!;
  const picture = {
    type: "image",
    id: attachmentId,
    name: "plan.png",
    mimeType: "image/png",
    sizeBytes: PICTURE.byteLength,
  } as const;
  yield* fs.writeFile(path.join(pc.config.attachmentsDir, `${attachmentId}.png`), PICTURE);
  const copied = yield* onPc(
    pc,
    Effect.gen(function* () {
      yield* addProject(pc);
      const first = yield* run(
        mainThreadId,
        createThread(mainThreadId),
        sendMessage(mainThreadId, "Remember the codeword zebrafish.", { attachments: [picture] }),
      );
      yield* run(mainThreadId, sendMessage(mainThreadId, SUBAGENT_PROMPT));
      yield* run(
        forkThreadId,
        {
          type: "thread.fork",
          createdBy: "user",
          creationSource: "web",
          commandId: nextCommandId(),
          sourceThreadId: mainThreadId,
          targetThreadId: forkThreadId,
          sourcePoint: { type: "run", runId: first.runs[0]!.id },
          title: "Fork from PC A",
        },
        sendMessage(forkThreadId, "Go on in the fork about axolotls."),
      );
      const main = yield* readPackage(mainThreadId);
      const fork = yield* readPackage(forkThreadId);
      const threadIds = [...main.get(THREADS)!, ...fork.get(THREADS)!].map((row) =>
        ThreadId.make(String(row.thread_id)),
      );
      return {
        main,
        fork,
        threadIds,
        keys: yield* storedKeys(threadIds),
        projections: yield* Effect.forEach(threadIds, projectionOf),
        shells: yield* Effect.forEach(threadIds, shellOf),
      };
    }),
  );
  return { ...copied, pc, attachmentId };
});
export class Source extends Context.Service<Source, Effect.Success<typeof makeSource>>()(
  "t3/cloudsync/VoidSyncTestkit/Source",
) {}
export const layerSource = Layer.effect(Source, makeSource).pipe(Layer.provideMerge(layerNode));
export type ClaudePc = Effect.Success<ReturnType<typeof makePc>>;

/** Lays the agent's session files of a package where this PC's Claude looks for them. */
export const copySessions = Effect.fn("copySessions")(function* (
  rows: Package,
  to: ClaudePc,
  folder = to.workspace,
  sender?: ClaudePc,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const from = sender ?? (yield* Source).pc;
  for (const id of nativeIds(rows)) {
    const source = from.claude.sessionFile(from.workspace, id);
    if (!(yield* fs.exists(source))) continue;
    const target = to.claude.sessionFile(folder, id);
    yield* fs.makeDirectory(path.dirname(target), { recursive: true });
    yield* fs.copyFile(source, target);
  }
});

/** The relay that tells the phone, running on this PC's server; `sent` holds what it published. */
export const startRelay = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const encoded = (text: string) => new TextEncoder().encode(text);
  const values = new Map([
    [PUBLISH_AGENT_ACTIVITY_SECRET, encoded("true")],
    [RELAY_URL_SECRET, encoded("https://relay.example.test")],
    [RELAY_ISSUER_SECRET, encoded("https://relay.example.test")],
    [RELAY_ENVIRONMENT_CREDENTIAL_SECRET, encoded("credential")],
  ]);
  const sent: Array<string> = [];
  const fetch = Object.assign(
    async (input: Parameters<typeof globalThis.fetch>[0], init?: RequestInit) => {
      const body = typeof init?.body === "string" ? init.body : new Response(init?.body).text();
      const { state } = JSON.parse(await body) as { readonly state: { readonly phase: string } };
      const threadId = decodeURIComponent(String(input)).includes(forkThreadId) ? "fork" : "main";
      sent.push(`${threadId} ${state.phase}`);
      return Response.json({ ok: true, deliveries: [] });
    },
    { preconnect: () => {} },
  );
  const now = "2026-01-01T00:00:00.000Z";
  const relay = yield* AgentAwarenessRelay.make.pipe(
    Effect.provide(EnvironmentKeys.layer),
    Effect.provide(
      Layer.mergeAll(
        Layer.mock(ServerSecretStore.ServerSecretStore)({
          get: (name) => Effect.sync(() => Option.fromUndefinedOr(values.get(name))),
          create: (name, value) => Effect.sync(() => void values.set(name, Uint8Array.from(value))),
        }),
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          getAgentAwarenessSnapshot: orchestrator.getAgentAwarenessSnapshot,
          listActiveSubagentThreadIds: orchestrator.listActiveSubagentThreadIds,
          streamDomainEvents: orchestrator.streamDomainEvents,
        }),
        Layer.mock(ServerEnvironment.ServerEnvironment)({
          getEnvironmentId: Effect.succeed(EnvironmentId.make("environment-b")),
        }),
        Layer.mock(ProjectService.ProjectService)({
          snapshot: Effect.succeed({ projects: [], updatedAt: now }),
          getById: () =>
            Effect.succeedSome({
              id: projectId,
              title: "Example",
              workspaceRoot: "/workspace",
              defaultModelSelection: null,
              scripts: [],
              createdAt: now,
              updatedAt: now,
              deletedAt: null,
            }),
        }),
        FetchHttpClient.layer.pipe(Layer.provideMerge(Layer.succeed(FetchHttpClient.Fetch, fetch))),
      ),
    ),
  );
  yield* relay.start();
  yield* Effect.sleep("300 millis");
  return sent;
});

export const hasHistory = (prompt: string) => {
  assert.include(prompt, "Context handoff (full_thread_summary)");
  assert.include(prompt, "Remember the codeword zebrafish.");
  assert.include(prompt, "Both subagents completed in parallel!");
};

/** A second PC that has the project and both threads. */
export const makeCopy = Effect.fn("makeCopy")(function* (name: string, options: PcOptions = {}) {
  const source = yield* Source;
  const pc = yield* makePc(name, options);
  yield* onPc(
    pc,
    Effect.gen(function* () {
      yield* addProject(pc);
      yield* writePackage(source.main);
      yield* writePackage(source.fork);
    }),
  );
  return pc;
});
