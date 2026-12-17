/** The build guide for agents: one text, offered as a resource and as the prompt `build-or-change-agent`. */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import type { AxonityClient } from "../client.js";
import { PLACEMENT_MAP_SECTION, TESTING_SECTION, readPlacementRules } from "../tools/conventions.js";

export const AUTHORING_GUIDE_URI = "axonity://authoring/guide";

const WORKING_METHOD = `# Build guide: build or change an agent, workflow or knowledge in a workspace

## Working method

1. **Read what is live first.** Before you change anything, read the published
   version: \`read_workflow_published\`, \`read_agent_published\`, and
   \`read_workflow_prompt_stacks\` for what each step's prompt is made of. The
   draft can differ from what runs.
2. **Make a placement map.** For every rule you want to add or change, write
   down the element it belongs in (the section below), before you edit.
3. **Make the smallest change.** Change the one element the rule belongs in.
   Leave its neighbours alone, add no second copy of a rule that stands
   elsewhere, and when you move a rule, remove it from the old place.
4. **Make one release.** Collect the changes in the drafts, check them with
   \`validate_workflow\`, and ask for one publication with
   \`request_publish_release\`, not one per object. A tenant-wide policy or
   reference doc is not part of that release: publish it apart.
5. **Test on the real workflow.** \`start_workflow_run\` runs the published
   version, not the draft: wait until the release is published (read it with
   \`get_publish_release\`), then start a run of the new version of the
   workflow itself and read the result (\`read_run\`). Build no test copy of the
   workflow or the agent.

Never say something cannot be done without the failed call and a quoted contract.
When you doubt that the platform has an ability, look it up with
\`find_capability\` first and quote what it finds.

Before your first write in a tenant, read \`axonity_conventions\` and call
\`get_entity_authoring_contract\`.
`;

/** The guide: the method, the layers, and the placement rules this deploy serves (or the notice that they are missing). */
export async function buildAuthoringGuide(client: AxonityClient): Promise<string> {
  return `${WORKING_METHOD}\n${TESTING_SECTION}\n${PLACEMENT_MAP_SECTION}\n${await readPlacementRules(client)}`;
}

export const AUTHORING_GUIDE_DESCRIPTION =
  "The build guide for an agent that builds or changes an agent, workflow or knowledge: the working " +
  "method, the rule where each piece of knowledge belongs, and this deploy's placement rules read live.";

export function registerAuthoringGuideResource(server: McpServer, client: AxonityClient): void {
  server.registerResource(
    "authoring-guide",
    AUTHORING_GUIDE_URI,
    { description: AUTHORING_GUIDE_DESCRIPTION, mimeType: "text/markdown" },
    async (uri) => ({
      contents: [{ uri: uri.href, mimeType: "text/markdown", text: await buildAuthoringGuide(client) }],
    }),
  );
}
