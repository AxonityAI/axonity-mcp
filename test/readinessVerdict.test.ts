import { readFileSync } from "node:fs";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it, vi } from "vitest";

import type { AxonityClient } from "../src/client.js";
import { AxonityApiError, errorForStatus } from "../src/errors.js";
import { followBackendContract } from "../src/contract.js";
import { buildServer, registerAll } from "../src/index.js";
import { withReadinessVerdict } from "../src/tools/readiness.js";
import { MAX_REASON_CHARS, MAX_VALIDATION_ISSUES } from "../src/tools/workflowMutations.js";

/**
 * axonity-mcp#167, round 3: after a write the answer carries what publishing
 * the object would meet — the verdict of Flow's read route
 * `GET /api/v1/publish-approvals/readiness?entityType=&entityId=` (axonity-flow
 * #3431) — and a warning on any object holds the publish request back.
 *
 * Driven through the real server (the SDK's own client, an in-memory
 * transport), so the input layer (#172) and the answer limit (#171) are in
 * front of every tool, as they are for an agent.
 */

const ID = "5b0f6f0e-3a43-4d1e-9a7e-0c6a1f6a9c11";
const OTHER = "5b0f6f0e-9999-4d1e-9a7e-0c6a1f6a9c22";
const ROUTE = "/api/v1/publish-approvals/readiness";
const RELEASE_ROUTE = "/api/v1/publish-approvals/release/readiness";

// The shape Flow answers (PublishReadiness + PublishBlocker): camelCase, a
// blocker with code, message, severity and the ids it is about.
const BLOCKER = {
  code: "missing_name",
  message: "The agent has no name.",
  severity: "error",
  entityType: "agent",
  entityId: ID,
};
const WARNING = {
  code: "credential_advice",
  message: "The credential is shared with other tools.",
  severity: "warning",
  entityType: "tool",
  entityId: ID,
};
const verdict = (entityType: string, over: Record<string, unknown> = {}) => ({
  entityType,
  entityId: ID,
  name: "Thing",
  ready: false,
  blockers: [BLOCKER],
  warnings: [WARNING],
  ...over,
});

type Query = Record<string, unknown> | undefined;

// What Flow's validation handler answers (main.py, request_validation_handler):
// the envelope with `detail` as a list of loc/msg/type, built as the client builds it.
const refusal = (loc: string[], msg: string, type: string) =>
  errorForStatus(422, {
    error: "validation_error",
    code: "validation_error",
    retryable: false,
    message: "Request validation failed",
    detail: [{ loc, msg, type }],
  });
// A Flow from before the route reads `readiness` as the uuid of `GET /publish-approvals/{approval_id}`.
const OLDER_FLOW = refusal(["path", "approval_id"], "Input should be a valid UUID, invalid character", "uuid_parsing");
// The route itself refusing its input, on a Flow that has it.
function realRefusal(field: "entityId" | "entityType") {
  return refusal(["query", field], field === "entityId" ? "Input should be a valid UUID" : "Input should be a valid enum", "uuid_parsing");
}

// What `GET /publish-approvals/release/readiness` answers (ReleaseReadiness + ReleaseMemberItem, axonity-flow#3444).
const member = (over: Record<string, unknown> = {}) => ({
  entityType: "agent",
  entityId: ID,
  name: "Intake agent",
  reason: "runs in the workflow",
  state: "changed",
  changedFields: ["persona"],
  ready: true,
  blockers: [],
  warnings: [],
  liveVersion: 1,
  draftVersion: 2,
  ...over,
});
const releaseAnswer = (members: unknown[], over: Record<string, unknown> = {}) => ({
  workflowId: ID,
  name: "Intake",
  ready: true,
  blockers: [],
  members,
  changedCount: members.length,
  totalCount: members.length,
  computedAt: "2026-12-16T10:00:00Z",
  ...over,
});

async function connected(
  readiness: (query: Query) => unknown = (q) => verdict(String(q?.entityType)),
  release: (query: Query) => unknown = () => releaseAnswer([member()]),
) {
  const get = vi.fn(async (path: string, query?: Query) => {
    if (path === ROUTE) return readiness(query);
    if (path === RELEASE_ROUTE) return release(query);
    return {};
  });
  const post = vi.fn(async (path: string) =>
    path.endsWith("/validate") ? { catalogChecked: true, launchable: true, issues: [] } : { id: ID, version: 1 },
  );
  const write = vi.fn(async () => ({ id: ID, version: 2 }));
  const backend = { get, post, put: write, patch: write, del: vi.fn(async () => ({})) };
  const server = buildServer(backend as unknown as AxonityClient);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: "probe", version: "0.0.0" });
  await client.connect(clientSide);
  return { client, get, post };
}

