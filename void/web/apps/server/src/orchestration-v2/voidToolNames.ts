import type { OrchestrationV2TurnItem } from "@t3tools/contracts";

// "mcp__void-code__x", "void-code.x", "void-code-direct.x", "void-code-<hash>_x": our server's name in front of a tool.
const OWN_SERVER = /^((?:mcp_{1,2})?)void([-_])code(?=[-_.])/;

/**
 * Agents know our MCP server as `void-code`; stored items keep T3 Code's `t3-code`. T3 Code's phone app and any other
 * client of theirs draw tool cards with a parser of their own that knows only that name, and older threads hold it too.
 */
export function withStoredToolName(item: OrchestrationV2TurnItem): OrchestrationV2TurnItem {
  if (item.type !== "dynamic_tool" || item.toolName === null) return item;
  const toolName = item.toolName.replace(OWN_SERVER, "$1t3$2code");
  return toolName === item.toolName ? item : { ...item, toolName };
}
