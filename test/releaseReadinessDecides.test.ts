import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it, vi } from "vitest";

import type { AxonityClient } from "../src/client.js";
import { AxonityApiError } from "../src/errors.js";
import { buildServer } from "../src/index.js";

/**
 * axonity-flow#3672: in a release, `release/readiness` decides.
 *
 * The standalone validation of the workflow (`POST /workflows/{id}/validate`)
 * has no release mode: it weighs a tool of the same release on its PUBLISHED
 * version, so it warned `tool_input_field_unknown` about a field only the
 * draft of that tool knows, and `request_publish_release` refused before
 * `release/readiness` (which weighs the tool on its draft) was ever read. The
 * validation is now only the fallback for a Flow without that route.
 */

const WORKFLOW = "7f1a3df2-78c9-434a-8c52-cda6d91c8637";
const TOOL = "8ea872af-0000-4d1e-9a7e-0c6a1f6a9c22";
const AGENT = "a1a1a1a1-0000-4d1e-9a7e-0c6a1f6a9c33";
const RELEASE_READINESS = "/api/v1/publish-approvals/release/readiness";
const RELEASE = "/api/v1/publish-approvals/release";
const VALIDATE = `/api/v1/workflows/${WORKFLOW}/validate`;

const FIELD_UNKNOWN = {
  code: "tool_input_field_unknown",
  message: 'Step "Overzicht en briefjes": the tool has no input field "tegels"',
  severity: "warning",
  stepIds: ["overzicht"],
};
const AGENT_CHANGED = {
  code: "agent_has_unpublished_changes",
  message: 'Step "Schrijven": the agent has unpublished changes',
  severity: "warning",
  stepIds: ["write"],
};

const member = (entityType: string, entityId: string, name: string, warnings: unknown[] = []) => ({
  entityType, entityId, name, ready: true, blockers: [], warnings,
});

interface Flow {
  /** What `release/readiness` answers; a function that throws is a route that is not there. */
  readiness: () => unknown;
  /** What the standalone validation of the workflow answers. */
  issues?: unknown[];
  /** The stored workflow, read for the fallback's exception. */
  document?: unknown;
}

async function connected({ readiness, issues = [], document = { steps: { all: [] } } }: Flow) {
  const get = vi.fn(async (path: string) => {
    if (path === RELEASE_READINESS) return readiness();
    if (path === `/api/v1/workflows/${WORKFLOW}`) return { document };
    return { ready: true, blockers: [], warnings: [] };
  });
  const post = vi.fn(async (path: string) => {
    if (path === VALIDATE) return { catalogChecked: true, launchable: true, issues };
    return { id: "release-1", status: "pending" };
  });
  const backend = { get, post, put: vi.fn(), patch: vi.fn(), del: vi.fn() };
  const server = buildServer(backend as unknown as AxonityClient);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: "probe", version: "0.0.0" });
  await client.connect(clientSide);
  return { client, backend };
}

async function ask(client: Client) {
  const result = (await client.callTool({
    name: "request_publish_release",
    arguments: { workflowId: WORKFLOW },
  })) as { isError?: boolean; content: { text?: string }[] };
  return { result, text: result.content[0]?.text ?? "" };
}

const posted = (backend: Awaited<ReturnType<typeof connected>>["backend"], path: string) =>
  backend.post.mock.calls.filter((c) => c[0] === path);

const answer = (...members: unknown[]) => ({ workflowId: WORKFLOW, ready: true, members });

describe("3672-AC1 release/readiness decides: a field only the draft of a tool of the release knows", () => {
  it("3672-AC1 the release is requested when release/readiness reports no warning, however the standalone validation weighs the tool", async () => {
    const { client, backend } = await connected({
      readiness: () => answer(member("workflow", WORKFLOW, "Schema-lezer"), member("tool", TOOL, "Tegels voorbereiden")),
      issues: [FIELD_UNKNOWN, FIELD_UNKNOWN, FIELD_UNKNOWN, FIELD_UNKNOWN, FIELD_UNKNOWN],
    });
    const { result, text } = await ask(client);
    expect(text).not.toContain("tool_input_field_unknown");
    expect(result.isError).toBeUndefined();
    expect(posted(backend, RELEASE)).toEqual([[RELEASE, { workflowId: WORKFLOW }]]);
  });

  it("3672-AC1 the standalone validation is not read while release/readiness answers", async () => {
    const { client, backend } = await connected({
      readiness: () => answer(member("workflow", WORKFLOW, "Schema-lezer")),
      issues: [FIELD_UNKNOWN],
    });
    await ask(client);
    expect(posted(backend, VALIDATE)).toEqual([]);
  });
});

