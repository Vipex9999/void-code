import type { OrchestrationV2TurnItem } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { withStoredToolName } from "./voidToolNames.ts";

const item = (toolName: string | null) =>
  ({ type: "dynamic_tool", toolName, input: {} }) as unknown as OrchestrationV2TurnItem;
const stored = (toolName: string) => {
  const kept = withStoredToolName(item(toolName));
  return kept.type === "dynamic_tool" ? kept.toolName : undefined;
};

describe("withStoredToolName", () => {
  it("stores our tools under the name T3 Code's phone app knows", () => {
    expect(stored("mcp__void-code__t3_thread_read")).toBe("mcp__t3-code__t3_thread_read");
    expect(stored("mcp__void_code__t3_thread_read")).toBe("mcp__t3_code__t3_thread_read");
    expect(stored("mcp_void-code_html_render")).toBe("mcp_t3-code_html_render");
    expect(stored("void-code.html_render")).toBe("t3-code.html_render");
    expect(stored("void-code-direct.tool_call")).toBe("t3-code-direct.tool_call");
    expect(stored("void-code-c26f2f1fb6fbbcc2_html_render")).toBe(
      "t3-code-c26f2f1fb6fbbcc2_html_render",
    );
  });

  it("returns everything else as it came", () => {
    for (const unchanged of [
      item("mcp__t3-code__t3_thread_read"),
      item("mcp__void-codes__read"),
      item("mcp__docs__void-code_search"),
      item("void-code"),
      item(null),
      { type: "reasoning", text: "void-code.html_render" } as unknown as OrchestrationV2TurnItem,
    ]) {
      expect(withStoredToolName(unchanged)).toBe(unchanged);
    }
  });
});