interface Answer {
  isError?: boolean;
  content: { type: string; text?: string }[];
}
async function call(client: Client, name: string, args: Record<string, unknown>) {
  const result = (await client.callTool({ name, arguments: args })) as Answer;
  // The first block is the tool's own answer; the layers may add a block after it.
  return { result, text: result.content[0]?.text ?? "" };
}
const body = (text: string) => JSON.parse(text) as Record<string, unknown>;
const readinessCalls = (get: ReturnType<typeof vi.fn>) => get.mock.calls.filter((c) => c[0] === ROUTE);

const WRITES: [string, string, Record<string, unknown>][] = [
  ["create_agent", "agent", { fields: { name: "A" } }],
  ["create_tool", "tool", { fields: { name: "T", type: "function" } }],
  ["create_skill", "skill", { fields: { name: "S" } }],
  ["create_data_table", "data_table", { fields: { name: "D" } }],
  ["create_measure", "measure", { fields: { name: "M" } }],
  ["create_query", "query", { fields: { name: "Q" } }],
  ["create_connector", "tool", { fields: { name: "C" } }],
  ["create_toolbox", "toolbox", { name: "Box", description: "What it is for" }],
  ["update_agent", "agent", { id: ID, expectedVersion: 1, fields: { name: "A" } }],
  ["update_tool", "tool", { id: ID, expectedVersion: 1, fields: { name: "T" } }],
  ["update_connector", "tool", { id: ID, expectedVersion: 1, fields: { name: "C" } }],
  ["update_toolbox", "toolbox", { toolboxId: ID, expectedVersion: 1, name: "Box" }],
  ["create_agent_persona", "agent", { agentId: ID, expectedVersion: 1, persona: "I help." }],
];

