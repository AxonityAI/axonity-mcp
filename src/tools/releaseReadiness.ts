/** One read of Flow's release verdict, without requesting or executing anything (#176). */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { AxonityClient } from "../client.js";
import type { ContractResponse } from "../contract.js";
import { AxonityApiError } from "../errors.js";
import { pathId } from "../ids.js";
import { RELEASE_READINESS_PATH, routeIsMissing } from "./readiness.js";
import { guard, jsonResult } from "./result.js";
import { NOTICES_NOTE, withTestNameNotices } from "./testNames.js";

interface ReleaseReadiness {
  name?: unknown;
  members?: { name?: unknown }[];
}

async function readRelease(client: AxonityClient, workflowId: string): Promise<ReleaseReadiness | null> {
  try {
    return await client.get<ReleaseReadiness>(RELEASE_READINESS_PATH, { workflowId });
  } catch (err) {
    if (!routeIsMissing(err, "release_id")) throw err;
    if (err instanceof AxonityApiError && err.status === 404) {
      // Flow also returns 404 for an unknown/unreadable workflow. Only an
      // explicit route list can distinguish that from an unmounted route.
      // If the diagnostic itself fails, preserve Flow's original refusal.
      let contract: ContractResponse;
      try {
        contract = await client.get<ContractResponse>("/api/v1/contract");
      } catch {
        throw err;
      }
      if (!Array.isArray(contract?.routes) || contract.routes.includes(`GET ${RELEASE_READINESS_PATH}`)) throw err;
    }
    return null;
  }
}

export function registerReleaseReadinessTool(server: McpServer, client: AxonityClient): void {
  server.tool(
    "check_release_readiness",
    "Read what publishing a workflow's release would meet, without requesting, writing or executing anything. " +
      "Flow computes the release members and returns its overall verdict, totals, and each member's readiness, " +
      "validation blockers and warnings (including constants without a value), changes from the last published " +
      "version, and schedules publication would switch on. The answer preserves Flow's verdict. " +
      "If the route is absent, says `niet beschikbaar op deze deploy`, without computing a replacement." + NOTICES_NOTE,
    { workflowId: pathId.describe("The workflow whose release to check.") },
    async ({ workflowId }) => guard(async () => {
      const answer = await readRelease(client, workflowId);
      if (answer === null) return jsonResult({ checked: false, unavailable: "niet beschikbaar op deze deploy" });
      return jsonResult(withTestNameNotices(answer, [answer.name, ...(answer.members ?? []).map((m) => m.name)]));
    }),
  );
}
