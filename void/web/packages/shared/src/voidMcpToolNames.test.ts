import { isSuggestedMcpServerName, McpServerName, suggestMcpServerName } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { resolveT3McpToolId, resolveT3McpToolPresentation } from "./t3McpToolPresentation.ts";

// Agents know our MCP server as "void-code"; stored threads, Pi and linked T3 Code environments say "t3-code".
describe("tool names of our MCP server", () => {
  const presentation = resolveT3McpToolPresentation("t3_thread_read");

  it.each(["t3-code", "void-code"])("reads %s in every form a provider writes it", (server) => {
    const underscored = server.replace("-", "_");
    for (const name of [
      `mcp__${server}__t3_thread_read`,
      `mcp__${underscored}__t3_thread_read`,
      `mcp_${server}_t3_thread_read`,
      `${server}.t3_thread_read`,
      `${server}-direct.t3_thread_read`,
      `mcp__${server}-direct__t3_thread_read`,
      `${server}/t3_thread_read`,
      `${server} · t3_thread_read`,
      `${server}_t3_thread_read`,
      // OpenCode 2 names one server per thread.
      `${server}-c26f2f1fb6fbbcc2_t3_thread_read`,
    ]) {
      expect(resolveT3McpToolId(name), name).toBe("t3_thread_read");
      expect(resolveT3McpToolPresentation(name), name).toEqual(presentation);
    }
  });

  it("leaves servers with a similar name alone", () => {
    for (const name of [
      "mcp__void__t3_thread_read",
      "mcp__void-codes__t3_thread_read",
      "mcp__my-void-code__t3_thread_read",
    ]) {
      expect(resolveT3McpToolId(name), name).toBeNull();
    }
  });

  it("keeps both names from the user's own servers", () => {
    const accepts = Schema.is(McpServerName);
    for (const name of ["void-code", "void-code-direct", "t3-code", "t3-code-direct"]) {
      expect(accepts(name), name).toBe(false);
      expect(suggestMcpServerName(name, new Set()), name).toBe(`${name}-2`);
      expect(isSuggestedMcpServerName(name, name), name).toBe(false);
    }
    expect(accepts("void")).toBe(true);
  });
});