describe("167-AC5 a write answers with what publishing the object would meet", () => {
  it.each(WRITES)("%s asks the read route for a %s and puts the verdict in `readiness`", async (tool, kind, args) => {
    const { client, get } = await connected();
    const { result, text } = await call(client, tool, args);
    expect(result.isError).toBeUndefined();
    // The HTTP method, path and parameter names of Flow's route — nothing else.
    expect(readinessCalls(get)).toEqual([[ROUTE, { entityType: kind, entityId: ID }]]);
    const readiness = body(text).readiness as Record<string, unknown>;
    expect(readiness.checked).toBe(true);
    expect(readiness.ready).toBe(false);
    // Verbatim: code, message, severity and ids exactly as Flow answered.
    expect(readiness.blockers).toEqual([BLOCKER]);
    expect(readiness.warnings).toEqual([WARNING]);
    expect(readiness.blockerCount).toBe(1);
    expect(readiness.warningCount).toBe(1);
  });

  it("keeps the write's own answer next to `readiness`", async () => {
    const { client } = await connected();
    const { text } = await call(client, "create_agent", { fields: { name: "A" } });
    expect(body(text)).toMatchObject({ id: ID, version: 1 });
  });

  it("an object without problems says ready with both lists empty", async () => {
    const { client } = await connected((q) => verdict(String(q?.entityType), { ready: true, blockers: [], warnings: [] }));
    const { text } = await call(client, "update_agent", { id: ID, expectedVersion: 1, fields: { name: "A" } });
    expect(body(text).readiness).toMatchObject({ checked: true, ready: true, blockers: [], warnings: [] });
  });

  it("reads the object the write named, not another", async () => {
    const { client, get } = await connected();
    await call(client, "update_agent", { id: OTHER, expectedVersion: 1, fields: {} });
    expect(readinessCalls(get)[0][1]).toEqual({ entityType: "agent", entityId: OTHER });
  });

  it("a workflow keeps its `validation` and gets no second verdict", async () => {
    const { client, get, post } = await connected();
    const { text } = await call(client, "create_workflow", { fields: { name: "W" } });
    expect(body(text).validation).toBeDefined();
    expect(body(text).readiness).toBeUndefined();
    expect(readinessCalls(get)).toEqual([]);
    expect(post).toHaveBeenCalledWith(`/api/v1/workflows/${ID}/validate`);
  });

  it("caps long lists, says how many were cut, and keeps the totals", async () => {
    const many = Array.from({ length: MAX_VALIDATION_ISSUES + 4 }, (_, i) => ({ ...BLOCKER, code: `b${i}` }));
    const { client } = await connected((q) => verdict(String(q?.entityType), { blockers: many }));
    const { text } = await call(client, "create_agent", { fields: { name: "A" } });
    const readiness = body(text).readiness as Record<string, unknown>;
    expect((readiness.blockers as unknown[]).length).toBe(MAX_VALIDATION_ISSUES);
    expect(readiness.blockerCount).toBe(MAX_VALIDATION_ISSUES + 4);
    expect(readiness.blockersTruncated).toBe(4);
  });

  it("cuts a very long message of one entry, and says how much", async () => {
    const long = { ...BLOCKER, message: "x".repeat(MAX_REASON_CHARS + 50) };
    const { client } = await connected((q) => verdict(String(q?.entityType), { blockers: [long] }));
    const { text } = await call(client, "create_agent", { fields: { name: "A" } });
    const blocker = ((body(text).readiness as Record<string, unknown>).blockers as { message: string; code: string }[])[0];
    expect(blocker.code).toBe("missing_name");
    expect(blocker.message).toContain("[truncated 50 of");
    expect(blocker.message.length).toBeLessThan(MAX_REASON_CHARS + 100);
  });

  it("a restore of any publishable kind answers with `readiness`, a workflow's with `validation`", async () => {
    const { client, get } = await connected();
    const restored = await call(client, "restore_agent_version", { id: ID, versionId: OTHER, expectedVersion: 2 });
    expect(readinessCalls(get)).toEqual([[ROUTE, { entityType: "agent", entityId: ID }]]);
    expect(body(restored.text).readiness).toMatchObject({ checked: true, blockers: [BLOCKER], warnings: [WARNING] });

    const workflow = await call(client, "restore_workflow_version", { id: ID, versionId: OTHER, expectedVersion: 2 });
    expect(body(workflow.text).validation).toBeDefined();
    expect(body(workflow.text).readiness).toBeUndefined();
    expect(readinessCalls(get)).toHaveLength(1);
  });

  it.each([
    ["update_company", { expectedVersion: 1, document: { mission: "m" } }],
    ["apply_company_mutation", { type: "add_stage", payload: { name: "Intake" }, expectedVersion: 1 }],
    ["restore_company_version", { versionId: OTHER, expectedVersion: 1 }],
  ])("%s answers with the company's `readiness`, asked without an id", async (tool, args) => {
    const { client, get } = await connected();
    const { result, text } = await call(client, tool, args);
    expect(result.isError).toBeUndefined();
    expect(readinessCalls(get)).toEqual([[ROUTE, { entityType: "company" }]]);
    expect(body(text)).toMatchObject({ id: ID, readiness: { checked: true, blockers: [BLOCKER], warnings: [WARNING] } });
  });

  it("the restore and company writes say `readiness` comes", async () => {
    const { client } = await connected();
    const tools = (await client.listTools()).tools;
    for (const name of ["restore_agent_version", "restore_data_table_version", "update_company", "apply_company_mutation", "restore_company_version"]) {
      expect(tools.find((t) => t.name === name)?.description, name).toContain("`readiness`");
    }
    expect(tools.find((t) => t.name === "restore_workflow_version")?.description).not.toContain("`readiness`");
  });

  it("the verdict is the platform's: it takes the place of a `readiness` key the answer already had", async () => {
    const answer = await withReadinessVerdict(
      { get: async () => verdict("agent") } as unknown as AxonityClient,
      "agent",
      ID,
      { id: ID, readiness: "old" },
    );
    expect((answer as { readiness: { checked: boolean } }).readiness.checked).toBe(true);
  });

  it.each([
    ["a time-out", new AxonityApiError("The Axonity API did not answer within 30 s", 0)],
    ["a 500", errorForStatus(500, { message: "boom" })],
    ["a 404 (the route, or an object that may not be read)", errorForStatus(404, { code: "not_found", message: "Not Found" })],
    ["a real 422 of the route (input refused)", realRefusal("entityId")],
  ])("%s does not fail the write", async (_name, failure) => {
    const { client } = await connected(() => {
      throw failure;
    });
    const { result, text } = await call(client, "update_agent", { id: ID, expectedVersion: 1, fields: { name: "A" } });
    expect(result.isError).toBeUndefined();
    const readiness = body(text).readiness as Record<string, unknown>;
    expect(readiness.checked).toBe(false);
    expect(String(readiness.note)).toMatch(/Do not retry the write/);
  });

  it("a read that fails does not fail the write, and says there is no verdict", async () => {
    const { client } = await connected(() => {
      throw new Error("readiness is down");
    });
    const { result, text } = await call(client, "create_agent", { fields: { name: "A" } });
    expect(result.isError).toBeUndefined();
    const readiness = body(text).readiness as Record<string, unknown>;
    expect(readiness.checked).toBe(false);
    expect(String(readiness.unavailable)).toContain("readiness is down");
    expect(String(readiness.note)).toMatch(/Do not retry the write/);
  });

  it("the write's descriptions say `readiness` comes", async () => {
    const { client } = await connected();
    const tools = (await client.listTools()).tools;
    for (const [name] of WRITES) {
      expect(tools.find((t) => t.name === name)?.description, name).toContain("`readiness`");
    }
  });
});

