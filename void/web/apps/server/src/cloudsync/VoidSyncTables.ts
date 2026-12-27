/**
 * What Cloud Sync takes from the database, and in which form. Only lists and pure functions.
 *
 * Every table stands in exactly one list here, and every field of a row that travels in exactly one
 * of `counts`, `travels` and `local`. The tests compare that with a freshly migrated database and
 * with the contracts, so a new table or field breaks the build until somebody decided about it.
 */

export type VoidSyncRow = Readonly<Record<string, unknown>>;
type Json = Record<string, unknown>;

interface VoidSyncFields {
  /** The content of the thread: a change makes a new version, on whichever PC it happens. */
  readonly counts: ReadonlyArray<string>;
  /** Goes along, but a change alone is no new version. */
  readonly travels: ReadonlyArray<string>;
  /** Belongs to one PC and is not in a package. An import keeps what that PC has. */
  readonly local: ReadonlyArray<string>;
}

export interface VoidSyncTable {
  readonly table: string;
  /** The column that says whose row it is. */
  readonly thread: string;
  readonly key: ReadonlyArray<string>;
  readonly columns: ReadonlyArray<string>;
  /** The fields in `payload_json`. A table without that column has no content of its own. */
  readonly fields?: VoidSyncFields;
}

const V2 = "orchestration_v2_projection_";
const names = (text: string): ReadonlyArray<string> => text.trim().split(/\s+/);
export const VOID_SYNC_THREADS = `${V2}threads`;
export const VOID_SYNC_PROJECTS = "projection_projects";
export const VOID_SYNC_RUNS = `${V2}runs`;
export const VOID_SYNC_TURN_ITEMS = `${V2}turn_items`;
const SUBAGENTS = `${V2}subagents`;
export const VOID_SYNC_CHECKPOINTS = `${V2}checkpoints`;
export const VOID_SYNC_PROVIDER_THREADS = `${V2}provider_threads`;
export const VOID_SYNC_TRANSFERS = `${V2}context_transfers`;

/**
 * Stands in `nativeThreadRef.fingerprint`, which nothing else uses, of a conversation an import wrote.
 * Its session may not be on this PC, and the next start of a turn has to find that out by itself.
 */
export const VOID_SYNC_MARK = "void-cloud-sync";

