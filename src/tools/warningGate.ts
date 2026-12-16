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
 * The same holds for every other publishable object (axonity-mcp#167, round 3):
 * `request_publish_<kind>` and the entries of `request_publish_bulk` first read
 * the object's publish readiness and refuse while it carries a warning
 * (`refuseWhileObjectWarns`). A release is not gated this way: its members are
 * the platform's to name.
 *
 * Errors are not refused here: the server's own readiness already names them
 * as blockers, and some resolve by the very release being requested (a tool
 * that is only unpublished is published by it). The same is true of the one
 * warning Flow can prove belongs to the release: a changed agent that owns a
 * warned step is one of the release's members.
 */

import type { AxonityClient } from "../client.js";
import { seg } from "../ids.js";
import { readinessWarnings } from "./readiness.js";

/**
 * What a request's answer says, per kind of request. Said in each tool's
 * description, because the three ways to ask do not behave the same.
 *
 * `request_publish_<kind>` and `request_publish_bulk`: Flow REFUSES an entity
 * with blockers (422 `publish_not_ready`, one entry per entity with its
 * blockers) and records nothing; a persona's blocking findings are among them.
 * `request_publish_release`: Flow refuses a release with blockers the same way,
 * and what is in the same release counts as solved. The connector keeps no
 * state between calls: what it shows on a refusal is what Flow answered.
 */
const STATUS =
  "READ THE ANSWER'S `status`: `pending` means a person has still to approve it " +
  "in Axonity; `approved` means it was approved and published at once — " +
  "say so to your human.";
const REFUSED =
  " A request with blockers is REFUSED with them (422 `publish_not_ready`, " +
  "per entity, with each blocker's code and message) and nothing is recorded: " +
  "fix what they name and ask again.";

/** `request_publish_<kind>`. */
export const READ_THE_STATUS = STATUS + REFUSED;
/** `request_publish_<kind>` of a kind that is not a workflow: what a warning does. */
export const WARNING_HOLDS_BACK =
  " While the object has a WARNING in its readiness (the `readiness` a write " +
  "answers with) the request is not sent: this connector refuses it, with the " +
  "warnings, until they are fixed.";
/** `request_publish_bulk`: what is in the same bulk counts as solved. */
export const READ_THE_STATUS_BULK =
  STATUS + REFUSED + WARNING_HOLDS_BACK + " In a bulk, a blocker that only says a dependency is " +
  "unpublished counts as solved when that dependency is in the same bulk; any " +
  "other blocker refuses the whole bulk.";
/** `request_publish_release`: the same rule, for the members of one release. */
export const READ_THE_STATUS_RELEASE =
  STATUS + REFUSED + " In a release, a blocker that only says a member is " +
  "unpublished counts as solved when that member is in the same release (the " +
  "release publishes its members together, in dependency order).";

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

/**
 * Refuse a publish request for any object that is not a workflow while its
 * readiness carries a warning. Errors are Flow's to refuse. A deploy without
 * the readiness route cannot say, and does not stop the request.
 */
export async function refuseWhileObjectWarns(
  client: AxonityClient,
  entityType: string,
  entityId: string | undefined,
): Promise<void> {
  const warnings = await readinessWarnings(client, entityType, entityId);
  if (warnings.length === 0) return;
  const lines = warnings.map((w) => `- ${String(w.code ?? "warning")}: ${String(w.message ?? "")}`);
  throw new Error(
    `The ${entityType}${entityId ? ` ${entityId}` : ""} still has ${warnings.length} warning(s), so it is ` +
      "not put in the approval queue. Fix each one, then request again. " +
      "A write answers with them in `readiness`.\n" +
      lines.join("\n"),
  );
}