describe("167-AC6 a warning on any object holds the publish request back", () => {
  it("request_publish_tool refuses while the object warns and posts nothing", async () => {
    const { client, post, get } = await connected((q) => verdict(String(q?.entityType), { blockers: [] }));
    const { result, text } = await call(client, "request_publish_tool", { id: ID });
    expect(result.isError).toBe(true);
    expect(text).toContain("credential_advice");
    expect(readinessCalls(get)).toEqual([[ROUTE, { entityType: "tool", entityId: ID }]]);
    expect(post.mock.calls.map((c) => c[0])).not.toContain("/api/v1/publish-approvals");
  });

  it("an error alone is Flow's to refuse: the request is sent", async () => {
    const { client, post } = await connected((q) => verdict(String(q?.entityType), { warnings: [] }));
    const { result } = await call(client, "request_publish_agent", { id: ID });
    expect(result.isError).toBeUndefined();
    expect(post).toHaveBeenCalledWith("/api/v1/publish-approvals", { entityType: "agent", entityId: ID });
  });

  it("an object without a warning is sent", async () => {
    const { client, post } = await connected((q) =>
      verdict(String(q?.entityType), { ready: true, blockers: [], warnings: [] }),
    );
    await call(client, "request_publish_data_table", { id: ID, changeSummary: "why" });
    expect(post).toHaveBeenCalledWith("/api/v1/publish-approvals", {
      entityType: "data_table",
      entityId: ID,
      changeSummary: "why",
    });
  });

  it("a deploy without the route does not stop the request", async () => {
    const { client, post } = await connected(() => {
      throw new AxonityApiError("Not Found", 404);
    });
    const { result } = await call(client, "request_publish_agent", { id: ID });
    expect(result.isError).toBeUndefined();
    expect(post).toHaveBeenCalledWith("/api/v1/publish-approvals", { entityType: "agent", entityId: ID });
  });

  it("any other failure of the read stops the request", async () => {
    const { client, post } = await connected(() => {
      throw new AxonityApiError("boom", 500);
    });
    const { result } = await call(client, "request_publish_agent", { id: ID });
    expect(result.isError).toBe(true);
    expect(post.mock.calls.map((c) => c[0])).not.toContain("/api/v1/publish-approvals");
  });

  it("request_publish_bulk refuses the whole bulk for one warned entry", async () => {
    const { client, post, get } = await connected((q) =>
      q?.entityId === OTHER ? verdict("tool", { blockers: [] }) : verdict("agent", { ready: true, blockers: [], warnings: [] }),
    );
    const { result, text } = await call(client, "request_publish_bulk", {
      requests: [
        { entityType: "agent", entityId: ID },
        { entityType: "tool", entityId: OTHER },
      ],
    });
    expect(result.isError).toBe(true);
    expect(text).toContain("credential_advice");
    expect(readinessCalls(get).map((c) => c[1])).toEqual([
      { entityType: "agent", entityId: ID },
      { entityType: "tool", entityId: OTHER },
    ]);
    expect(post.mock.calls.map((c) => c[0])).not.toContain("/api/v1/publish-approvals/bulk");
  });

  it("the company has no id: the route is asked without one", async () => {
    const { client, get } = await connected((q) => verdict(String(q?.entityType), { ready: true, blockers: [], warnings: [] }));
    await call(client, "request_publish_bulk", { requests: [{ entityType: "company" }] });
    expect(readinessCalls(get)[0][1]).toEqual({ entityType: "company" });
  });

  it("the old word `flow` is asked as `method`", async () => {
    const { client, get } = await connected((q) => verdict(String(q?.entityType), { ready: true, blockers: [], warnings: [] }));
    await call(client, "request_publish_bulk", { requests: [{ entityType: "flow", entityId: ID }] });
    expect(readinessCalls(get)[0][1]).toEqual({ entityType: "method", entityId: ID });
  });

  it("request_publish_workflow still gates on the workflow's validation, not on readiness", async () => {
    const { client, get } = await connected();
    await call(client, "request_publish_workflow", { id: ID });
    expect(readinessCalls(get)).toEqual([]);
  });

  it("a Flow from before the route (its 422 on `approval_id`) does not stop the request", async () => {
    const { client, post } = await connected(() => {
      throw OLDER_FLOW;
    });
    const { result } = await call(client, "request_publish_agent", { id: ID });
    expect(result.isError).toBeUndefined();
    expect(post).toHaveBeenCalledWith("/api/v1/publish-approvals", { entityType: "agent", entityId: ID });
  });

  it("a Flow from before the route says there is no verdict after a write, and the write stands", async () => {
    const { client } = await connected(() => {
      throw OLDER_FLOW;
    });
    const { result, text } = await call(client, "update_agent", { id: ID, expectedVersion: 1, fields: { name: "A" } });
    expect(result.isError).toBeUndefined();
    const readiness = body(text).readiness as Record<string, unknown>;
    expect(readiness.checked).toBe(false);
    expect(String(readiness.unavailable)).toMatch(/no readiness route/);
  });

  it("a real 422 of the route itself (the input refused) stops the request and says what", async () => {
    const { client, post } = await connected(() => {
      throw realRefusal("entityId");
    });
    const { result, text } = await call(client, "request_publish_agent", { id: ID });
    expect(result.isError).toBe(true);
    expect(text).toContain("could not be checked");
    expect(text).toContain(`agent ${ID}`);
    expect(text).toContain("Nothing was requested");
    expect(post.mock.calls.map((c) => c[0])).not.toContain("/api/v1/publish-approvals");
  });

  it("a time-out of the read stops the request and says that asking again is safe", async () => {
    const { client, post } = await connected(() => {
      throw new AxonityApiError("The Axonity API did not answer within 30 s", 0);
    });
    const { result, text } = await call(client, "request_publish_tool", { id: ID });
    expect(result.isError).toBe(true);
    expect(text).toContain("did not answer within 30 s");
    expect(text).toContain("asking again is safe");
    expect(post.mock.calls.map((c) => c[0])).not.toContain("/api/v1/publish-approvals");
  });

  it("request_publish_company refuses while the company warns, and posts nothing", async () => {
    const { client, post, get } = await connected((q) => verdict(String(q?.entityType), { blockers: [] }));
    const { result, text } = await call(client, "request_publish_company", { changeSummary: "why" });
    expect(result.isError).toBe(true);
    expect(text).toContain("credential_advice");
    expect(readinessCalls(get)).toEqual([[ROUTE, { entityType: "company" }]]);
    expect(post.mock.calls.map((c) => c[0])).not.toContain("/api/v1/publish-approvals");
  });

  it("request_publish_company is sent when the company has no warning, without an id", async () => {
    const { client, post } = await connected((q) =>
      verdict(String(q?.entityType), { ready: true, blockers: [], warnings: [] }),
    );
    const { result } = await call(client, "request_publish_company", { changeSummary: "why" });
    expect(result.isError).toBeUndefined();
    expect(post).toHaveBeenCalledWith("/api/v1/publish-approvals", { entityType: "company", changeSummary: "why" });
  });

  it("request_publish_company on a Flow from before the route is sent", async () => {
    const { client, post } = await connected(() => {
      throw OLDER_FLOW;
    });
    await call(client, "request_publish_company", {});
    expect(post).toHaveBeenCalledWith("/api/v1/publish-approvals", { entityType: "company" });
  });

  it("a bulk names every warned entry and every entry it could not check, and sends nothing", async () => {
    const THIRD = "5b0f6f0e-7777-4d1e-9a7e-0c6a1f6a9c33";
    const { client, post } = await connected((q) => {
      if (q?.entityId === THIRD) throw new AxonityApiError("The Axonity API did not answer within 30 s", 0);
      if (q?.entityType === "tool") return verdict("tool", { blockers: [] });
      if (q?.entityId === undefined) throw realRefusal("entityId");
      return verdict("agent", { ready: true, blockers: [], warnings: [] });
    });
    const { result, text } = await call(client, "request_publish_bulk", {
      requests: [
        { entityType: "agent", entityId: ID },
        { entityType: "tool", entityId: OTHER },
        { entityType: "agent" },
        { entityType: "data_table", entityId: THIRD },
      ],
    });
    expect(result.isError).toBe(true);
    expect(text).toContain(`tool ${OTHER}: credential_advice`);
    expect(text).toContain("- agent: its readiness could not be checked");
    expect(text).toContain(`data_table ${THIRD}: its readiness could not be checked`);
    expect(text).not.toContain(`agent ${ID}`);
    expect(post.mock.calls.map((c) => c[0])).not.toContain("/api/v1/publish-approvals/bulk");
  });

  it("a bulk of many entries is read in groups, in order, and sent whole when clean", async () => {
    const ids = Array.from({ length: 23 }, (_, i) => `5b0f6f0e-${String(i).padStart(4, "0")}-4d1e-9a7e-0c6a1f6a9c11`);
    const { client, post, get } = await connected((q) =>
      verdict(String(q?.entityType), { ready: true, blockers: [], warnings: [] }),
    );
    const requests = ids.map((entityId) => ({ entityType: "agent", entityId }));
    const { result } = await call(client, "request_publish_bulk", { requests });
    expect(result.isError).toBeUndefined();
    expect(readinessCalls(get).map((c) => (c[1] as { entityId: string }).entityId)).toEqual(ids);
    expect(post).toHaveBeenCalledWith("/api/v1/publish-approvals/bulk", { requests });
  });

  it("the bulk's and the company's descriptions say what a warning does", async () => {
    const { client } = await connected();
    const tools = (await client.listTools()).tools;
    expect(tools.find((t) => t.name === "request_publish_bulk")?.description).toMatch(/COVERS THE WHOLE BULK/);
    expect(tools.find((t) => t.name === "request_publish_company")?.description).toMatch(/WARNING in its readiness/);
  });

  it("the descriptions say a warning holds the request back", async () => {
    const { client } = await connected();
    const tools = (await client.listTools()).tools;
    for (const name of ["request_publish_tool", "request_publish_agent", "request_publish_data_table"]) {
      expect(tools.find((t) => t.name === name)?.description, name).toMatch(/warning/i);
    }
  });
});