/** The tables of a package. The thread's own row stays first: the search index asks for it. */
export const VOID_SYNC_TABLES: ReadonlyArray<VoidSyncTable> = [
  {
    table: VOID_SYNC_THREADS,
    thread: "thread_id",
    key: ["thread_id"],
    columns: [
      ...names(`
        thread_id project_id title default_provider runtime_mode interaction_mode
        active_provider_thread_id created_at updated_at archived_at deleted_at payload_json
        provider_instance_id
      `),
      // Without it a fork loses turns its source has taken back since.
      "fork_run_ids_json",
    ],
    fields: {
      counts: ["id", "lineage", "forkedFrom"],
      travels: names(`
        createdBy creationSource projectId title providerInstanceId modelSelection runtimeMode
        interactionMode branch linkedPullRequest pullRequests branchPullRequest issues
        activeProviderThreadId historyOrigin delegatedFrom createdAt updatedAt archivedAt
        settledOverride settledAt unsettledAt snoozedUntil snoozedAt lastSnoozeWakeAt limitRecovery
        pinnedAt autoSettleDisabledAt pinOrderKey activeOrderKey activeOrderAt tags group
        toolOverrides lastTitleRegeneration titleRenamed deletedAt
      `),
      local: names(`
        worktreePath linkOrigin workflowRun handoff movedSubagentBranches guestShare lastVisitedAt
        opens titleRegeneration rollbackRequestId rollbackFailure rollbackUnrestored
      `),
    },
  },
  {
    table: VOID_SYNC_RUNS,
    thread: "thread_id",
    key: ["run_id"],
    columns: names(`
      run_id thread_id ordinal provider provider_thread_id status requested_at completed_at
      payload_json provider_instance_id
    `),
    fields: {
      counts: names(`
        id threadId ordinal userMessageId status requestedAt startedAt completedAt output
      `),
      travels: names(`
        providerInstanceId modelSelection providerThreadId rootNodeId activeAttemptId queuePosition
        queueHeld explicitQueue steerWhenReadyRunId checkpointId contextHandoffId
        restartContinuationOfRunId manualContinuationOfRunId usageLimitContinuationOfRunId
        delegatedTaskId workStartedAt restartCancelledBackgroundWork sourcePlanRef
        delegatedCompletion freshContext outputSchema
      `),
      // Read only while a run waits for its worktree, and names a folder of this PC.
      local: ["workspacePreparation"],
    },
  },
  {
    table: `${V2}run_attempts`,
    thread: "thread_id",
    key: ["attempt_id"],
    columns: names(`
      attempt_id thread_id run_id attempt_ordinal root_node_id provider provider_thread_id
      provider_turn_id status payload_json provider_instance_id
    `),
    fields: {
      counts: [],
      travels: names(`
        id nativeThreadId runId attemptOrdinal rootNodeId providerInstanceId providerThreadId
        providerTurnId reason status startedAt completedAt startedModes
      `),
      local: [],
    },
  },
  {
    table: `${V2}nodes`,
    thread: "thread_id",
    key: ["node_id"],
    columns: names(`
      node_id thread_id run_id parent_node_id root_node_id kind status provider_thread_id
      provider_turn_id runtime_request_id checkpoint_scope_id started_at completed_at payload_json
    `),
    fields: {
      counts: [],
      travels: names(`
        id threadId runId parentNodeId rootNodeId kind status countsForRun providerThreadId
        providerTurnId nativeItemRef runtimeRequestId checkpointScopeId startedAt completedAt
      `),
      local: [],
    },
  },
  {
    table: SUBAGENTS,
    thread: "thread_id",
    key: ["subagent_id"],
    columns: names(`
      subagent_id thread_id run_id parent_node_id provider provider_thread_id child_thread_id origin
      status started_at completed_at updated_at payload_json driver provider_instance_id
      completion_delivery_state
    `),
    fields: {
      counts: ["id", "threadId", "runId", "childThreadId", "prompt", "title", "status", "result"],
      travels: names(`
        parentNodeId origin createdBy driver providerInstanceId providerThreadId nativeTaskRef model
        modelSelection executedModel completionWake completionDelivery cancelledRunId progress
        workflow startedAt completedAt updatedAt promptOmitted resultOmitted
      `),
      // The other PC would look for the task in an environment only this one is linked with.
      local: ["remoteChild"],
    },
  },
  {
    // Found in three ways, see VoidSyncExport.
    table: VOID_SYNC_PROVIDER_THREADS,
    thread: "thread_id",
    key: ["provider_thread_id"],
    columns: names(`
      provider_thread_id thread_id owner_node_id provider provider_session_id status
      first_run_ordinal last_run_ordinal updated_at payload_json driver provider_instance_id
    `),
    fields: {
      counts: [],
      travels: [
        ...names(`
          id driver providerInstanceId providerSessionId appThreadId ownerNodeId nativeThreadRef
          nativeConversationHeadRef status firstRunOrdinal lastRunOrdinal handoffIds forkedFrom
          contextUsage
        `),
        // A goal is only read when somebody starts the next turn.
        ...names(`nativeMetadata goal createdAt updatedAt`),
      ],
      local: ["pendingBackgroundTasks"],
    },
  },
  {
    table: `${V2}provider_turns`,
    thread: "thread_id",
    key: ["provider_turn_id"],
    columns: names(`
      provider_turn_id thread_id provider_thread_id node_id run_attempt_id ordinal status started_at
      completed_at payload_json
    `),
    fields: {
      counts: [],
      travels: names(`
        id providerThreadId nodeId runAttemptId nativeTurnRef nativeThreadRef ordinal status
        startedAt completedAt tokenUsage turnTokenUsage model promptDropped
      `),
      local: [],
    },
  },
  {
    table: `${V2}runtime_requests`,
    thread: "thread_id",
    key: ["runtime_request_id"],
    columns: names(`
      runtime_request_id thread_id node_id provider_turn_id kind status created_at resolved_at
      payload_json
    `),
    fields: {
      counts: ["id", "kind", "status", "decision", "feedback", "answers"],
      travels: names(`
        nodeId providerTurnId nativeRequestRef responseCapability createdAt resolvedAt
      `),
      local: [],
    },
  },
  {
    table: `${V2}messages`,
    thread: "thread_id",
    key: ["message_id"],
    columns: names(`
      message_id thread_id run_id node_id role streaming created_at updated_at payload_json
      search_text
    `),
    fields: {
      counts: names(`
        id threadId runId role text context attachments notification
      `),
      travels: names(`
        createdBy creationSource scheduledTaskId followsThreadSelection senderThreadId linkedSender
        idleCompaction workflowScript nodeId streaming createdAt updatedAt delegatedCompletion
      `),
      local: [],
    },
  },
  {
    table: `${V2}plans`,
    thread: "thread_id",
    key: ["plan_id"],
    columns: ["plan_id", "thread_id", "run_id", "node_id", "kind", "status", "payload_json"],
    fields: {
      counts: names(`
        id threadId runId kind status markdown steps explanation
      `),
      travels: ["nodeId", "detailInTurnItem"],
      local: [],
    },
  },
  {
    table: VOID_SYNC_TURN_ITEMS,
    thread: "thread_id",
    key: ["turn_item_id"],
    columns: names(`
      turn_item_id thread_id run_id node_id provider_thread_id provider_turn_id parent_item_id
      ordinal type status updated_at payload_json inline_work_output
    `),
    fields: {
      counts: [
        ...names(`id threadId runId parentItemId type status title`),
        // What was said
        ...names(`
          messageId text context attachments message summary failure source outcome detail output
          input prompt result
        `),
        // What was done
        ...names(`
          exitCode pattern patterns results toolName additions deletions diffStr oldStr newStr
          changes files subagentId childThreadId targetThreadId targetRunId
        `),
        // What was planned, asked and answered
        ...names(`
          planId markdown steps explanation requestId questions questionAnswer requestKind reason
          secretStatus linkStatus handoffStatus feedbackStatus
        `),
      ],
      travels: [
        ...names(`
          deferredWork toolNonExecutionKind toolSurface toolIcon toolSource nodeId providerThreadId
          providerTurnId nativeItemRef ordinal startedAt completedAt updatedAt createdBy
          creationSource scheduledTaskId senderThreadId linkedSender idleCompaction sourceRunId
          detailTruncated workflowScript freshContext inputIntent modelSwitch phase
          delivery streaming responseMode outputOmitted outputIndicatesFailure monitor
          completionWake fullAccessOverride appName pushHooks options checkpointId scopeId
          unresponsiveAt level mcpSignIn retry driver beforeTokenCount afterTokenCount
          contextHandoffId fromProviderThreadIds toProviderThreadId fromProviderInstanceIds
          toProviderInstanceId fromModelSelections toModel strategy targetProviderInstanceId
          targetModel label url placeholder fields environmentId hint requestedAccess
          linkedEnvironmentId linkedLabel linkedAccess preview conversationTrace projectId
          continuationPrompt acceptedEnvironmentId acceptedLabel acceptedHandoffId origin
          providerInstanceId progress
        `),
        // Paths that are only shown. They are written differently on every PC.
        ...names(`fileName viewedImagePath`),
      ],
      local: ["remoteChild"],
    },
  },
  {
    table: `${V2}checkpoint_scopes`,
    thread: "thread_id",
    key: ["scope_id"],
    columns: names(`
      scope_id thread_id run_id node_id parent_scope_id provider_thread_id kind
      ordinal_within_parent advances_app_run_count created_at payload_json
    `),
    fields: {
      counts: [],
      travels: names(`
        id threadId runId nodeId parentScopeId providerThreadId kind ordinalWithinParent
        advancesAppRunCount cwd label repositoryPath createdAt
      `),
      local: [],
    },
  },
  {
    table: VOID_SYNC_CHECKPOINTS,
    thread: "thread_id",
    key: ["checkpoint_id"],
    columns: names(`
      checkpoint_id thread_id scope_id run_id node_id parent_checkpoint_id ordinal_within_scope
      app_run_ordinal status captured_at payload_json
    `),
    fields: {
      counts: [],
      travels: names(`
        id threadId scopeId runId nodeId parentCheckpointId ordinalWithinScope appRunOrdinal ref
        conversationOnly files filesTotal capturedAt
      `),
      // The snapshot itself is in this PC's Git.
      local: ["status"],
    },
  },
  {
    table: `${V2}context_handoffs`,
    thread: "thread_id",
    key: ["context_handoff_id"],
    columns: names(`
      context_handoff_id thread_id target_run_id to_provider_thread_id strategy status updated_at
      payload_json
    `),
    fields: {
      counts: [],
      travels: names(`
        id transferId threadId targetRunId fromProviderThreadIds toProviderThreadId
        coveredRunOrdinals strategy status summaryMessageId summaryText history delivery
        detailInTurnItem createdByProviderInstanceId createdAt updatedAt
      `),
      local: [],
    },
  },
  {
    // Those of the source belong to the thread they went to.
    table: VOID_SYNC_TRANSFERS,
    thread: "target_thread_id",
    key: ["context_transfer_id"],
    columns: names(`
      context_transfer_id source_thread_id target_thread_id target_run_id type status
      source_provider target_provider updated_at payload_json source_provider_instance_id
      target_provider_instance_id
    `),
    fields: {
      counts: ["id", "type", "sourceThreadId", "targetThreadId"],
      travels: names(`
        sourcePoint basePoint sourceProviderInstanceId sourceTokenUsage targetProviderInstanceId
        targetRunId status resolution createdBy error createdAt updatedAt consumedAt
      `),
      local: [],
    },
  },
  {
    // Without it a late change to an old step moves that step to the end.
    table: "orchestration_v2_turn_item_positions",
    thread: "thread_id",
    key: ["thread_id", "turn_item_id"],
    columns: ["thread_id", "turn_item_id", "ordinal"],
  },
  {
    table: "mcp_app_model_context",
    thread: "thread_id",
    key: ["thread_id", "item_id"],
    columns: ["thread_id", "item_id", "server", "tool", "text", "updated_at"],
  },
];

