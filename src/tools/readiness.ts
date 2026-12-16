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

export const READINESS_PATH = "/api/v1/publish-approvals/readiness";

/** The most blockers, and the most warnings, one answer carries; the total is always given. */
export const MAX_READINESS_ENTRIES = 25;
const MAX_REASON_CHARS = 1500;

interface ReadinessResponse {
  ready?: unknown;
  blockers?: unknown;
  warnings?: unknown;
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
    // Only a route that is not there is skew; a 404 for the object is the
    // write's or the request's own to report.
    if (err instanceof AxonityApiError && (err.status === 404 || err.status === 405)) return null;
    throw err;
  }
}

const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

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
        unavailable: "this deploy of Axonity has no readiness route yet",
        note: "The write LANDED. Do not retry the write.",
      };
    }
    const blockers = list(found.blockers);
    const warnings = list(found.warnings);
    return {
      checked: true,
      ready: found.ready === true,
      blockers: blockers.slice(0, MAX_READINESS_ENTRIES),
      blockerCount: blockers.length,
      ...(blockers.length > MAX_READINESS_ENTRIES
        ? { blockersTruncated: blockers.length - MAX_READINESS_ENTRIES }
        : {}),
      warnings: warnings.slice(0, MAX_READINESS_ENTRIES),
      warningCount: warnings.length,
      ...(warnings.length > MAX_READINESS_ENTRIES
        ? { warningsTruncated: warnings.length - MAX_READINESS_ENTRIES }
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
      unavailable: reason.length > MAX_REASON_CHARS ? `${reason.slice(0, MAX_REASON_CHARS)}…` : reason,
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
 * it was. Without an id there is nothing to read: the answer is untouched.
 */
export async function withReadinessVerdict(
  client: AxonityClient,
  entityType: string,
  entityId: unknown,
  answer: unknown,
): Promise<unknown> {
  if (typeof entityId !== "string" || entityId === "") return answer;
  const base =
    answer !== null && typeof answer === "object" && !Array.isArray(answer)
      ? (answer as Record<string, unknown>)
      : { result: answer };
  return { ...base, readiness: await readinessVerdict(client, entityType, entityId) };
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