describe("167-AC7 the readiness route is optional for the tools that read it", () => {
  const snapshot = JSON.parse(
    readFileSync(new URL("./fixtures/backend-contract.snapshot.json", import.meta.url), "utf8"),
  ) as { routes: string[]; routeShapes: Record<string, string> };
  const without = (name: string) => !name.endsWith("/publish-approvals/readiness");
  const follow = (contract: object) =>
    followBackendContract(
      { get: async () => contract } as unknown as AxonityClient,
      (server, client) => registerAll(server as never, client),
      { apiUrl: "https://backend-contract.fixture", log: () => {} },
    );

  it("the pinned contract has the route, with its form", () => {
    expect(snapshot.routes).toContain("GET /api/v1/publish-approvals/readiness");
    expect(snapshot.routeShapes["GET /api/v1/publish-approvals/readiness"]).toMatch(/^[0-9a-f]{12}$/);
  });

  it("a deploy without the route does not switch off a create or an update", async () => {
    const older = {
      ...snapshot,
      routes: snapshot.routes.filter(without),
      routeShapes: Object.fromEntries(Object.entries(snapshot.routeShapes).filter(([route]) => without(route))),
    };
    const plan = await follow(older);
    expect([...plan.hidden.keys()]).toEqual([]);
  });

  it("a deploy without the route says there is no verdict, and the write stands", async () => {
    const { client, post } = await connected(() => {
      throw new AxonityApiError("Not Found", 404);
    });
    const { result, text } = await call(client, "create_agent", { fields: { name: "A" } });
    expect(result.isError).toBeUndefined();
    expect(post).toHaveBeenCalledTimes(1);
    expect(body(text).readiness).toMatchObject({ checked: false });
  });
});

