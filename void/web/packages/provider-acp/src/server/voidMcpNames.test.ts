import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { acpMcpContext } from "./adapter.ts";
import { makeAcpMcpOverAcpBridge } from "./mcpOverAcpBridge.ts";
import { extractMcpToolCallIdentity, parseSessionUpdateEvent } from "./runtimeModel.ts";

type McpSession = NonNullable<Parameters<typeof acpMcpContext>[0]>;
const session = {
  threadId: "thread-1",
  endpoint: "http://127.0.0.1:1/mcp",
  authorizationHeader: "Bearer test",
} as unknown as McpSession;
const self = { command: "void", entrypoint: undefined } as Parameters<typeof acpMcpContext>[1];

const identityOf = (update: Record<string, unknown>) => {
  const parsed = parseSessionUpdateEvent({
    sessionId: "session-1",
    update: {
      sessionUpdate: "tool_call",
      toolCallId: "call-1",
      kind: "other",
      status: "pending",
      ...update,
    },
  } as unknown as Parameters<typeof parseSessionUpdateEvent>[0]);
  const event = parsed.events[0];
  return event?._tag === "ToolCallUpdated" ? extractMcpToolCallIdentity(event.toolCall) : undefined;
};

describe("our MCP server's name for ACP agents", () => {
  it("is the same in every list an agent gets", () => {
    const context = acpMcpContext(session, self, true, undefined, undefined);
    expect(context.servers.map((server) => server.name)).toEqual(["void-code"]);
    expect(context.httpServers.map((server) => server.name)).toEqual(["void-code"]);
    expect(context.acpServers).toEqual([{ type: "acp", name: "void-code", serverId: "void-code" }]);
  });

  it("tells the agent's processes which thread and which app they belong to", () => {
    const { processEnvironment } = acpMcpContext(session, self, true, undefined, undefined);
    expect(processEnvironment).toMatchObject({
      T3CODE_THREAD_ID: "thread-1",
      VOID_THREAD_ID: "thread-1",
    });
  });

  // An agent that takes the server over ACP asks for it by the id from that list.
  it.effect("is the id the bridge answers to", () =>
    Effect.gen(function* () {
      const [server] = acpMcpContext(session, self, true, undefined, undefined).acpServers;
      const serverId = (server as unknown as { readonly serverId: string }).serverId;
      const bridge = yield* makeAcpMcpOverAcpBridge({
        endpoint: session.endpoint,
        authorization: session.authorizationHeader,
        allocateConnectionId: Effect.succeed("connection-1"),
      });
      expect(yield* bridge.connect({ serverId })).toEqual({ connectionId: "connection-1" });
      const refused = yield* bridge.connect({ serverId: "other" }).pipe(Effect.flip);
      expect(refused.message).toBe('Unknown ACP MCP server "other".');
    }),
  );

  it.each(["t3-code", "void-code"])("recognises calls to %s and reports one name", (server) => {
    const underscored = server.replace("-", "_");
    for (const title of [
      `${server}___delegate_task`,
      `${server}-delegate_task`,
      `mcp__${underscored}__delegate_task: {"mode":"async"}`,
      `mcp__${server}__delegate_task`,
      `delegate_task_${server}`,
      `delegate_task (${server} MCP Server)`,
      `${server}/delegate_task`,
      `@${server}/delegate_task`,
      `Run mcp_${server}_delegate_task?`,
      `mcp__editor_${underscored}_0123abcd__delegate_task`,
    ]) {
      expect(identityOf({ title }), title).toMatchObject({
        server: "t3-code",
        tool: "delegate_task",
      });
    }
  });

  it("leaves another server's tool of the same name to that server", () => {
    expect(identityOf({ title: "mcp__void-notes__delegate_task" })).toMatchObject({
      server: "void-notes",
      tool: "delegate_task",
    });
  });
});