/** The project of a thread is no table of the package, but this much is said about it. */
export const VOID_SYNC_PROJECT_COLUMNS = {
  travels: names(`
    project_id title workspace_root scripts_json created_at updated_at project_icon_json
    favicon_path has_custom_title
  `),
  local: names(`
    deleted_at default_model_selection_json default_thread_env_mode auto_pull pinned_at archived_at
    tracked_folders_json
  `),
} as const;

/** The database fills these by itself while the rows of a package are written. */
export const VOID_SYNC_REBUILT: ReadonlyArray<string> = [
  "orchestration_v2_message_search",
  "orchestration_v2_message_search_config",
  "orchestration_v2_message_search_data",
  "orchestration_v2_message_search_docsize",
  "orchestration_v2_message_search_idx",
  `${V2}thread_item_counts`,
  `${V2}turn_item_counts`,
];

/** Never leaves this PC. */
export const VOID_SYNC_NEVER: ReadonlyArray<string> = [
  // Running agents. A thread starts its own session on the other PC, from its provider threads.
  ...names(`${V2}provider_sessions ${V2}provider_session_bindings provider_session_runtime`),
  // The log and what is still to be done
  ...names(`
    orchestration_events orchestration_v2_events orchestration_command_receipts
    orchestration_v2_command_receipts orchestration_v2_effect_outbox ${V2}metadata
    pending_settle_scripts orchestration_v2_thread_launch_workflows
  `),
  // Scheduled tasks and workflows would run on both PCs; some hold keys.
  ...names(`
    scheduled_tasks scheduled_task_webhook_deliveries scheduled_task_webhook_pending
    scheduled_task_webhook_relay_deliveries scheduled_task_webhook_replay_keys workflow_hooks
    workflow_mail workflow_marks workflow_opened_run_receipts workflow_pool_places
    workflow_run_references workflow_run_result_previews workflow_runs workflow_signals
    workflow_steps workflow_store workflow_triggers workflow_waits
  `),
  // Access to this PC and to services
  ...names(`
    auth_connect_devices auth_pairing_links auth_sessions peer_environment_links
    issue_tracker_accounts issue_tracker_bindings
  `),
  // T3 Code's first format and its move to this one
  ...names(`
    orchestration_v2_legacy_imports projection_threads projection_thread_messages
    projection_thread_pull_requests projection_thread_sessions
  `),
  // This PC's own notes
  ...names(`
    agent_feedback layout_command_approvals task_folders pull_request_files_viewed
    pull_request_review_guides effect_sql_migrations sqlite_sequence
  `),
];

