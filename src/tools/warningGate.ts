/**
 * No workflow goes to a human for publishing while it still has warnings.
 *
 * A warning the author has learned to scroll past is a warning nobody reads,
 * and the wall of "harmless" ones is exactly where the real one hides. So the
 * three ways this connector can put a workflow in the approval queue —
 * request_publish_release, request_publish_workflow and a workflow entry of
 * request_publish_bulk — first validate the STORED workflow against the
 * catalog and refuse while any issue is a warning (a release first reads its
 * members, below).
 *
 * The same holds for every other publishable object (axonity-mcp#167, round 3):
 * `request_publish_<kind>` and the entries of `request_publish_bulk` first read
 * the object's publish readiness and refuse while it carries a warning
 * (`refuseWhileObjectWarns`), and so does `request_publish_company`. A release
 * is gated by its members: `refuseWhileReleaseMembersWarn` reads what the
 * release would meet (axonity-flow#3444) and refuses while any member warns, the
 * workflow among them. Only a Flow without that route falls back on the stored
 * workflow's validation (axonity-flow#3672).
 *
 * In a bulk, one warning is solved by the bulk itself: `catalog_workflow_unpublished`
 * on a step whose called workflow is a workflow of the same bulk (axonity-mcp#185).
 *
 * Errors are not refused here: the server's own readiness already names them
 * as blockers, and some resolve by the very release being requested (a tool
 * that is only unpublished is published by it). The same is true of the one
 * warning Flow can prove belongs to the release: a changed agent that owns a
 * warned step is one of the release's members.
 */

import type { AxonityClient } from "../client.js";
import { seg } from "../ids.js";
import { readReleaseMembers, readinessWarnings, type ReleaseMember } from "./readiness.js";
import { MAX_REASON_CHARS, cap } from "./workflowMutations.js";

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
  "answers with, or for a workflow its `validation`) the request is not sent: " +
  "this connector refuses it, with the warnings, until they are fixed.";
/** `request_publish_bulk`: what is in the same bulk counts as solved. */
export const READ_THE_STATUS_BULK =
  STATUS + REFUSED + WARNING_HOLDS_BACK + " In a bulk, a blocker that only says a dependency is " +
  "unpublished counts as solved when that dependency is in the same bulk; any " +
  "other blocker refuses the whole bulk. A warning `catalog_workflow_unpublished` " +
  "counts as solved when the workflow its step calls (`config.targetWorkflowId`) is a " +
  "workflow in the same bulk; any other warning refuses the whole bulk. " +
  "THE WARNING CHECK COVERS THE WHOLE BULK: " +
  "before anything is sent every entry is checked, and a warning on ANY entry that is not solved, or " +
  "an entry whose check cannot be made (no id for a kind that needs one, an id " +
  "that is not a UUID, the platform not answering), refuses the whole bulk and " +
  "sends nothing. The refusal names each entry by its kind and id.";
/** `request_publish_release`: the same rule, for the members of one release. */
export const READ_THE_STATUS_RELEASE =
  STATUS + REFUSED + " In a release, a blocker that only says a member is " +
  "unpublished counts as solved when that member is in the same release (the " +
  "release publishes its members together, in dependency order). A WARNING ON A " +
  "MEMBER HOLDS A RELEASE BACK: before anything is sent the members of the release " +
  "are read, and a warning on any member of it, or the members not being readable " +
  "(the platform not answering), refuses the request and sends nothing. The refusal " +
  "names each member by its kind, id and name, with its warnings; when the members " +
  "could not be read it says so, and that nothing was requested. A workflow's own " +
  "warnings hold the request back too.";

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

/**
 * `catalog_workflow_unpublished` on a subprocess step only says the workflow
 * the step calls was never published. It is solved when that workflow
 * (`config.targetWorkflowId`) is itself a workflow of the same bulk. Flow's
 * warning names the step, not the target, so the target is read from the draft;
 * a step, target or shape that is not plainly readable is not solved.
 */
function callsWorkflowInBulk(
  issue: ValidationIssue,
  document: WorkflowDocument,
  inBulk: ReadonlySet<string>,
): boolean {
  if (issue.code !== "catalog_workflow_unpublished" || !issue.stepIds?.length) return false;

  const steps = document.steps?.all;
  if (!Array.isArray(steps)) return false;
  return issue.stepIds.every((stepId) =>
    steps.some((step) => {
      if (!step || typeof step !== "object") return false;
      const item = step as { id?: unknown; config?: { targetWorkflowId?: unknown; targetWorkflowFrom?: unknown } };
      const target = item.config?.targetWorkflowId;
      // A step with a dynamic target (targetWorkflowFrom) has more than this one target.
      if (item.config?.targetWorkflowFrom != null) return false;
      return item.id === stepId && typeof target === "string" && inBulk.has(target);
    }),
  );
}

