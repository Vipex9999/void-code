/**
 * Proof of concept for moving a thread between two databases, kept as a test.
 *
 * PC A runs a thread with tools, two subagents, a picture and a fork. Its rows are copied into the
 * empty database of PC B together with one `thread.created`, and the tests state what B then does.
 * Every CLI is scripted, every folder is temporary and all data is invented.
 */
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import type { SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { assert, it } from "@effect/vitest";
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
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { readProviderReplayTranscript } from "@t3tools/provider-testing/replayTranscript";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import { resolveSelfInvocation } from "@t3tools/shared/nodeRuntime";
import * as CodexClient from "effect-codex-app-server/client";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { ChildProcessSpawner } from "effect/process";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Sink from "effect/Sink";
import * as Stdio from "effect/Stdio";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import { createAttachmentId, resolveAttachmentPathById } from "../attachmentStore.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
import {
  PUBLISH_AGENT_ACTIVITY_SECRET,
  RELAY_ENVIRONMENT_CREDENTIAL_SECRET,
  RELAY_ISSUER_SECRET,
  RELAY_URL_SECRET,
} from "../cloud/config.ts";
import * as EnvironmentKeys from "../cloud/environmentKeys.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import {
  type AntigravityAdapterV2RuntimeInput,
  makeAntigravityAdapterV2,
} from "../orchestration-v2/Adapters/AntigravityAdapterV2.ts";
import * as ClaudeAdapterV2 from "../orchestration-v2/Adapters/ClaudeAdapterV2.ts";
import * as CodexAdapterV2 from "../orchestration-v2/Adapters/CodexAdapterV2.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import {
  CLAUDE_MODEL_SELECTION,
  CODEX_MODEL_SELECTION,
} from "../orchestration-v2/testkit/fixtures/shared.ts";
import { runOrchestratorV2Scenario } from "../orchestration-v2/testkit/OrchestratorScenario.ts";
import {
  enabledInstanceSettings,
  layerWithRegistry,
  makeReplayServerConfig,
  type ProviderReplayLayerOptions,
} from "../orchestration-v2/testkit/ProviderReplayHarness.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ThreadSearch from "../orchestration-v2/ThreadSearch.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as PortScanner from "../preview/PortScanner.ts";
import * as ProjectService from "../project/ProjectService.ts";
import { makeAntigravityAcpRuntime } from "../provider/acp/AntigravityAcpSupport.ts";
import * as ProviderInstallationGate from "../provider/ProviderInstallationGate.ts";
import * as AgentAwarenessRelay from "../relay/AgentAwarenessRelay.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";

type Row = Readonly<Record<string, unknown>>;
type Package = ReadonlyMap<string, ReadonlyArray<Row>>;

const claudeSettings = Schema.decodeSync(ClaudeSettings)({});
const codexSettings = Schema.decodeSync(CodexSettings)({});
const layerNode = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const json = (value: unknown) => JSON.parse(String(value)) as Record<string, unknown>;

const SUBAGENT_PROMPT = "Spawn 2 subagents, one to read package.json and one to read tsconfig.json";

const recordedSubagentFrames = Effect.gen(function* () {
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

interface OpenedQuery {
  readonly sessionId: string;
  readonly resumed: boolean;
  readonly cwd: string;
}

/** The folder Claude keeps a working folder's sessions in. */
const claudeProjectFolder = (cwd: string) => cwd.replace(/[^a-zA-Z0-9]/g, "-");

const promptText = (message: SDKUserMessage) =>
  typeof message.message.content === "string"
    ? message.message.content
    : message.message.content
        .map((block) => (block.type === "text" ? block.text : `[${block.type}]`))
        .join("\n");

/**
 * Behaves like the CLI where a moved thread can tell: it saves a session under the working folder
 * and resumes one only from there, failing with the CLI's own "not found" otherwise.
 */
const makeScriptedClaude = Effect.fn("makeScriptedClaude")(function* (claudeDir: string) {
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
      return yield* Effect.die(`no session ${input.sessionId} to fork`);
    }),
    subagentLaunchToolUseId: () => Effect.succeed(null),
    subagentModel: () => Effect.succeed(null),
    assertComplete: Effect.void,
  });
  return { runner, opened, prompts, sessionFile };
});

type Adapter = ProviderAdapter.ProviderAdapterV2["Service"];

/**
 * What the anchor planned for `ProviderTurnStartService` does: it tells the adapter that this
 * session comes from elsewhere, so a missing one fails before the CLI starts.
 */
const saysSessionIsImported = (adapter: Adapter): Adapter => ({
  ...adapter,
  openSession: (input) =>
    adapter.openSession(input).pipe(
      Effect.map((session) => ({
        ...session,
        resumeThread: (thread) => session.resumeThread({ ...thread, importedNativeSession: true }),
      })),
    ),
});

interface PcOptions {
  /** Runs Claude with `importedNativeSession` set on every resume. */
  readonly sessionsAreImported?: boolean;
}

const makePc = Effect.fn("makePc")(function* (name: string, options: PcOptions = {}) {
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
type Pc = Pick<Effect.Success<ReturnType<typeof makePc>>, "name" | "config" | "workspace"> & {
  readonly registry: Parameters<typeof layerWithRegistry>[1];
};

/**
 * Runs `effect` in this PC's server, which starts for it and stops after it. `local` keeps it from
 * sharing services, and with them the database, with another PC's server that is running around it.
 */
const onPc = <A, E, R>(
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
        Layer.mergeAll(server, ThreadSearch.layer.pipe(Layer.provide(database)), database),
        { local: true },
      ),
    );
  }).pipe(Effect.scoped);

const projectId = ProjectId.make("project-cloud-sync");
const mainThreadId = ThreadId.make("thread-cloud-sync-main");
const forkThreadId = ThreadId.make("thread-cloud-sync-fork");

const addProject = (pc: Pc) =>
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
const nextCommandId = () => CommandId.make(`command-cloud-sync-${++commandCount}`);