const isJson = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The parts of a linked pull request. A watch wakes the thread when something happens there. */
export const VOID_SYNC_PULL_REQUEST = {
  travels: names(`
    host repository number url repositoryWebUrl source linkedAt snapshot stack
  `),
  local: ["watch", "endedWatch"],
} as const;

/** The parts of a failed step. The link confirms the user's Google account and is only for them. */
export const VOID_SYNC_FAILURE = {
  travels: names(`class message code retryable resetAt`),
  local: ["verificationUrl"],
} as const;

/** What a row cannot say about itself. */
export interface VoidSyncRowContext {
  /** Works in a folder of its own that travels too, so its place in there does as well. */
  readonly keepsFolder: boolean;
  /** Threads whose last run hit the usage limit, with that run and the time the limit ends. */
  readonly limits: ReadonlyMap<string, { readonly runId: string; readonly resetAt: string }>;
}

/** The form of the rows these lists are about: the newest database migration they were checked with. */
export const VOID_SYNC_SCHEMA = 135;

/**
 * What a later migration does to the rows of a package written before it, by its number. One that
 * leaves them as they are is named as well, or packages of a Void Code without it are refused.
 */
export const VOID_SYNC_UPGRADES: ReadonlyMap<number, VoidSyncUpgrade> = new Map();
export type VoidSyncUpgrade = (table: string, row: VoidSyncRow) => VoidSyncRow;