describe("3672-AC2 a warning release/readiness reports for a member, the workflow included, refuses as before", () => {
  it("3672-AC2 a warning on the tool refuses, names the tool, and posts nothing", async () => {
    const { client, backend } = await connected({
      readiness: () =>
        answer(
          member("workflow", WORKFLOW, "Schema-lezer"),
          member("tool", TOOL, "Tegels voorbereiden", [FIELD_UNKNOWN]),
        ),
    });
    const { result, text } = await ask(client);
    expect(result.isError).toBe(true);
    expect(text).toContain(`tool ${TOOL}`);
    expect(text).toContain("tool_input_field_unknown");
    expect(posted(backend, RELEASE)).toEqual([]);
  });

  it("3672-AC2 a warning on the workflow itself refuses, names the workflow, and posts nothing", async () => {
    const { client, backend } = await connected({
      readiness: () => answer(member("workflow", WORKFLOW, "Schema-lezer", [FIELD_UNKNOWN])),
    });
    const { result, text } = await ask(client);
    expect(result.isError).toBe(true);
    expect(text).toContain(`workflow ${WORKFLOW}`);
    expect(text).toContain("tool_input_field_unknown");
    expect(posted(backend, RELEASE)).toEqual([]);
  });
});

describe("3672-AC1 a route that answers is never replaced by the standalone validation", () => {
  it("3672-AC1 a valid empty list of members: what readiness says holds, nothing is read from the standalone validation", async () => {
    const { client, backend } = await connected({ readiness: () => answer(), issues: [FIELD_UNKNOWN] });
    const { result } = await ask(client);
    expect(posted(backend, VALIDATE)).toEqual([]);
    expect(result.isError).toBeUndefined();
    expect(posted(backend, RELEASE)).toHaveLength(1);
  });

  it.each([
    ["members missing", { workflowId: WORKFLOW, ready: true }],
    ["members of the wrong type", { workflowId: WORKFLOW, ready: true, members: "bad-shape" }],
    ["members null", { workflowId: WORKFLOW, ready: true, members: null }],
    ["no object at all", null],
  ])("3672-AC1 an answer with %s refuses, says so, reads no standalone validation and requests nothing", async (_name, body) => {
    const { client, backend } = await connected({ readiness: () => body, issues: [FIELD_UNKNOWN] });
    const { result, text } = await ask(client);
    expect(result.isError).toBe(true);
    expect(text).toContain("could not be checked");
    expect(text).toContain("Nothing was requested");
    expect(posted(backend, VALIDATE)).toEqual([]);
    expect(posted(backend, RELEASE)).toEqual([]);
  });
});

describe("3672-AC3 a Flow without release/readiness: the standalone validation decides, as before", () => {
  const noRoute = () => {
    throw new AxonityApiError("Not Found", 404, { detail: "Not Found" });
  };

  it("3672-AC3 a warning of the standalone validation refuses and posts nothing", async () => {
    const { client, backend } = await connected({ readiness: noRoute, issues: [FIELD_UNKNOWN] });
    const { result, text } = await ask(client);
    expect(result.isError).toBe(true);
    expect(text).toContain("tool_input_field_unknown");
    expect(posted(backend, VALIDATE)).toHaveLength(1);
    expect(posted(backend, RELEASE)).toEqual([]);
  });

  it("3672-AC3 agent_has_unpublished_changes on a step with an agent owner is still let through", async () => {
    const { client, backend } = await connected({
      readiness: noRoute,
      issues: [AGENT_CHANGED],
      document: { steps: { all: [{ id: "write", contract: { owners: [{ type: "agent", id: AGENT }] } }] } },
    });
    const { result } = await ask(client);
    expect(result.isError).toBeUndefined();
    expect(posted(backend, RELEASE)).toHaveLength(1);
  });

  it("3672-AC3 the same warning on a step without an agent owner still refuses", async () => {
    const { client, backend } = await connected({
      readiness: noRoute,
      issues: [AGENT_CHANGED],
      document: { steps: { all: [{ id: "write", contract: { owners: [] } }] } },
    });
    const { result } = await ask(client);
    expect(result.isError).toBe(true);
    expect(posted(backend, RELEASE)).toEqual([]);
  });

  it("3672-AC3 an older Flow that reads release/readiness as a release id (422 on release_id) falls back too", async () => {
    const { client, backend } = await connected({
      readiness: () => {
        throw new AxonityApiError("Unprocessable", 422, {
          detail: [{ loc: ["path", "release_id"], msg: "Input should be a valid UUID", type: "uuid_parsing" }],
        });
      },
      issues: [FIELD_UNKNOWN],
    });
    const { result } = await ask(client);
    expect(result.isError).toBe(true);
    expect(posted(backend, VALIDATE)).toHaveLength(1);
    expect(posted(backend, RELEASE)).toEqual([]);
  });
});
