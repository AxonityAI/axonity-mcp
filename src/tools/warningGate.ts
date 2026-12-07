/**
 * No workflow goes to a human for publishing while it still has warnings.
 *
 * A warning the author has learned to scroll past is a warning nobody reads,
 * and the wall of "harmless" ones is exactly where the real one hides. So the
 * three ways this connector can put a workflow in the approval queue —
 * request_publish_release, request_publish_workflow and a workflow entry of
 * request_publish_bulk — first validate the STORED workflow against the
 * catalog and refuse while any issue is a warning.
 *
 * Errors are not refused here: the server's own readiness already names them
 * as blockers, and some resolve by the very release being requested (a tool
 * that is only unpublished is published by it). The same is true of the one
 * warning Flow can prove belongs to the release: a changed agent that owns a
 * warned step is one of the release's members.
 */

import type { AxonityClient } from "../client.js";
import { seg } from "../ids.js";

/**
 * One finding about where a persona's sentences belong, as Flow's agent write
 * answers it (`placementWarnings` on create and update). Forwarded as it is.
 */
export interface PlacementWarning {
  code?: string;
  blocksPublish?: boolean;
  message?: string;
  homes?: string[];
  excerpt?: string | null;
  line?: number | null;
}

/**
 * One sentence for every `request_publish_*` description: a request is asked,
 * not done, unless the environment lets this token's owner decide it (item 393
 * i, `token_self_publish`: off by default, never in a protected environment).
 */
export const READ_THE_STATUS =
  "READ THE ANSWER'S `status`: `pending` means a person has still to approve it " +
  "in Axonity; `approved` means it was approved and published at once, in the " +
  "name of your token's owner, because this environment lets its tokens do " +
  "that (`token_self_publish`; never in a protected environment) — say so to " +
  "your human. A request whose entity has blockers is REFUSED with them " +
  "(422 `publish_not_ready`) and nothing is recorded.";

/**
 * What the last write of each agent said about its persona.
 *
 * Flow checks a persona when it is WRITTEN and says so in the answer; there is
 * no route that re-reads the verdict of a stored agent. So the connector keeps
 * the last answer it saw per agent, per client (one session), and the gate
 * below refuses a publication request while that answer still has a finding:
 * the same rule as for a workflow with warnings, and no second copy of Flow's
 * placement rules here. A later write that comes back clean clears it. An
 * agent this session never wrote is not gated here — Flow's own readiness
 * still stops its blocking findings.
 */
const lastPersonaWarnings = new WeakMap<AxonityClient, Map<string, PlacementWarning[]>>();

/** Remember what a create/update of `agentId` said; a write that did not set the persona says nothing. */
export function rememberPlacementWarnings(
  client: AxonityClient,
  agentId: unknown,
  answer: unknown,
): void {
  if (typeof agentId !== "string") return;
  const warnings = (answer as { placementWarnings?: unknown } | null)?.placementWarnings;
  if (!Array.isArray(warnings)) return; // this write did not set the persona
  let byAgent = lastPersonaWarnings.get(client);
  if (!byAgent) lastPersonaWarnings.set(client, (byAgent = new Map()));
  if (warnings.length === 0) byAgent.delete(agentId);
  else byAgent.set(agentId, warnings as PlacementWarning[]);
}

/** Refuse to put an agent in the approval queue while its persona's last write still had findings. */
export function refuseWhileAgentPersonaWarns(client: AxonityClient, agentId: string): void {
  const warnings = lastPersonaWarnings.get(client)?.get(agentId);
  if (!warnings?.length) return;
  const lines = warnings.map(
    (w) =>
      `- ${w.code ?? "persona_placement"}${w.blocksPublish ? " (blocks publication)" : ""}: ` +
      `${w.message ?? ""}${w.homes?.length ? ` [belongs in: ${w.homes.join(", ")}]` : ""}`,
  );
  throw new Error(
    `Agent ${agentId} still has ${warnings.length} placement finding(s) on its ` +
      "persona, so it is not put in the approval queue. A persona is only who " +
      "the agent is: move each rule to a policy, reference material to a " +
      "reference doc, and working instructions to a step's activities (link " +
      "them with attach_policy_to_agent, attach_reference_to_agent, " +
      "attach_skill_to_agent), then update the persona and request again.\n" +
      lines.join("\n"),
  );
}

interface ValidationIssue {
  code?: string;
  message?: string;
  severity?: string;
  stepIds?: string[];
}

type WorkflowDocument = {
  orchestratorAgentId?: unknown;
  steps?: { all?: unknown[] };
};

function isReleaseMemberAgentWarning(issue: ValidationIssue, document: WorkflowDocument): boolean {
  if (issue.code !== "agent_has_unpublished_changes" || !issue.stepIds?.length) return false;

  const steps = document.steps?.all;
  if (!Array.isArray(steps)) return false;
  const warnedSteps = new Set(issue.stepIds);
  return steps.some((step) => {
    if (!step || typeof step !== "object") return false;
    const item = step as { id?: unknown; contract?: { owners?: unknown } };
    if (typeof item.id !== "string" || !warnedSteps.has(item.id)) return false;
    const hasAgentOwner = Array.isArray(item.contract?.owners) && item.contract.owners.some((owner) =>
      !!owner && typeof owner === "object" &&
      (owner as { type?: unknown; id?: unknown }).type === "agent" &&
      typeof (owner as { id?: unknown }).id === "string",
    );
    return hasAgentOwner || typeof document.orchestratorAgentId === "string";
  });
}

export async function refuseWhileWorkflowWarns(
  client: AxonityClient,
  workflowId: string,
  options: { release?: boolean } = {},
): Promise<void> {
  const verdict = (await client.post(`/api/v1/workflows/${seg(workflowId)}/validate`)) as {
    issues?: ValidationIssue[];
  } | null;
  const warnings = (verdict?.issues ?? []).filter((i) => i?.severity === "warning");
  if (warnings.length === 0) return;

  if (!options.release) throwForWarnings(workflowId, warnings);

  // Flow's stored-workflow validation deliberately only names the warned step,
  // not the member id. The draft is authoritative for that step's agent owner
  // (or its orchestrator fallback), and both are in a workflow release
  // closure. Do not suppress a warning unless that relation is explicit; an
  // unreadable or changed shape must remain a gate rather than becoming a
  // guessed exception.
  const workflow = (await client.get(`/api/v1/workflows/${seg(workflowId)}`)) as {
    document?: WorkflowDocument;
  } | null;
  const blocking = warnings.filter(
    (warning) => !isReleaseMemberAgentWarning(warning, workflow?.document ?? {}),
  );
  if (blocking.length === 0) return;

  throwForWarnings(workflowId, blocking);
}

function throwForWarnings(workflowId: string, warnings: ValidationIssue[]): never {
  const lines = warnings.map((w) => `- ${w.code ?? "warning"}: ${w.message ?? ""}`);
  throw new Error(
    `Workflow ${workflowId} still has ${warnings.length} warning(s), so it is ` +
      "not put in the approval queue. Fix each one — change the design, not " +
      "the reviewer's patience — then request again. validate_workflow with " +
      "this workflowId shows them with their step ids.\n" +
      lines.join("\n"),
  );
}
