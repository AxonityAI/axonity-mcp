/** The prompt `build-or-change-agent`: the build guide, the same text as the resource `axonity://authoring/guide`. */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import type { AxonityClient } from "../client.js";
import { AUTHORING_GUIDE_DESCRIPTION, buildAuthoringGuide } from "../resources/authoringGuide.js";

export const BUILD_OR_CHANGE_AGENT_PROMPT = "build-or-change-agent";

export function registerBuildOrChangeAgentPrompt(server: McpServer, client: AxonityClient): void {
  server.registerPrompt(
    BUILD_OR_CHANGE_AGENT_PROMPT,
    { title: "Build or change an agent", description: AUTHORING_GUIDE_DESCRIPTION },
    async () => ({
      messages: [{ role: "user" as const, content: { type: "text" as const, text: await buildAuthoringGuide(client) } }],
    }),
  );
}