export async function refuseWhileWorkflowWarns(
  client: AxonityClient,
  workflowId: string,
  options: { release?: boolean; inBulk?: ReadonlySet<string> } = {},
): Promise<void> {
  const verdict = (await client.post(`/api/v1/workflows/${seg(workflowId)}/validate`)) as {
    issues?: ValidationIssue[];
  } | null;
  const warnings = (verdict?.issues ?? []).filter((i) => i?.severity === "warning");
  if (warnings.length === 0) return;

  const { inBulk } = options;
  if (inBulk) {
    if (!warnings.some((w) => w.code === "catalog_workflow_unpublished")) throwForWarnings(workflowId, warnings);
    const draft = (await client.get(`/api/v1/workflows/${seg(workflowId)}`)) as {
      document?: WorkflowDocument;
    } | null;
    const open = warnings.filter((w) => !callsWorkflowInBulk(w, draft?.document ?? {}, inBulk));
    if (open.length > 0) throwForWarnings(workflowId, open);
    return;
  }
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

/**
 * Refuse a release while any member it would carry has a warning, or while its
 * members cannot be read: nothing is requested, and the refusal names each
 * member (the workflow among them). Errors are Flow's to refuse.
 *
 * `release/readiness` decides (axonity-flow#3672): Flow weighs each member of
 * the release on what the release publishes, a tool of the same release on its
 * draft, which the standalone validation of the workflow does not know. Only a
 * deploy without the route (an older Flow) cannot say; there the stored
 * workflow's own validation is the check, as it was before the route.
 */
export async function refuseWhileReleaseMembersWarn(client: AxonityClient, workflowId: string): Promise<void> {
  let members;
  try {
    members = await readReleaseMembers(client, workflowId);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(
      `The members of the release of workflow ${workflowId} could not be checked (${cap(reason, MAX_REASON_CHARS)}). ` +
        "Nothing was requested, so asking again is safe.",
    );
  }
  if (members === null) return refuseWhileWorkflowWarns(client, workflowId, { release: true });
  const refusal = releaseMembersRefusal(members);
  if (refusal !== null) throw new Error(refusal);
}

/** The refusal a release request gives for its members' warnings, if any. */
export function releaseMembersRefusal(members: ReleaseMember[]): string | null {
  const lines: string[] = [];
  for (const member of members) {
    const warnings = Array.isArray(member.warnings) ? (member.warnings as { code?: unknown; message?: unknown }[]) : [];
    const who = `${String(member.entityType ?? "member")} ${String(member.entityId ?? "")}`.trim();
    const name = typeof member.name === "string" && member.name !== "" ? ` (${cap(member.name, MAX_REASON_CHARS)})` : "";
    for (const w of warnings) {
      lines.push(`- ${who}${name}: ${String(w.code ?? "warning")}: ${cap(String(w.message ?? ""), MAX_REASON_CHARS)}`);
    }
  }
  if (lines.length === 0) return null;
  return (
    "Not put in the approval queue, and nothing was requested: a member of the release " +
      "has the warnings below. Fix each one, then request again.\n" +
      lines.join("\n")
  );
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

/** How many readiness reads of a bulk run at the same time. */
export const READ_GROUP = 10;

export interface ObjectRef {
  entityType: string;
  entityId?: string;
}

type ReadOutcome =
  | { ref: ObjectRef; warnings: { code?: unknown; message?: unknown }[]; failure?: undefined }
  | { ref: ObjectRef; failure: string };

const label = (ref: ObjectRef) => `${ref.entityType}${ref.entityId ? ` ${ref.entityId}` : ""}`;

/**
 * Refuse a publish request while any of these objects (none a workflow)
 * carries a warning in its readiness, or while its readiness cannot be read:
 * nothing is requested, and the refusal names each object. Errors are Flow's to
 * refuse. A deploy without the readiness route cannot say, and does not stop
 * the request. The reads run in small groups, in order.
 */
export async function refuseWhileObjectsWarn(
  client: AxonityClient,
  refs: ObjectRef[],
): Promise<void> {
  const lines: string[] = [];
  for (let i = 0; i < refs.length; i += READ_GROUP) {
    const outcomes = await Promise.all(
      refs.slice(i, i + READ_GROUP).map(async (ref): Promise<ReadOutcome> => {
        try {
          return { ref, warnings: await readinessWarnings(client, ref.entityType, ref.entityId) };
        } catch (err) {
          return { ref, failure: err instanceof Error ? err.message : String(err) };
        }
      }),
    );
    for (const outcome of outcomes) {
      if (outcome.failure !== undefined) {
        lines.push(
          `- ${label(outcome.ref)}: its readiness could not be checked (${cap(outcome.failure, MAX_REASON_CHARS)}). ` +
            "Nothing was requested, so asking again is safe.",
        );
        continue;
      }
      for (const w of outcome.warnings) {
        lines.push(
          `- ${label(outcome.ref)}: ${String(w.code ?? "warning")}: ${cap(String(w.message ?? ""), MAX_REASON_CHARS)}`,
        );
      }
    }
  }
  if (lines.length === 0) return;
  throw new Error(
    "Not put in the approval queue, and nothing was requested: the check of " +
      "what publishing would meet found the points below. Fix each warning " +
      "(a write answers with them in `readiness`), then request again.\n" +
      lines.join("\n"),
  );
}

/** The same check for one object. */
export const refuseWhileObjectWarns = (
  client: AxonityClient,
  entityType: string,
  entityId: string | undefined,
): Promise<void> => refuseWhileObjectsWarn(client, [{ entityType, entityId }]);