const createThread = (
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

const sendMessage = (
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
const run = (threadId: ThreadId, ...commands: ReadonlyArray<OrchestrationV2Command>) =>
  runOrchestratorV2Scenario({
    name: "cloud-sync",
    commands,
    steps: [
      ...commands.map((command) => ({ type: "dispatch", command, await: true }) as const),
      { type: "await_thread_idle", threadId },
    ],
    projectionThreadIds: [threadId],
  }).pipe(Effect.map((result) => result.projections.get(threadId)!));

const runStatuses = (projection: OrchestrationV2ThreadProjection) =>
  projection.runs.map((entry) => entry.status);

const PICTURE = new Uint8Array(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
    "base64",
  ),
);

const PROJECTION = "orchestration_v2_projection_";
/** Table, the column that names the thread, and the key. The thread's own row must stay first. */
const TABLES = [
  [`${PROJECTION}threads`, "thread_id", "thread_id"],
  [`${PROJECTION}runs`, "thread_id", "run_id"],
  [`${PROJECTION}run_attempts`, "thread_id", "attempt_id"],
  [`${PROJECTION}nodes`, "thread_id", "node_id"],
  [`${PROJECTION}subagents`, "thread_id", "subagent_id"],
  [`${PROJECTION}provider_threads`, "thread_id", "provider_thread_id"],
  [`${PROJECTION}provider_turns`, "thread_id", "provider_turn_id"],
  [`${PROJECTION}runtime_requests`, "thread_id", "runtime_request_id"],
  [`${PROJECTION}messages`, "thread_id", "message_id"],
  [`${PROJECTION}plans`, "thread_id", "plan_id"],
  [`${PROJECTION}turn_items`, "thread_id", "turn_item_id"],
  [`${PROJECTION}checkpoint_scopes`, "thread_id", "scope_id"],
  [`${PROJECTION}checkpoints`, "thread_id", "checkpoint_id"],
  [`${PROJECTION}context_handoffs`, "thread_id", "context_handoff_id"],
  [`${PROJECTION}context_transfers`, "target_thread_id", "context_transfer_id"],
  ["orchestration_v2_turn_item_positions", "thread_id", "turn_item_id"],
  ["mcp_app_model_context", "thread_id", "item_id"],
] as const;
const SESSIONS = `${PROJECTION}provider_sessions`;
const THREADS = `${PROJECTION}threads`;

const readPackage = Effect.fn("readPackage")(function* (threadId: ThreadId) {
  const sql = yield* SqlClient.SqlClient;
  // The thread and every subagent thread below it.
  const threadIds = (yield* sql<{ readonly id: string }>`
    WITH RECURSIVE members(id) AS (
      SELECT ${threadId}
      UNION
      SELECT child_thread_id FROM orchestration_v2_projection_subagents, members
      WHERE thread_id = members.id AND child_thread_id IS NOT NULL
    )
    SELECT id FROM members
  `).map((row) => row.id);
  const rows = new Map<string, ReadonlyArray<Row>>();
  // In the order they were stored: handoffs, transfers and search hits are read by rowid.
  for (const [table, column] of TABLES) {
    rows.set(
      table,
      yield* sql<Row>`
        SELECT * FROM ${sql(table)} WHERE ${sql(column)} IN ${sql.in(threadIds)} ORDER BY rowid
      `,
    );
  }
  // A session belongs to a thread through its provider threads: its own column names its last user.
  const sessions = yield* sql<Row>`
    SELECT * FROM orchestration_v2_projection_provider_sessions WHERE provider_session_id IN (
      SELECT provider_session_id FROM orchestration_v2_projection_provider_threads
      WHERE thread_id IN ${sql.in(threadIds)}
    )
  `;
  rows.set(
    SESSIONS,
    sessions.map((row) => ({
      ...row,
      status: "stopped",
      payload_json: JSON.stringify({ ...json(row.payload_json), status: "stopped" }),
    })),
  );
  return rows as Package;
});

/** The keys of the threads' rows in every table that has some, in the order they were stored. */
const storedKeys = Effect.fn("storedKeys")(function* (threadIds: ReadonlyArray<ThreadId>) {
  const sql = yield* SqlClient.SqlClient;
  const keys: Record<string, ReadonlyArray<string>> = {};
  for (const [table, column, key] of [
    ...TABLES,
    [SESSIONS, "thread_id", "provider_session_id"] as const,
  ]) {
    const rows = yield* sql<{ readonly id: string }>`
      SELECT ${sql(key)} AS id FROM ${sql(table)} WHERE ${sql(column)} IN ${sql.in(threadIds)}
      ORDER BY rowid
    `;
    if (rows.length > 0) keys[table] = rows.map((row) => row.id);
  }
  return keys;
});

const insertRows = Effect.fn("insertRows")(function* (
  tables: Iterable<readonly [string, ReadonlyArray<Row>]>,
) {
  const sql = yield* SqlClient.SqlClient;
  for (const [table, rows] of tables) {
    for (const row of rows) yield* sql`INSERT INTO ${sql(table)} ${sql.insert(row)}`;
  }
});

/** One `thread.created` per thread of the package, holding the row that is being written. */
const createdEvents = Effect.fn("createdEvents")(function* (rows: Package) {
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
const writePackage = Effect.fn("writePackage")(function* (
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
const changeRows = (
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
const nativeIds = (rows: Package) => [
  ...new Set(
    rows.get(`${PROJECTION}provider_threads`)!.flatMap((row) => {
      const ref = json(row.payload_json).nativeThreadRef;
      return isRecord(ref) && typeof ref.nativeId === "string" ? [ref.nativeId] : [];
    }),
  ),
];

/** Replaces values that are exactly one of the ids, in columns and inside JSON, and no text. */
const replaceIds = (rows: Package, ids: ReadonlyMap<string, string>): Package => {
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

const newSessionIds = (rows: Package) =>
  replaceIds(rows, new Map(nativeIds(rows).map((id) => [id, crypto.randomUUID()])));

/** A new id for everything in the package, the agents' own conversations included. */
const newIds = (rows: Package) => {
  const ids = new Map<string, string>();
  const keys = [...TABLES, [SESSIONS, "thread_id", "provider_session_id"] as const];
  for (const [table, , key] of keys) {
    for (const row of rows.get(table)!) {
      const id = String(row[key]);
      if (!ids.has(id)) ids.set(id, `copy-${ids.size}`);
    }
  }
  for (const id of nativeIds(rows)) ids.set(id, crypto.randomUUID());
  return ids;
};

const count = (table: string) =>
  Effect.flatMap(SqlClient.SqlClient, (sql) =>
    sql<{ readonly n: number }>`SELECT COUNT(*) AS n FROM ${sql(table)}`.pipe(
      Effect.map((rows) => rows[0]!.n),
    ),
  );

/** Every table's rows, to tell what an action changed. */
const allRows = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name
  `;
  const result: Record<string, ReadonlyArray<Row>> = {};
  for (const { name } of tables) result[name] = yield* sql<Row>`SELECT * FROM ${sql(name)}`;
  return result;
});

const searchHits = (query: string) =>
  ThreadSearch.ThreadSearch.use((search) => search.search({ query })).pipe(
    Effect.map((result) => result.matches.map((match) => match.threadId).toSorted()),
  );

const projectionOf = (threadId: ThreadId) =>
  Orchestrator.OrchestratorV2.use((orchestrator) => orchestrator.getThreadProjection(threadId));
const shellOf = (threadId: ThreadId) =>
  Orchestrator.OrchestratorV2.use((orchestrator) => orchestrator.getThreadShell(threadId));

const makeSource = Effect.gen(function* () {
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
class Source extends Context.Service<Source, Effect.Success<typeof makeSource>>()(
  "t3/cloudsync/VoidSyncSpike.test/Source",
) {}
const layerCheckpointStore = CheckpointStore.layer.pipe(
  Layer.provide(VcsDriverRegistry.layer),
  Layer.provide(VcsProcess.layer),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "cloud-sync-snapshots-" })),
  Layer.provide(layerNode),
);
const layerSource = Layer.effect(Source, makeSource).pipe(Layer.provideMerge(layerNode));

type ClaudePc = Effect.Success<ReturnType<typeof makePc>>;

/** Lays the agent's session files of a package where this PC's Claude looks for them. */
const copySessions = Effect.fn("copySessions")(function* (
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

/** A second PC that has the project and both threads. */
const makeCopy = Effect.fn("makeCopy")(function* (name: string, options: PcOptions = {}) {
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

/** Answers like `codex app-server`; a session it does not hold is an error, as in the real one. */
const makeScriptedCodex = Effect.gen(function* () {
  const transcript = yield* readProviderReplayTranscript(
    new URL(
      "../orchestration-v2/testkit/fixtures/provider_thread_resume/codex_transcript.ndjson",
      import.meta.url,
    ),
  );
  const recorded = transcript.entries
    .slice(
      0,
      transcript.entries.findIndex((entry) => entry.type === "runtime_exit"),
    )
    .flatMap((entry) =>
      entry.type === "emit_inbound" && isRecord(entry.frame)
        ? [{ label: entry.label, frame: entry.frame }]
        : [],
    );
  const response = (label: string) => recorded.find((entry) => entry.label === label)!.frame.result;
  const started = response("thread/start") as { readonly thread: { readonly id: string } };
  const turnStarted = response("turn/start") as { readonly turn: { readonly id: string } };
  const turnFrames = recorded
    .slice(recorded.findIndex((entry) => entry.label === "turn/start") + 1)
    .map((entry) => entry.frame);
  const rewrite = (value: unknown, threadId: string, turnId: string): unknown =>
    JSON.parse(
      JSON.stringify(value)
        .replaceAll(started.thread.id, threadId)
        .replaceAll(turnStarted.turn.id, turnId)
        .replaceAll(/msg_[0-9a-f]+/g, `msg_${turnId}`),
    );

  const sessions = new Set<string>();
  const calls: Array<{ readonly method: string; readonly params: Record<string, unknown> }> = [];
  const open = Effect.gen(function* () {
    const input = yield* Queue.unbounded<Uint8Array>();
    const emit = (frame: unknown) =>
      Queue.offer(input, new TextEncoder().encode(`${JSON.stringify(frame)}\n`));
    const receive = Effect.fn("ScriptedCodex.receive")(function* (line: string) {
      if (line.trim() === "") return;
      const { id, method, params } = JSON.parse(line) as {
        readonly id?: number;
        readonly method: string;
        readonly params?: Record<string, unknown>;
      };
      if (id === undefined) return;
      calls.push({ method, params: params ?? {} });
      const threadId = String(params?.threadId);
      const turnId = crypto.randomUUID();
      switch (method) {
        case "thread/start": {
          const created = crypto.randomUUID();
          sessions.add(created);
          return yield* emit({ id, result: rewrite(started, created, turnId) });
        }
        case "thread/resume":
          return yield* emit(
            sessions.has(threadId)
              ? { id, result: rewrite(started, threadId, turnId) }
              : {
                  id,
                  error: { code: -32600, message: `no rollout found for thread id ${threadId}` },
                },
          );
        case "turn/start":
          yield* emit({ id, result: rewrite(turnStarted, threadId, turnId) });
          return yield* Effect.forEach(
            turnFrames,
            (frame) => emit(rewrite(frame, threadId, turnId)),
            { discard: true },
          );
        case "initialize":
        case "config/read":
          return yield* emit({ id, result: response(method) });
        default:
          return yield* emit({ id, result: {} });
      }
    });
    let rest = "";
    return yield* CodexClient.make(
      Stdio.make({
        args: Effect.succeed([]),
        stdin: Stream.fromQueue(input),
        stdout: () =>
          Sink.forEach((chunk: string | Uint8Array) => {
            const lines = (
              rest + (typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk))
            ).split("\n");
            rest = lines.pop()!;
            return Effect.forEach(lines, receive, { discard: true });
          }),
        stderr: () => Sink.drain,
      }),
    );
  });
  return { calls, open };
});

const makeCodexPc = Effect.fn("makeCodexPc")(function* (name: string) {
  const { config, workspace } = yield* makePc(name);
  const codex = yield* makeScriptedCodex;
  const registry = ProviderAdapterRegistry.layerFromAdaptersEffect(
    CodexAdapterV2.createCodexAdapterV2({
      instanceId: CodexAdapterV2.CODEX_DEFAULT_INSTANCE_ID,
      displayName: undefined,
      environment: [],
      enabled: true,
      config: codexSettings,
    }).pipe(Effect.map((adapter) => [adapter])),
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(CodexAdapterV2.CodexAppServerClientFactory, { open: () => codex.open }),
        Layer.succeed(ServerConfig.ServerConfig, config),
        IdAllocator.layer,
        PortScanner.layerTest,
      ).pipe(Layer.provideMerge(layerNode)),
    ),
  );
  return {
    pc: { name, config, workspace, registry },
    modelSelection: CODEX_MODEL_SELECTION,
    options: {},
    /** What the agent was asked, as text: which sessions it was to open, and all it was told. */
    asked: Effect.sync(() => codex.calls.map((call) => JSON.stringify(call))),
  };
});

/** Stands before the mock agent, which resumes every session, and refuses the resume. */
const REFUSES_RESUME = `
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
const agent = spawn(process.execPath, process.argv.slice(2), { stdio: ["pipe", "inherit", "inherit"] });
agent.on("exit", (code) => process.exit(code ?? 0));
createInterface({ input: process.stdin })
  .on("line", (line) => {
    const { id, method, params } = JSON.parse(line);
    if (method !== "session/resume") return agent.stdin.write(line + "\\n");
    const message = "Resource not found: " + params.sessionId;
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32002, message } }) + "\\n");
  })
  .on("close", () => agent.stdin.end());
`;

const makeAntigravityPc = Effect.fn("makeAntigravityPc")(function* (name: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { config, workspace } = yield* makePc(name);
  const log = path.join(config.baseDir, "requests.ndjson");
  const mockAgent = yield* path.fromFileUrl(
    new URL("../../scripts/acp-mock-agent.ts", import.meta.url),
  );
  const agent = path.join(config.baseDir, "agent.mjs");
  yield* fs.writeFileString(agent, REFUSES_RESUME);
  const instanceId = ProviderInstanceId.make("antigravity");
  const adapter = Effect.gen(function* () {
    const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const random = yield* SecureRandom.SecureRandom;
    return yield* makeAntigravityAdapterV2({
      instanceId,
      selfInvocation: yield* resolveSelfInvocation(),
      makeRuntime: (input: AntigravityAdapterV2RuntimeInput) =>
        makeAntigravityAcpRuntime({
          ...input,
          childProcessSpawner,
          spawn: {
            command: process.execPath,
            args: [agent, mockAgent],
            cwd: input.cwd,
            env: { T3_ACP_ANTIGRAVITY: "1", T3_ACP_REQUEST_LOG_PATH: log },
          },
        }).pipe(Effect.provideService(SecureRandom.SecureRandom, random)),
      withProcess: (_stop, task) => task,
      defaultModel: Effect.undefined,
    });
  });
  const registry = ProviderAdapterRegistry.layerFromAdaptersEffect(
    adapter.pipe(Effect.map((made) => [made])),
  ).pipe(
    Layer.provide(
      Layer.mergeAll(IdAllocator.layer, TestProviderHost.layer()).pipe(
        Layer.provideMerge(layerNode),
      ),
    ),
  );
  const modelSelection: ModelSelection = { instanceId, model: "gemini-test-low" };
  return {
    pc: { name, config, workspace, registry },
    modelSelection,
    options: {
      settings: enabledInstanceSettings({
        driver: ProviderDriverKind.make("antigravity"),
        modelSelection,
      }),
    },
    asked: fs.readFileString(log).pipe(Effect.map((text) => text.trim().split("\n"))),
  };
});

/** The relay that tells the phone, running on this PC's server; `sent` holds what it published. */
const startRelay = Effect.gen(function* () {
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

const hasHistory = (prompt: string) => {
  assert.include(prompt, "Context handoff (full_thread_summary)");
  assert.include(prompt, "Remember the codeword zebrafish.");
  assert.include(prompt, "Both subagents completed in parallel!");
};

it.layer(layerSource, { concurrent: true, excludeTestServices: true, timeout: "60 seconds" })(
  "cloud sync spike",
  (it) => {
    it.effect(
      "a copied thread reads like the original, with subagents, fork and picture",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const source = yield* Source;
          const b = yield* makeCopy("read");
          yield* onPc(
            b,
            Effect.gen(function* () {
              for (const [index, threadId] of source.threadIds.entries()) {
                const original = source.projections[index]!;
                assert.isAbove(original.messages.length, 0);
                assert.isAbove(original.turnItems.length, 0);
                // Only the running session is missing: it belongs to the PC it runs on.
                assert.deepEqual(yield* projectionOf(threadId), {
                  ...original,
                  providerSessions: [],
                });
                assert.deepEqual(yield* shellOf(threadId), source.shells[index]!);
              }
              assert.deepEqual(yield* storedKeys(source.threadIds), source.keys);
            }),
          );
          // What this thread proves something about; the other tables of the list have no rows here.
          assert.sameMembers(Object.keys(source.keys), [
            ...[
              "threads",
              "runs",
              "run_attempts",
              "nodes",
              "subagents",
              "provider_sessions",
              "provider_threads",
              "provider_turns",
              "messages",
              "turn_items",
              "checkpoint_scopes",
              "checkpoints",
              "context_transfers",
            ].map((table) => `${PROJECTION}${table}`),
            "orchestration_v2_turn_item_positions",
          ]);
          const [main, ...others] = source.projections;
          assert.equal(main!.subagents.length, 2);
          assert.equal(others.length, 3);
          assert.include(source.pc.claude.prompts[0]!.text, "[image]");
          const attachmentId = main!.messages[0]!.attachments![0]!.id;
          assert.equal(attachmentId, source.attachmentId);
          const { attachmentsDir } = b.config;
          assert.isNull(resolveAttachmentPathById({ attachmentsDir, attachmentId }));
          yield* fs.copyFile(
            path.join(source.pc.config.attachmentsDir, `${attachmentId}.png`),
            path.join(attachmentsDir, `${attachmentId}.png`),
          );
          assert.isNotNull(resolveAttachmentPathById({ attachmentsDir, attachmentId }));
        }),
      60_000,
    );

    it.effect(
      "search finds the main thread and the fork but no subagent",
      () =>
        Effect.gen(function* () {
          const source = yield* Source;
          const subagentIds = source.threadIds.slice(1, 3);
          const indexed = Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const rows = yield* sql<{ readonly id: string }>`
              SELECT DISTINCT messages.thread_id AS id FROM orchestration_v2_message_search
              JOIN orchestration_v2_projection_messages AS messages
                ON messages.rowid = orchestration_v2_message_search.rowid
            `;
            return rows.map((row) => row.id);
          });
          const b = yield* makeCopy("search");
          yield* onPc(
            b,
            Effect.gen(function* () {
              assert.deepEqual(yield* searchHits("zebrafish"), [mainThreadId]);
              assert.deepEqual(yield* searchHits("axolotls"), [forkThreadId]);
              assert.deepEqual(yield* searchHits("current working directory"), []);
              assert.sameMembers(yield* indexed, [mainThreadId, forkThreadId]);
            }),
          );
          // With the thread rows last the subagents' text fills the index; hits still leave it out.
          const wrongOrder = yield* makePc("search-wrong-order");
          yield* onPc(
            wrongOrder,
            Effect.gen(function* () {
              yield* addProject(wrongOrder);
              yield* writePackage(source.main, (rows) => [...rows].toReversed());
              assert.sameMembers(yield* indexed, [mainThreadId, ...subagentIds]);
              assert.deepEqual(yield* searchHits("current working directory"), []);
            }),
          );
        }),
      60_000,
    );

    it.effect(
      "a package that fails halfway leaves nothing behind",
      () =>
        Effect.gen(function* () {
          const source = yield* Source;
          const b = yield* makePc("rollback");
          yield* onPc(
            b,
            Effect.gen(function* () {
              yield* addProject(b);
              const before = yield* allRows;
              for (const table of [...TABLES.map(([name]) => name), "orchestration_events"]) {
                assert.deepEqual(before[table], [], table);
              }
              const twice = [...source.main, [THREADS, source.main.get(THREADS)!] as const];
              const written = yield* Effect.exit(writePackage(source.main, () => twice));
              assert.isTrue(Exit.isFailure(written));
              assert.deepEqual(yield* allRows, before);
            }),
          );
        }),
      60_000,
    );

    it.effect(
      "a fork keeps the turns it shows only with the run list its own PC stored",
      () =>
        Effect.gen(function* () {
          const source = yield* Source;
          // The source thread was rolled back after the fork: the fork still shows that turn.
          const rolledBack = changeRows(source.main, `${PROJECTION}runs`, () => true, {
            columns: { status: "rolled_back" },
            payload: { status: "rolled_back" },
          });
          const shown = Effect.fn("shown")(function* (name: string, ...packages: Array<Package>) {
            const pc = yield* makePc(name);
            return yield* onPc(
              pc,
              Effect.gen(function* () {
                yield* addProject(pc);
                for (const rows of packages) yield* writePackage(rows);
                const { visibleTurnItems } = yield* projectionOf(forkThreadId);
                return JSON.stringify(visibleTurnItems).includes("zebrafish");
              }),
            );
          });
          assert.isTrue(yield* shown("fork-list", rolledBack, source.fork));
          const withoutList = new Map(source.fork).set(
            THREADS,
            source.fork.get(THREADS)!.map((row) => ({ ...row, fork_run_ids_json: null })),
          );
          assert.isFalse(yield* shown("fork-no-list", rolledBack, withoutList));
          // With its list a fork may come before its source. Without one T3 Code fills the list from
          // the source at that moment, and an empty list stays when the source follows.
          assert.isTrue(yield* shown("fork-first", source.fork, source.main));
          assert.isFalse(yield* shown("fork-first-no-list", withoutList, source.main));
        }),
      60_000,
    );

    it.effect(
      "the copy starts nothing by itself, not even after a restart",
      () =>
        Effect.gen(function* () {
          const source = yield* Source;
          const b = yield* makeCopy("quiet");
          const quiet = Effect.gen(function* () {
            // The server runs this at its start too; the test's own start leaves it out.
            yield* Orchestrator.OrchestratorV2.use((server) => server.recoverDelegatedTasks);
            yield* Effect.sleep("500 millis");
            assert.equal(yield* count("orchestration_v2_effect_outbox"), 0);
            assert.equal(yield* count("orchestration_v2_command_receipts"), 0);
            assert.equal(yield* count("orchestration_v2_projection_provider_session_bindings"), 0);
            const sql = yield* SqlClient.SqlClient;
            const events = yield* sql<{ readonly event: string }>`
              SELECT event_type || ' ' || stream_id AS event FROM orchestration_events
            `;
            assert.sameMembers(
              events.map((row) => row.event),
              source.threadIds.map((id) => `thread.created ${id}`),
            );
          });
          yield* onPc(b, quiet);
          yield* onPc(b, quiet, { recoverOnStartup: true });
          assert.deepEqual(b.claude.opened, []);
        }),
      60_000,
    );

    it.effect(
      "thread.created for a thread that exists changes that thread's row and nothing else",
      () =>
        Effect.gen(function* () {
          const source = yield* Source;
          const b = yield* makeCopy("again");
          yield* onPc(
            b,
            Effect.gen(function* () {
              const orchestrator = yield* Orchestrator.OrchestratorV2;
              const seen: Array<string> = [];
              yield* orchestrator.streamDomainEvents.pipe(
                Stream.runForEach((event) =>
                  Effect.sync(() => void seen.push(`${event.type} ${event.threadId}`)),
                ),
                Effect.forkScoped,
              );
              yield* Effect.sleep("200 millis");
              const before = yield* allRows;
              const renamed = changeRows(source.main, THREADS, (_row, index) => index === 0, {
                payload: { title: "Renamed on PC A" },
              });
              yield* writePackage(renamed, () => []);
              yield* Effect.sleep("1 second");
              const after = yield* allRows;
              assert.deepEqual(
                seen,
                source.main.get(THREADS)!.map((row) => `thread.created ${String(row.thread_id)}`),
              );
              assert.deepEqual(
                Object.keys(after).filter(
                  (table) => JSON.stringify(after[table]) !== JSON.stringify(before[table]),
                ),
                [
                  "orchestration_events",
                  "orchestration_v2_projection_metadata",
                  THREADS,
                  "sqlite_sequence",
                ],
              );
              assert.equal((yield* shellOf(mainThreadId))!.title, "Renamed on PC A");
              assert.deepEqual(b.claude.opened, []);
            }),
          );
        }),
      60_000,
    );

    it.effect(
      "the phone hears of a run that ended on PC A while PC B was on, also after a muted import",
      () =>
        Effect.gen(function* () {
          const source = yield* Source;
          const b = yield* makePc("phone");
          yield* onPc(
            b,
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              yield* addProject(b);
              const sent = yield* startRelay;
              // This run ended before PC B started, so it is no news there.
              yield* writePackage(source.main);
              const completedAt = DateTime.formatIso(yield* DateTime.now);
              // T3 Code keeps its own imports quiet by this mark, but only their thread.created.
              const fork = changeRows(source.fork, THREADS, () => true, {
                payload: { historyOrigin: "v1_import" },
              });
              yield* writePackage(
                changeRows(fork, `${PROJECTION}runs`, () => true, {
                  columns: { completed_at: completedAt },
                  payload: { completedAt },
                }),
              );
              yield* Effect.sleep("6 seconds");
              assert.deepEqual(sent, []);

              yield* sql`
                UPDATE orchestration_v2_projection_runs SET completed_at = ${completedAt},
                  payload_json = json_set(payload_json, '$.completedAt', ${completedAt})
                WHERE thread_id = ${mainThreadId} AND ordinal = 2
              `;
              yield* writePackage(source.main, () => []);
              yield* Orchestrator.OrchestratorV2.use((orchestrator) =>
                orchestrator.dispatch({
                  type: "thread.metadata.update",
                  commandId: nextCommandId(),
                  threadId: forkThreadId,
                  title: "Renamed here",
                }),
              );
              // Sent after 5 seconds, on a busy machine later.
              yield* Effect.sleep("100 millis").pipe(
                Effect.repeat({ until: () => sent.length >= 2, times: 250 }),
              );
              assert.sameMembers(sent, ["main completed", "fork completed"]);
            }),
          );
        }),
      60_000,
    );

    it.effect(
      "a run that hit the usage limit on PC A is continued on PC B too, unless marked as switched off",
      () =>
        Effect.gen(function* () {
          const source = yield* Source;
          const now = DateTime.nowUnsafe();
          const resetAt = DateTime.formatIso(DateTime.add(now, { hours: 1 }));
          const runs = source.main.get(`${PROJECTION}runs`)!;
          const last = runs.find((row) => row.ordinal === runs.length)!;
          const failed = changeRows(source.main, `${PROJECTION}runs`, (row) => row === last, {
            columns: { status: "failed" },
            payload: { status: "failed" },
          });
          const { rootNodeId } = json(last.payload_json);
          const limited = changeRows(
            failed,
            `${PROJECTION}turn_items`,
            (row) => row.type === "assistant_message" && row.run_id === last.run_id,
            {
              columns: { type: "error", status: "failed", node_id: rootNodeId },
              payload: {
                type: "error",
                nodeId: rootNodeId,
                status: "failed",
                failure: {
                  class: "usage_limit",
                  message: "Limit reached",
                  code: null,
                  retryable: true,
                  resetAt,
                },
              },
            },
          );
          assert.isUndefined(json(limited.get(THREADS)![0]!.payload_json).limitRecovery);
          const candidates = Effect.fn("candidates")(function* (name: string, rows: Package) {
            const b = yield* makePc(name);
            return yield* onPc(
              b,
              Effect.gen(function* () {
                yield* addProject(b);
                yield* writePackage(rows);
                const found = yield* ProjectionStore.ProjectionStoreV2.use((store) =>
                  store.getLimitRecoveryCandidates({ now, autoResume: true, snooze: true }),
                );
                return found.map((candidate) => candidate.id);
              }),
            );
          });
          assert.deepEqual(yield* candidates("limit", limited), [mainThreadId]);
          // The mark T3 Code leaves on a settled thread holds PC B back.
          const switchedOff = changeRows(
            limited,
            THREADS,
            (row) => row.thread_id === mainThreadId,
            {
              payload: {
                limitRecovery: { runId: last.run_id, resetAt, autoResume: false, snooze: false },
              },
            },
          );
          assert.deepEqual(yield* candidates("limit-off", switchedOff), []);
        }),
      60_000,
    );

    it.effect(
      "the first message resumes the session copied under this PC's working folder",
      () =>
        Effect.gen(function* () {
          const source = yield* Source;
          const b = yield* makeCopy("resume");
          yield* copySessions(source.main, b);
          yield* copySessions(source.fork, b);
          assert.notEqual(b.workspace, source.pc.workspace);
          yield* onPc(
            b,
            Effect.gen(function* () {
              const main = yield* run(mainThreadId, sendMessage(mainThreadId, "Go on here."));
              assert.deepEqual(runStatuses(main), ["completed", "completed", "completed"]);
              const fork = yield* run(forkThreadId, sendMessage(forkThreadId, "And here."));
              assert.deepEqual(runStatuses(fork), ["completed", "completed"]);
              // The stopped session row is taken over and bound to the thread by the run itself.
              const [session, ...more] = main.providerSessions;
              assert.deepEqual(more, []);
              assert.equal(session!.id, source.projections[0]!.providerSessions[0]!.id);
              assert.equal(session!.status, "ready");
              assert.equal(session!.cwd, b.workspace);
            }),
          );
          const [main, fork] = [source.projections[0]!, source.projections.at(-1)!].map(
            (projection) => projection.providerThreads[0]!.nativeThreadRef!.nativeId,
          );
          assert.deepEqual(b.claude.opened, [
            { sessionId: main, resumed: true, cwd: b.workspace },
            { sessionId: fork, resumed: true, cwd: b.workspace },
          ]);
          // The session holds the conversation, so the message goes there as written.
          assert.deepEqual(
            b.claude.prompts.map((prompt) => prompt.text),
            ["Go on here.", "And here."],
          );
        }),
      60_000,
    );

    it.effect.each([
      { file: "no session file", copied: false },
      { file: "the session file under PC A's folder name", copied: true },
    ])(
      "with $file the first message fails and only the next one gets the history",
      ({ copied }) =>
        Effect.gen(function* () {
          const source = yield* Source;
          const b = yield* makeCopy(`lost-${copied}`);
          if (copied) yield* copySessions(source.main, b, source.pc.workspace);
          const send = (text: string) =>
            onPc(b, run(mainThreadId, sendMessage(mainThreadId, text)), {
              recoverOnStartup: true,
            }).pipe(Effect.map((thread) => thread.runs.at(-1)!.status));
          assert.equal(yield* send("First here."), "failed");
          // Which session is missing is known only until the restart that `onPc` makes of it.
          assert.equal(yield* send("First after a restart."), "failed");
          yield* onPc(
            b,
            Effect.gen(function* () {
              yield* run(mainThreadId, sendMessage(mainThreadId, "Second here."));
              const thread = yield* run(mainThreadId, sendMessage(mainThreadId, "Third here."));
              assert.deepEqual(runStatuses(thread).slice(-2), ["failed", "completed"]);
              const [error] = thread.turnItems.filter((item) => item.type === "error");
              assert.include(JSON.stringify(error), "could not find this conversation to resume");
            }),
            { recoverOnStartup: true },
          );
          assert.equal(b.claude.prompts.length, 1);
          hasHistory(b.claude.prompts[0]!.text);
          assert.include(b.claude.prompts[0]!.text, "First here.");
          assert.isTrue(b.claude.prompts[0]!.text.endsWith("Third here."));
        }),
      60_000,
    );

    it.effect(
      "marked as imported, a missing session costs no message; one under the wrong folder does",
      () =>
        Effect.gen(function* () {
          const source = yield* Source;
          const first = (pc: Pc) =>
            onPc(pc, run(mainThreadId, sendMessage(mainThreadId, "First here."))).pipe(
              Effect.map((thread) => thread.runs.at(-1)!.status),
            );
          const missing = yield* makeCopy("imported", { sessionsAreImported: true });
          assert.equal(yield* first(missing), "completed");
          assert.equal(missing.claude.prompts.length, 1);
          hasHistory(missing.claude.prompts[0]!.text);
          const wrongFolder = yield* makeCopy("imported-folder", { sessionsAreImported: true });
          yield* copySessions(source.main, wrongFolder, source.pc.workspace);
          assert.equal(yield* first(wrongFolder), "failed");
        }),
      60_000,
    );

    it.effect(
      "a thread that began a fresh session on PC B goes on in that one on the next PC",
      () =>
        Effect.gen(function* () {
          const b = yield* makeCopy("onward-b", { sessionsAreImported: true });
          const { rows, thread } = yield* onPc(
            b,
            Effect.gen(function* () {
              const thread = yield* run(mainThreadId, sendMessage(mainThreadId, "On PC B."));
              return { thread, rows: yield* readPackage(mainThreadId) };
            }),
          );
          assert.equal(thread.contextHandoffs.length, 1);
          const c = yield* makePc("onward-c");
          yield* copySessions(rows, c, c.workspace, b);
          yield* onPc(
            c,
            Effect.gen(function* () {
              yield* addProject(c);
              yield* writePackage(rows);
              const { contextHandoffs, turnItems } = yield* projectionOf(mainThreadId);
              assert.deepEqual(contextHandoffs, thread.contextHandoffs);
              assert.deepEqual(turnItems, thread.turnItems);
              const next = yield* run(mainThreadId, sendMessage(mainThreadId, "On PC C."));
              assert.equal(next.runs.at(-1)!.status, "completed");
            }),
          );
          // Nothing of the history is told again.
          assert.deepEqual(
            c.claude.prompts.map((prompt) => prompt.text),
            ["On PC C."],
          );
          assert.isTrue(c.claude.opened[0]!.resumed);
        }),
      60_000,
    );

    it.effect(
      "without its session id the thread goes on, but the agent knows nothing of it",
      () =>
        Effect.gen(function* () {
          const source = yield* Source;
          const b = yield* makePc("no-id");
          yield* onPc(
            b,
            Effect.gen(function* () {
              yield* addProject(b);
              yield* writePackage(
                changeRows(source.main, `${PROJECTION}provider_threads`, () => true, {
                  payload: { nativeThreadRef: null },
                }),
              );
              const thread = yield* run(mainThreadId, sendMessage(mainThreadId, "Go on here."));
              assert.deepEqual(runStatuses(thread), ["completed", "completed", "completed"]);
            }),
          );
          assert.deepEqual(
            b.claude.prompts.map((prompt) => prompt.text),
            ["Go on here."],
          );
          assert.isFalse(b.claude.opened[0]!.resumed);
        }),
      60_000,
    );

    it.effect(
      "the copy of a conflict, with new ids for everything, lives beside the original",
      () =>
        Effect.gen(function* () {
          const source = yield* Source;
          const ids = newIds(source.main);
          const copyId = ThreadId.make(ids.get(mainThreadId)!);
          ids.set(source.attachmentId, createAttachmentId(copyId)!);
          const copy = replaceIds(source.main, ids);
          // The old session id stays where an answer quotes it: text is never touched.
          const native = nativeIds(source.main)[0]!;
          for (const [, rows] of copy) {
            for (const row of rows) {
              for (const id of ids.keys()) {
                if (id !== native) assert.notInclude(JSON.stringify(row), id);
              }
            }
          }
          const b = yield* makeCopy("conflict", { sessionsAreImported: true });
          yield* copySessions(source.main, b);
          yield* onPc(
            b,
            Effect.gen(function* () {
              yield* writePackage(copy);
              assert.deepEqual(yield* projectionOf(mainThreadId), {
                ...source.projections[0]!,
                providerSessions: [],
              });
              assert.sameMembers(yield* searchHits("zebrafish"), [mainThreadId, copyId]);
              const thread = yield* run(copyId, sendMessage(copyId, "Go on in the copy."));
              assert.deepEqual(runStatuses(thread), ["completed", "completed", "completed"]);
              const original = yield* run(mainThreadId, sendMessage(mainThreadId, "Go on."));
              assert.deepEqual(runStatuses(original), ["completed", "completed", "completed"]);
            }),
          );
          const [inCopy, inOriginal] = b.claude.prompts;
          hasHistory(inCopy!.text);
          assert.equal(inOriginal!.text, "Go on.");
          assert.deepEqual(
            b.claude.opened.map((entry) => [entry.resumed, entry.sessionId === native]),
            [
              [false, false],
              [true, true],
            ],
          );
        }),
      60_000,
    );

    it.effect(
      "going back in the copy of a conflict takes the original's snapshots, unless marked missing",
      () =>
        Effect.gen(function* () {
          const store = yield* CheckpointStore.CheckpointStore;
          const kept = Effect.fn("kept")(function* (name: string, status: "ready" | "missing") {
            const pc = yield* makePc(name);
            const cwd = pc.workspace;
            return yield* onPc(
              pc,
              Effect.gen(function* () {
                yield* addProject(pc);
                yield* run(
                  mainThreadId,
                  createThread(mainThreadId),
                  sendMessage(mainThreadId, "1"),
                );
                const original = yield* run(mainThreadId, sendMessage(mainThreadId, "2"));
                const snapshots = Effect.forEach(original.checkpoints, (checkpoint) =>
                  store.hasCheckpointRef({ cwd, checkpointRef: checkpoint.ref }),
                );
                assert.deepEqual(yield* snapshots, [true, true, true]);
                const rows = yield* readPackage(mainThreadId);
                const ids = newIds(rows);
                // The name of a snapshot in Git is made from an old id, but is none itself.
                yield* writePackage(
                  changeRows(replaceIds(rows, ids), `${PROJECTION}checkpoints`, () => true, {
                    columns: { status },
                    payload: { status },
                  }),
                );
                const copyId = ThreadId.make(ids.get(mainThreadId)!);
                const [, target] = (yield* projectionOf(copyId)).checkpoints;
                yield* run(copyId, {
                  type: "checkpoint.rollback",
                  commandId: nextCommandId(),
                  threadId: copyId,
                  scopeId: target!.scopeId,
                  checkpointId: target!.id,
                  restoreFiles: false,
                });
                // The way back runs as an effect after the command.
                const sql = yield* SqlClient.SqlClient;
                yield* Effect.sleep("50 millis").pipe(
                  Effect.andThen(sql`
                    SELECT 1 FROM orchestration_v2_effect_outbox
                    WHERE status IN ('pending', 'running')
                  `),
                  Effect.repeat({ until: (open) => open.length === 0, times: 400 }),
                );
                assert.deepEqual(runStatuses(yield* projectionOf(copyId)), [
                  "completed",
                  "rolled_back",
                ]);
                return yield* snapshots;
              }),
            );
          });
          assert.deepEqual(yield* kept("snapshots-ready", "ready"), [true, true, false]);
          assert.deepEqual(yield* kept("snapshots-missing", "missing"), [true, true, true]);
        }).pipe(Effect.provide(layerCheckpointStore)),
      60_000,
    );

    it.effect(
      "a late change to an old step keeps its place only with the positions table",
      () =>
        Effect.gen(function* () {
          const source = yield* Source;
          const order = Effect.fn("order")(function* (name: string, rows: Package) {
            const pc = yield* makePc(name);
            return yield* onPc(
              pc,
              Effect.gen(function* () {
                yield* addProject(pc);
                yield* writePackage(rows);
                const { providerInstanceId } = (yield* projectionOf(mainThreadId)).thread;
                const payload = source.projections[0]!.turnItems.at(-1)!;
                const event: OrchestrationV2DomainEvent = {
                  id: EventId.make(`late-${name}`),
                  type: "turn-item.updated",
                  threadId: mainThreadId,
                  runId: payload.runId!,
                  providerInstanceId,
                  occurredAt: yield* DateTime.now,
                  payload,
                };
                yield* EventSink.EventSinkV2.use((sink) => sink.write({ events: [event] }));
                return (yield* projectionOf(mainThreadId)).turnItems.map((item) => item.id);
              }),
            );
          });
          const before = source.projections[0]!.turnItems.map((item) => item.id);
          assert.deepEqual(yield* order("late", source.main), before);
          const without = new Map(source.main).set("orchestration_v2_turn_item_positions", []);
          assert.notDeepEqual(yield* order("late-without", without), before);
        }),
      60_000,
    );

    it.effect(
      "the history given to a fresh session holds 64,000 bytes at most, newest first, no pictures",
      () =>
        Effect.gen(function* () {
          const source = yield* Source;
          const long = yield* makeCopy("long", { sessionsAreImported: true });
          yield* copySessions(source.main, long);
          const page = (word: string) => `${word} `.repeat(4_000);
          yield* onPc(
            long,
            Effect.forEach(["alpha", "bravo", "charlie", "delta"], (word) =>
              run(mainThreadId, sendMessage(mainThreadId, page(word))),
            ),
          );
          const fs = yield* FileSystem.FileSystem;
          const [native] = nativeIds(source.main);
          yield* fs.remove(long.claude.sessionFile(long.workspace, native!));
          yield* onPc(long, run(mainThreadId, sendMessage(mainThreadId, "What do you know?")));
          const { text } = long.claude.prompts.at(-1)!;
          assert.isBelow(new TextEncoder().encode(text).length, 64_000);
          assert.deepEqual(
            ["alpha", "bravo", "charlie", "delta"].filter((word) =>
              text.includes(page(word).trim()),
            ),
            ["charlie", "delta"],
          );
          assert.include(text, "omitted 2 items");
          assert.include(text, "Remember the codeword zebrafish.");
          assert.include(text, "Attached files and native tool/reasoning state are not replayed.");
          assert.notInclude(text, "[image]");
        }),
      60_000,
    );

    it.effect.each([
      { agent: "Codex", make: makeCodexPc },
      { agent: "Antigravity", make: makeAntigravityPc },
    ] as const)(
      "$agent gets the history with the first message when its session is not here",
      ({ agent, make }) =>
        Effect.gen(function* () {
          const a = yield* make(`${agent}-a`);
          const { modelSelection } = a;
          const rows = yield* onPc(
            a.pc,
            Effect.gen(function* () {
              yield* addProject(a.pc);
              const thread = yield* run(
                mainThreadId,
                createThread(mainThreadId, modelSelection),
                sendMessage(mainThreadId, "The codeword is zebrafish.", { modelSelection }),
              );
              assert.deepEqual(runStatuses(thread), ["completed"]);
              // Also with the unused session id the copy of a conflict gets.
              return newSessionIds(yield* readPackage(mainThreadId));
            }),
            a.options,
          );
          const b = yield* make(`${agent}-b`);
          yield* onPc(
            b.pc,
            Effect.gen(function* () {
              yield* addProject(b.pc);
              yield* writePackage(rows);
              const thread = yield* run(
                mainThreadId,
                sendMessage(mainThreadId, "Which codeword?", { modelSelection }),
              );
              assert.deepEqual(runStatuses(thread), ["completed", "completed"]);
              assert.isTrue(thread.turnItems.some((item) => item.type === "handoff"));
            }),
            b.options,
          );
          const told = (yield* b.asked).filter((line) =>
            line.includes("The codeword is zebrafish."),
          );
          assert.equal(told.length, 1);
          assert.include(told[0]!, "Context handoff (full_thread_summary)");
        }),
      60_000,
    );
  },
);
