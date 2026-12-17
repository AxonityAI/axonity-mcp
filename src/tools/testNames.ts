/**
 * A notice for a part whose name has the word "test" in it (axonity-mcp#174).
 *
 * Agents build a test copy and leave test documents, tables and "testversie"
 * names behind. The name says so; this says it back, once, in a field of the
 * answer of its own: `notices`. It is not a validation warning and not a
 * readiness finding, so it holds nothing back (the warning gate reads only
 * those two) and a real name with "test" in it is repeated as it is.
 */

import type { AxonityClient } from "../client.js";
import { seg } from "../ids.js";
import { READ_GROUP } from "./warningGate.js";
import { MAX_REASON_CHARS, cap } from "./workflowMutations.js";

export interface TestNameNotice {
  code: "test_name";
  name: string;
  message: string;
}

/**
 * The word "test" or "testversie", with no letter before or after: "latest",
 * "contest" and "testing" are other words. A digit or a sign next to it is a
 * boundary ("test2", "test_run", "(test)").
 */
const TEST_WORD = /(?<!\p{L})test(?:versie)?(?!\p{L})/iu;

/** One notice per distinct name that has the word "test"; what is not a name is skipped. */
export function testNameNotices(names: readonly unknown[]): TestNameNotice[] {
  const found = new Map<string, TestNameNotice>();
  for (const name of names) {
    if (typeof name !== "string" || !TEST_WORD.test(name) || found.has(name)) continue;
    found.set(name, {
      code: "test_name",
      name: cap(name, MAX_REASON_CHARS),
      message:
        `The name "${cap(name, MAX_REASON_CHARS)}" has the word "test" in it. If it is a real name, nothing ` +
        "needs to change: ask again as it is. If it is a part made for testing, rename it, or clean up " +
        "(delete it) when the test is done; test the new version of the real workflow instead of a copy.",
    });
  }
  return [...found.values()];
}

/**
 * The answer with `notices` beside it when any of the names has the word "test"; else the answer as it was.
 * An answer that has a `notices` of its own keeps it: a list gets ours after it, anything else
 * keeps its field and ours goes under `testNameNotices`.
 */
export function withTestNameNotices(answer: unknown, names: readonly unknown[]): unknown {
  const notices = testNameNotices(names);
  if (notices.length === 0) return answer;
  const base =
    answer !== null && typeof answer === "object" && !Array.isArray(answer)
      ? (answer as Record<string, unknown>)
      : { result: answer };
  // A `notices` the platform already put there is not ours to overwrite.
  if (!("notices" in base)) return { ...base, notices };
  if (Array.isArray(base.notices)) return { ...base, notices: [...base.notices, ...notices] };
  return { ...base, testNameNotices: notices };
}

/** The name a write answered with, else the one it was sent. */
export function nameOfWrite(answer: unknown, sent: Record<string, unknown> | undefined): unknown {
  return (answer as { name?: unknown } | null)?.name ?? sent?.name;
}

/**
 * The names of the entries a bulk got through. Flow's answer to a bulk has no
 * names: a success carries the id of the approval it made (a failure carries
 * the entity id), so the name is read from that approval, once per success and
 * never as a whole workflow document. A name that cannot be read is no notice,
 * never a failed request: the request has gone through by now.
 */
export async function namesOfBulk(client: AxonityClient, answer: unknown): Promise<unknown[]> {
  const results = (answer as { results?: unknown } | null)?.results;
  if (!Array.isArray(results)) return [];
  const approvalIds = results.flatMap((r: { id?: unknown; success?: unknown }) =>
    r?.success === true && typeof r.id === "string" ? [r.id] : [],
  );
  const names: unknown[] = [];
  for (let i = 0; i < approvalIds.length; i += READ_GROUP) {
    names.push(
      ...(await Promise.all(
        approvalIds.slice(i, i + READ_GROUP).map(async (id) => {
          try {
            return (await client.get<{ entityName?: unknown }>(`/api/v1/publish-approvals/${seg(id)}`))?.entityName;
          } catch {
            return undefined;
          }
        }),
      )),
    );
  }
  return names;
}

/** The names a release request puts live: the workflow and each member that is not already live. */
export function namesOfRelease(answer: unknown): unknown[] {
  const release = answer as { workflowName?: unknown; members?: unknown } | null;
  const members = Array.isArray(release?.members) ? (release.members as { name?: unknown; state?: unknown }[]) : [];
  return [
    release?.workflowName,
    ...members.filter((m) => m?.state !== "unchanged" && m?.state !== "missing").map((m) => m?.name),
  ];
}

/** The sentence the tools that answer with `notices` carry. Says what the answer holds, not who may ask. */
export const NOTICES_NOTE =
  "\n\nWhen the name has the word \"test\" in it, the answer carries `notices`: the name and what to do " +
  "(rename it or clean up). It is a notice, not a validation warning, and holds nothing back.";
