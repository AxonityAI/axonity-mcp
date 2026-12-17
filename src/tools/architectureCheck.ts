/**
 * review_agent_architecture (axonity-mcp#175, part 175a). Stub: the tests come first.
 */

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import type { AxonityClient } from "../client.js";
import { guard, jsonResult } from "./result.js";
import { pathId } from "../ids.js";

export function registerArchitectureCheckTools(server: McpServer, _client: AxonityClient): void {
  server.tool(
    "review_agent_architecture",
    "A read-only architecture check of an agent.",
    { agentId: pathId.describe("The agent's id."), workflowId: pathId.optional().describe("The workflow's id.") },
    async () => guard(async () => jsonResult({})),
  );
}