const without = (value: Json, keys: ReadonlyArray<string>): Json => {
  if (!keys.some((key) => Object.hasOwn(value, key))) return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)));
};

const withoutWatches = (links: unknown) =>
  Array.isArray(links)
    ? links.map((link: unknown) =>
        isJson(link) ? without(link, VOID_SYNC_PULL_REQUEST.local) : link,
      )
    : links;

const cleanThread = (row: VoidSyncRow, payload: Json, context: VoidSyncRowContext): Json => {
  const { limitRecovery: _limitRecovery, ...next } = payload;
  const limit = context.limits.get(String(row.thread_id));
  // T3 Code continues such a thread by itself as soon as the limit ends, on every PC that has it.
  // Only this mark, the one it leaves on a settled thread, stops it. A missing one does not.
  if (limit !== undefined) next.limitRecovery = { ...limit, autoResume: false, snooze: false };
  if (Array.isArray(next.pullRequests)) next.pullRequests = withoutWatches(next.pullRequests);
  next.worktreePath = context.keepsFolder ? (payload.worktreePath ?? null) : null;
  next.lastVisitedAt = null;
  return next;
};

/** These get a value that says nothing instead of being taken out. */
const NEUTRAL = ["worktreePath", "lastVisitedAt", "status", "pendingBackgroundTasks"];
const LOCAL = new Map(
  VOID_SYNC_TABLES.map(({ table, fields }) => [
    table,
    (fields?.local ?? []).filter((field) => !NEUTRAL.includes(field)),
  ]),
);

export interface VoidSyncCleanRow {
  readonly row: VoidSyncRow;
  /** `payload_json` of that row. */
  readonly payload: Json | undefined;
}

