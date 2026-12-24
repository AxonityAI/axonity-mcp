/**
 * What publishing an object would meet, said at the moment it is written
 * (axonity-mcp#167, round 3).
 *
 * A workflow answers a write with its validation. Every other publishable
 * object (agent, tool, skill, table, toolbox, …) had nothing to say until
 * someone asked to publish it and was refused. Flow now has a read route for
 * that verdict, `GET /api/v1/publish-approvals/readiness`
 * (`entityType`, `entityId`; axonity-flow#3431): the same blockers a request is
 * refused with and the warnings that ride along, and nothing is requested or
 * written. This is the one place it is read, so a write and the publish gate
 * ask the same way and say the same.
 *
 * The answer is Flow's, verbatim: `ready`, `blockers`, `warnings`, every entry
 * with its `code`, `message`, `severity` and the ids it is about. Nothing here
 * rewords a verdict.
 */

import type { AxonityClient } from "../client.js";
import { AxonityApiError } from "../errors.js";
import { MAX_REASON_CHARS, MAX_VALIDATION_ISSUES, cap } from "./workflowMutations.js";

export const READINESS_PATH = "/api/v1/publish-approvals/readiness";
/** What one workflow's release would meet (axonity-flow#3444): its members, each with its own blockers and warnings. */
export const RELEASE_READINESS_PATH = "/api/v1/publish-approvals/release/readiness";

// The limit of 25 entries and the cut of a long text are the ones of a workflow
// write's `validation` (#21, `workflowMutations.ts`): one rule, kept there.

interface ReadinessResponse {
  ready?: unknown;
  blockers?: unknown;
  warnings?: unknown;
}

/**
 * Is this the answer of a deploy that has no readiness route?
 *
 * 404 and 405: the route or its method is not mounted. A Flow from before the
 * route has `GET /publish-approvals/{approval_id}` (a uuid) and reads the word
 * `readiness` as that id: it answers 422 with the error on `approval_id`
 * (`loc: ["path", "approval_id"]`, the envelope of Flow's validation handler).
 * Any other 422 is the route's own refusal of the input (`entityType`,
 * `entityId`) and is not skew.
 *
 * The release route is read the same way: a Flow from before it reads
 * `release/readiness` as the id of `GET /publish-approvals/release/{release_id}`
 * and answers 422 on `release_id`; a 422 on `workflowId` is the route's own.
 */
export function routeIsMissing(err: unknown, pathId = "approval_id"): boolean {
  if (!(err instanceof AxonityApiError)) return false;
  if (err.status === 404 || err.status === 405) return true;
  if (err.status !== 422) return false;
  const detail = (err.detail as { detail?: unknown } | null | undefined)?.detail;
  return (
    Array.isArray(detail) &&
    detail.some((issue) => {
      const loc = (issue as { loc?: unknown } | null)?.loc;
      return Array.isArray(loc) && loc.includes(pathId);
    })
  );
}

/** What Flow answered for one object, or null when this deploy has no such route (an older Flow). */
async function readReadiness(
  client: AxonityClient,
  entityType: string,
  entityId: string | undefined,
): Promise<ReadinessResponse | null> {
  try {
    return await client.get<ReadinessResponse>(READINESS_PATH, {
      entityType,
      ...(entityId === undefined ? {} : { entityId }),
    });
  } catch (err) {
    // Only a route that is not there is skew; any other failure is the
    // caller's to report.
    if (routeIsMissing(err)) return null;
    throw err;
  }
}

export interface ReleaseMember {
  entityType?: unknown;
  entityId?: unknown;
  name?: unknown;
  warnings?: unknown;
}

/**
 * The members of the release of one workflow, with their warnings, as Flow
 * answers them; null when this deploy has no such route (an older Flow), which
 * is the only thing that says so: an empty list is an answer. An answer that
 * carries no list of members is not readable and throws, like a failed read.
 */