describe("184 a release is held back for a warning on a member", () => {
  const releaseCalls = (get: ReturnType<typeof vi.fn>) => get.mock.calls.filter((c) => c[0] === RELEASE_ROUTE);
  const releasePosts = (post: ReturnType<typeof vi.fn>) =>
    post.mock.calls.filter((c) => c[0] === "/api/v1/publish-approvals/release");
  const WARNED = member({
    entityType: "tool",
    entityId: OTHER,
    name: "Mail tool",
    warnings: [{ ...WARNING, entityType: "tool", entityId: OTHER }],
  });
  // The older Flow reads `release/readiness` as the id of `GET /release/{release_id}`.
  const OLDER_RELEASE = refusal(["path", "release_id"], "Input should be a valid UUID, invalid character", "uuid_parsing");
  const realReleaseRefusal = refusal(["query", "workflowId"], "Input should be a valid UUID", "uuid_parsing");

  it("184-AC1 a warning on a member refuses, names the member and its warnings, and posts nothing", async () => {
    const { client, post, get } = await connected(undefined, () => releaseAnswer([member(), WARNED]));
    const { result, text } = await call(client, "request_publish_release", { workflowId: ID });
    expect(result.isError).toBe(true);
    expect(releaseCalls(get)).toEqual([[RELEASE_ROUTE, { workflowId: ID }]]);
    expect(text).toContain(`tool ${OTHER}`);
    expect(text).toContain("Mail tool");
    expect(text).toContain("credential_advice");
    expect(text).toContain("The credential is shared with other tools.");
    expect(text).not.toContain("Intake agent");
    expect(text).toContain("nothing was requested");
    expect(releasePosts(post)).toEqual([]);
  });

  it("184-AC1 every member with a warning is named, however many warnings it has", async () => {
    const two = member({
      name: "Second",
      warnings: [WARNING, { ...WARNING, code: "second_advice", message: "Another point." }],
    });
    const { client, post } = await connected(undefined, () => releaseAnswer([WARNED, two]));
    const { text } = await call(client, "request_publish_release", { workflowId: ID });
    for (const wanted of ["Mail tool", "Second", "credential_advice", "second_advice", "Another point."]) {
      expect(text).toContain(wanted);
    }
    expect(releasePosts(post)).toEqual([]);
  });

  it("184-AC1 a member with only errors does not hold the request back: errors stay Flow's to refuse", async () => {
    const failing = member({ ready: false, blockers: [{ ...BLOCKER, severity: "error" }] });
    const { client, post } = await connected(undefined, () => releaseAnswer([failing], { ready: false }));
    const { result } = await call(client, "request_publish_release", { workflowId: ID, changeSummary: "why" });
    expect(result.isError).toBeUndefined();
    expect(post).toHaveBeenCalledWith("/api/v1/publish-approvals/release", { workflowId: ID, changeSummary: "why" });
  });

  it("184-AC1 a release without a warning is sent after the route was read", async () => {
    const { client, post, get } = await connected();
    const { result } = await call(client, "request_publish_release", { workflowId: ID });
    expect(result.isError).toBeUndefined();
    expect(post).toHaveBeenCalledWith("/api/v1/publish-approvals/release", { workflowId: ID });
    expect(releaseCalls(get)).toEqual([[RELEASE_ROUTE, { workflowId: ID }]]);
  });

  it("184-AC1 a warning on the workflow itself holds the request back: release/readiness reports it, as for any member", async () => {
    const workflow = member({
      entityType: "workflow",
      name: "Intake",
      warnings: [{ code: "some_warning", message: "The workflow warns.", severity: "warning" }],
    });
    const { client, post } = await connected(undefined, () => releaseAnswer([workflow]));
    const { result, text } = await call(client, "request_publish_release", { workflowId: ID });
    expect(result.isError).toBe(true);
    expect(text).toContain(`workflow ${ID}`);
    expect(text).toContain("some_warning");
    expect(releasePosts(post)).toEqual([]);
  });

  it("184-AC1 the description says what a warning on a member does, and no longer says it does not hold", async () => {
    const { client } = await connected();
    const description = (await client.listTools()).tools.find((t) => t.name === "request_publish_release")?.description;
    expect(description).toMatch(/A WARNING ON A MEMBER HOLDS A RELEASE BACK/);
    expect(description).not.toMatch(/DOES NOT HOLD|cannot read the members/);
    // It says what the tool does, not who may call it or what a token may do.
    expect(description).not.toMatch(/token|administrator|permission/i);
  });

  it.each([
    ["404", errorForStatus(404, { detail: "Not Found" })],
    ["405", errorForStatus(405, { detail: "Method Not Allowed" })],
    ["a 422 on release_id (an older Flow)", OLDER_RELEASE],
  ])("184-AC2 %s counts as no route: the request is sent as before", async (_name, failure) => {
    const { client, post } = await connected(undefined, () => {
      throw failure;
    });
    const { result } = await call(client, "request_publish_release", { workflowId: ID });
    expect(result.isError).toBeUndefined();
    expect(post).toHaveBeenCalledWith("/api/v1/publish-approvals/release", { workflowId: ID });
  });

  it.each([
    ["a real 422 on workflowId", realReleaseRefusal],
    ["a 500", errorForStatus(500, { detail: "boom" })],
    ["a time-out", new AxonityApiError("The Axonity API did not answer within 30 s", 0)],
  ])("184-AC2 %s stops the request, with the reason, and says nothing was requested", async (_name, failure) => {
    const { client, post } = await connected(undefined, () => {
      throw failure;
    });
    const { result, text } = await call(client, "request_publish_release", { workflowId: ID });
    expect(result.isError).toBe(true);
    expect(text).toContain(failure instanceof Error ? failure.message : "");
    expect(text).toContain("Nothing was requested, so asking again is safe");
    expect(releasePosts(post)).toEqual([]);
  });

  it("184-AC2 an answer without members is not read as no warning: it refuses and requests nothing", async () => {
    const { client, post } = await connected(undefined, () => ({ workflowId: ID, ready: true }));
    const { result, text } = await call(client, "request_publish_release", { workflowId: ID });
    expect(result.isError).toBe(true);
    expect(text).toContain("Nothing was requested, so asking again is safe");
    expect(releasePosts(post)).toEqual([]);
  });
});