/** A row without what belongs to this PC, and without what would start something on another one. */
export const voidSyncCleanRow = (
  table: string,
  row: VoidSyncRow,
  context: VoidSyncRowContext,
): VoidSyncCleanRow => {
  if (typeof row.payload_json !== "string") return { row, payload: undefined };
  const payload: unknown = JSON.parse(row.payload_json);
  if (!isJson(payload)) throw new Error(`Cloud Sync cannot read a row of ${table}`);
  let next = without(payload, LOCAL.get(table) ?? []);
  let columns: VoidSyncRow = {};
  if (table === VOID_SYNC_THREADS) next = cleanThread(row, next, context);
  if (table === VOID_SYNC_TURN_ITEMS && isJson(next.failure)) {
    const failure = without(next.failure, VOID_SYNC_FAILURE.local);
    if (failure !== next.failure) next = { ...next, failure };
  }
  if (table === VOID_SYNC_PROVIDER_THREADS) {
    next = { ...next, pendingBackgroundTasks: [] };
    if (isJson(next.nativeThreadRef) && next.nativeThreadRef.fingerprint === VOID_SYNC_MARK) {
      next.nativeThreadRef = without(next.nativeThreadRef, ["fingerprint"]);
    }
  }
  if (table === VOID_SYNC_CHECKPOINTS) {
    // With "ready", going back in a copy would delete the snapshot of the original.
    next = { ...next, status: "missing" };
    columns = { status: "missing" };
  }
  return next === payload
    ? { row, payload }
    : { row: { ...row, ...columns, payload_json: JSON.stringify(next) }, payload: next };
};

const NOTHING: VoidSyncRowContext = { keepsFolder: false, limits: new Map() };
/**
 * The same for a row that comes in. An export left all of this out already, but it may have been
 * one of an older Void Code whose lists were shorter: what starts something here, or says that this
 * PC has a snapshot it does not have, must not depend on that.
 */
export const voidSyncGuestRow = (table: string, row: VoidSyncRow): VoidSyncRow => {
  if (table !== VOID_SYNC_THREADS) return voidSyncCleanRow(table, row, NOTHING).row;
  const next = { ...without(JSON.parse(String(row.payload_json)) as Json, LOCAL.get(table) ?? []) };
  if (Array.isArray(next.pullRequests)) next.pullRequests = withoutWatches(next.pullRequests);
  if (isJson(next.limitRecovery)) {
    next.limitRecovery = { ...next.limitRecovery, autoResume: false, snooze: false };
  }
  return { ...row, payload_json: JSON.stringify(next) };
};

/** Paths inside of what counts. Like `fileName` they are only shown. */
const SHOWN_PATHS = new Map([[VOID_SYNC_TURN_ITEMS, { output: ["transcriptDir", "scriptPath"] }]]);

/** The same for the same value: keys in order, and nothing for a key that holds nothing. */
export const voidSyncStable = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(voidSyncStable);
  if (!isJson(value)) return value;
  return Object.fromEntries(
    Object.keys(value)
      .filter((key) => value[key] !== null && value[key] !== undefined)
      .toSorted()
      .map((key) => [key, voidSyncStable(value[key])]),
  );
};

const COUNTS = new Map(
  VOID_SYNC_TABLES.flatMap(({ table, fields }) =>
    fields === undefined || fields.counts.length === 0
      ? []
      : [[table, fields.counts.toSorted()] as const],
  ),
);

/** What of a row is content, as one text, or null when nothing is. */
export const voidSyncContent = (table: string, payload: Json | undefined): string | null => {
  const counts = COUNTS.get(table);
  if (counts === undefined || payload === undefined) return null;
  const shown: Readonly<Record<string, ReadonlyArray<string>>> = SHOWN_PATHS.get(table) ?? {};
  const content: Array<unknown> = [table];
  for (const field of counts) {
    const value = payload[field];
    if (value === null || value === undefined) continue;
    const paths = shown[field];
    content.push(
      field,
      voidSyncStable(paths !== undefined && isJson(value) ? without(value, paths) : value),
    );
  }
  return JSON.stringify(content);
};