export async function readReleaseMembers(client: AxonityClient, workflowId: string): Promise<ReleaseMember[] | null> {
  let found: { members?: unknown } | null;
  try {
    found = await client.get<{ members?: unknown }>(RELEASE_READINESS_PATH, { workflowId });
  } catch (err) {
    if (routeIsMissing(err, "release_id")) return null;
    throw err;
  }
  if (!Array.isArray(found?.members)) {
    throw new Error("the answer of the release readiness route has no list of members");
  }
  return found.members as ReleaseMember[];
}

const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** One blocker or warning, as Flow named it; only a very long `message` is cut. */
function entry(item: unknown): unknown {
  const message = (item as { message?: unknown } | null)?.message;
  return typeof message === "string" && message.length > MAX_REASON_CHARS
    ? { ...(item as object), message: cap(message, MAX_REASON_CHARS) }
    : item;
}

/**
 * The verdict for one object. A failed read does NOT fail the tool: the write
 * has landed, and an error would invite a retry that writes twice (#21).
 */
export async function readinessVerdict(
  client: AxonityClient,
  entityType: string,
  entityId: string | undefined,
): Promise<Record<string, unknown>> {
  try {
    const found = await readReadiness(client, entityType, entityId);
    if (found === null) {
      return {
        checked: false,
        unavailable:
          "the platform has no readiness route here (an older deploy), or does not know this object",
        note: "The write LANDED. Do not retry the write.",
      };
    }
    const blockers = list(found.blockers);
    const warnings = list(found.warnings);
    return {
      checked: true,
      ready: found.ready === true,
      blockers: blockers.slice(0, MAX_VALIDATION_ISSUES).map(entry),
      blockerCount: blockers.length,
      ...(blockers.length > MAX_VALIDATION_ISSUES
        ? { blockersTruncated: blockers.length - MAX_VALIDATION_ISSUES }
        : {}),
      warnings: warnings.slice(0, MAX_VALIDATION_ISSUES).map(entry),
      warningCount: warnings.length,
      ...(warnings.length > MAX_VALIDATION_ISSUES
        ? { warningsTruncated: warnings.length - MAX_VALIDATION_ISSUES }
        : {}),
      source:
        "The publish readiness of the stored draft, as the platform answered it: " +
        "an error is a blocker (a request is refused with it), a warning rides along " +
        "and holds a request through this connector back.",
    };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return {
      checked: false,
      unavailable: cap(reason, MAX_REASON_CHARS),
      note:
        "The write LANDED. Its publish readiness could not be read, so there is " +
        "no verdict: ask again with a request_publish_* call when you are ready. " +
        "Do not retry the write.",
    };
  }
}

/** The warnings Flow's readiness names for one object; none when this deploy cannot say. A failed read throws. */
export async function readinessWarnings(
  client: AxonityClient,
  entityType: string,
  entityId: string | undefined,
): Promise<{ code?: unknown; message?: unknown }[]> {
  const found = await readReadiness(client, entityType, entityId);
  return list(found?.warnings) as { code?: unknown; message?: unknown }[];
}

/**
 * Put the verdict beside the answer of a write. The write's own answer stays as
 * it was. Without an id there is nothing to read: the answer is untouched,
 * except for the company, which is a singleton and has none.
 */
export async function withReadinessVerdict(
  client: AxonityClient,
  entityType: string,
  entityId: unknown,
  answer: unknown,
): Promise<unknown> {
  const id = typeof entityId === "string" && entityId !== "" ? entityId : undefined;
  if (id === undefined && entityType !== "company") return answer;
  const base =
    answer !== null && typeof answer === "object" && !Array.isArray(answer)
      ? (answer as Record<string, unknown>)
      : { result: answer };
  return { ...base, readiness: await readinessVerdict(client, entityType, id) };
}

/**
 * The sentence a publishable object's create and update carry. Says what the
 * tool does, not who may call it.
 */
export const READINESS_NOTE =
  "\n\nThe answer carries `readiness`: what publishing this draft would meet, " +
  "from the platform (`ready`, `blockers` and `warnings`, each with its `code`, " +
  "`message`, `severity` and the ids it is about). Fix what it lists right " +
  "away, with a follow-up write.";