describe("184-AC2 the release route is optional for the tool that reads it", () => {
  const snapshot = JSON.parse(
    readFileSync(new URL("./fixtures/backend-contract.snapshot.json", import.meta.url), "utf8"),
  ) as { routes: string[]; routeShapes: Record<string, string> };
  const ROUTE_NAME = "GET /api/v1/publish-approvals/release/readiness";
  const follow = (contract: object) =>
    followBackendContract(
      { get: async () => contract } as unknown as AxonityClient,
      (server, client) => registerAll(server as never, client),
      { apiUrl: "https://backend-contract.fixture", log: () => {} },
    );

  it("the pinned contract has the route, with its form and the class of a read", () => {
    expect(snapshot.routes).toContain(ROUTE_NAME);
    expect(snapshot.routeShapes[ROUTE_NAME]).toMatch(/^[0-9a-f]{12}$/);
  });

  it("an older Flow without the route does not switch off request_publish_release", async () => {
    const older = {
      ...snapshot,
      routes: snapshot.routes.filter((r) => r !== ROUTE_NAME),
      routeShapes: Object.fromEntries(Object.entries(snapshot.routeShapes).filter(([r]) => r !== ROUTE_NAME)),
    };
    const outcome = await follow(older);
    expect([...outcome.hidden.keys()]).not.toContain("request_publish_release");
  });

  it("a Flow whose route has another form does not switch it off either", async () => {
    const other = { ...snapshot, routeShapes: { ...snapshot.routeShapes, [ROUTE_NAME]: "000000000000" } };
    const outcome = await follow(other);
    expect([...outcome.hidden.keys()]).not.toContain("request_publish_release");
  });
});
