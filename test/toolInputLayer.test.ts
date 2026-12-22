import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { describe, expect, it, vi } from "vitest";

import type { AxonityClient } from "../src/client.js";
import { AxonityApiError } from "../src/errors.js";
import { SERVER_INFO, buildServer, registerAll } from "../src/index.js";

/**
 * #172 — the input layer inside the real MCP server: the SDK's own client, an
 * in-memory transport and a backend that records every request. What an agent
 * sends is what is tested; the SDK checks the arguments first, so this is the
 * only place that shows the layer sits in front of it.
 */

const FULL = "5b0f6f0e-3a43-4d1e-9a7e-0c6a1f6a9c11";
const OTHER = "5b0f6f0e-9999-4d1e-9a7e-0c6a1f6a9c22";
const RUN = "0e2c9a4f-1b6d-4c3e-8f50-7a9b1c2d3e4f";
const DIGEST = "0f1e2d3c4b5a69788796a5b4c3d2e1f0";

// The shapes Flow answers its lists with (the pinned snapshot): approvals under
// `approvals`, the other pages under `items`, the plain lists as an array.
const approvalsPage = (approvals: object[]) => ({ approvals, hasMore: false, nextCursor: null, total: approvals.length });
const page = (items: object[], nextCursor: string | null = null) => ({ items, nextCursor, pageSize: 200, hasMore: nextCursor !== null });
const release = (id: string, workflowName: string) => ({ id, workflowId: RUN, workflowName, status: "pending" });

type Query = Record<string, unknown> | undefined;
/** What the backend answers per path: a body, or a function of the query that answers (or throws). */
type Answers = Record<string, unknown | ((query: Query) => unknown)>;

async function connected(answers: Answers = {}) {
  const get = vi.fn(async (path: string, query?: Query) => {
    const answer = path in answers ? answers[path] : {};
    return typeof answer === "function" ? (answer as (query: Query) => unknown)(query) : answer;
  });
  const backend = {
    get,
    post: vi.fn(async () => ({})),
    put: vi.fn(async () => ({})),
    patch: vi.fn(async () => ({})),
    del: vi.fn(async () => ({})),
  };
  const server = buildServer(backend as unknown as AxonityClient);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: "probe", version: "0.0.0" });
  await client.connect(clientSide);
  return { client, backend, get };
}

interface Answer {
  isError?: boolean;
  content: { type: string; text?: string }[];
}

async function call(client: Client, name: string, args: Record<string, unknown>) {
  const result = (await client.callTool({ name, arguments: args })) as Answer;
  return { result, text: result.content.map((c) => c.text ?? "").join("\n") };
}

const askedPaths = (get: ReturnType<typeof vi.fn>) => get.mock.calls.map((c) => String(c[0]));

describe("172 the layer changes no schema", () => {
  it("172-AC3 every tool lists the same input schema with and without the layer", async () => {
    const { client } = await connected();
    const bare = new McpServer(SERVER_INFO);
    registerAll(bare, {} as AxonityClient);
    const [a, b] = InMemoryTransport.createLinkedPair();
    await bare.connect(b);
    const plain = new Client({ name: "plain", version: "0.0.0" });
    await plain.connect(a);

    const shape = async (c: Client) =>
      (await c.listTools()).tools.map((t) => ({ name: t.name, schema: t.inputSchema }));
    const unlayered = await shape(plain);
    // The answer limit (#171) adds one optional `cursor` to the reading tools; every other field is the tool's own.
    const own = new Map(unlayered.map((t) => [t.name, t.schema]));
    const layered = (await shape(client)).map(({ name, schema }) => {
      const properties = { ...(schema.properties ?? {}) };
      if (!(own.get(name)?.properties && "cursor" in own.get(name)!.properties!)) delete properties.cursor;
      const out = { ...schema, properties };
      // A tool without arguments now takes one, `cursor` (Jonathan: every reading tool gets it), so its schema is a closed object.
      if (Object.keys(own.get(name)?.properties ?? {}).length === 0) delete out.additionalProperties;
      return { name, schema: out };
    });
    // buildServer also registers the entry surface (prompts, resources), never tools.
    expect(layered).toEqual(unlayered.map(({ name, schema }) => ({ name, schema: { ...schema, properties: schema.properties ?? {} } })));
    expect(layered.length).toBeGreaterThan(400);
  });
});

describe("172-AC1 a short id that names one object is read as that object", () => {
  it("172-AC1 get_publish_release with 8 characters runs and says which release was meant", async () => {
    const { client, get } = await connected({
      "/api/v1/publish-approvals/release": page([release(FULL, "Intake"), release(RUN, "Billing")]),
    });
    const { result, text } = await call(client, "get_publish_release", { releaseId: "5b0f6f0e" });
    expect(result.isError).toBeFalsy();
    expect(askedPaths(get)).toContain(`/api/v1/publish-approvals/release/${FULL}`);
    expect(text).toContain(`\`5b0f6f0e\` was read as \`${FULL}\` (Intake)`);
  });

  it("172-AC1 get_publish_approval with 8 characters is found in the approvals Flow lists", async () => {
    const { client, get } = await connected({
      "/api/v1/publish-approvals": approvalsPage([{ id: FULL, entityName: "Intake", entityType: "workflow", status: "pending" }]),
    });
    const { result, text } = await call(client, "get_publish_approval", { approvalId: "5b0f6f0e" });
    expect(result.isError).toBeFalsy();
    expect(askedPaths(get)).toContain(`/api/v1/publish-approvals/${FULL}`);
    expect(text).toContain(`\`5b0f6f0e\` was read as \`${FULL}\` (Intake)`);
  });

  it("172-AC1 get_action_approval asks the action approvals, never the publish approvals", async () => {
    const { client, get } = await connected({
      "/api/v1/action-approvals": page([{ id: FULL, action: "update_role", targetLabel: "Role Editor", status: "pending" }]),
    });
    const { result, text } = await call(client, "get_action_approval", { approvalId: "5b0f6f0e" });
    expect(result.isError).toBeFalsy();
    expect(askedPaths(get)).toEqual(["/api/v1/action-approvals", `/api/v1/action-approvals/${FULL}`]);
    expect(text).toContain("(Role Editor)");
  });

  it("172-AC1 an id of 8 characters for workflowId, agentId and the id of update_* and list_*_versions", async () => {
    const { client, backend, get } = await connected({
      "/api/v1/workflows": [{ id: FULL, name: "Intake" }],
      "/api/v1/agents": [{ id: OTHER, name: "Writer" }],
    });
    await call(client, "validate_workflow", { workflowId: "5b0f6f0e" });
    // validate_workflow is a POST: the lookup is the one GET, the tool the POST.
    expect(askedPaths(get)).toContain("/api/v1/workflows");
    expect(backend.post.mock.calls.map((c) => c[0])).toContain(`/api/v1/workflows/${FULL}/validate`);

    await call(client, "list_agent_versions", { id: "5b0f6f0e" });
    expect(askedPaths(get)).toContain(`/api/v1/agents/${OTHER}/versions`);

    const update = await call(client, "update_agent", { id: "5b0f6f0e", expectedVersion: 1, fields: { name: "Writer 2" } });
    expect(update.result.isError).toBeFalsy();
    expect(backend.put.mock.calls.map((c) => c[0])).toContain(`/api/v1/agents/${OTHER}`);
  });

  it("172-AC1 read_tool_published with 8 characters is looked up in the tools of the workspace", async () => {
    const { client, get } = await connected({ "/api/v1/tools": [{ id: FULL, name: "Send mail" }] });
    const { result, text } = await call(client, "read_tool_published", { id: "5b0f6f0e" });
    expect(result.isError).toBeFalsy();
    expect(askedPaths(get)).toContain(`/api/v1/tools/${FULL}/published`);
    expect(text).toContain(FULL);
  });
});

describe("172-AC2 a short id that names none or several is refused", () => {
  it("172-AC2 several: the error names them and nothing is read", async () => {
    const { client, get } = await connected({
      "/api/v1/publish-approvals/release": page([release(FULL, "Intake"), release(OTHER, "Billing")]),
    });
    const { result, text } = await call(client, "get_publish_release", { releaseId: "5b0f6f0e" });
    expect(result.isError).toBe(true);
    expect(text).toContain("Intake");
    expect(text).toContain("Billing");
    expect(text).toContain(OTHER);
    expect(askedPaths(get).filter((p) => p.includes(`/release/`))).toEqual([]);
  });

  it("172-AC2 none: the error says so", async () => {
    const { client } = await connected({ "/api/v1/publish-approvals/release": page([]) });
    const { result, text } = await call(client, "get_publish_release", { releaseId: "deadbeef" });
    expect(result.isError).toBe(true);
    expect(text).toMatch(/No release approval/);
  });

  it("172-AC2 nothing of your own: an administrator's view of the whole workspace is tried once", async () => {
    const { client, get } = await connected({
      "/api/v1/publish-approvals": (query: Query) =>
        approvalsPage(query?.view === "all" ? [{ id: FULL, entityName: "Intake" }] : []),
    });
    const { result, text } = await call(client, "get_publish_approval", { approvalId: "5b0f6f0e" });
    expect(result.isError).toBeFalsy();
    expect(text).toContain(FULL);
    expect(get.mock.calls.filter((c) => c[0] === "/api/v1/publish-approvals").map((c) => c[1]?.view)).toEqual([undefined, "all"]);
  });

  it("172-AC2 not an administrator: the refusal says only your own were searched", async () => {
    const { client } = await connected({
      "/api/v1/publish-approvals": (query: Query) => {
        if (query?.view === "all") throw new AxonityApiError("Forbidden", 403);
        return approvalsPage([]);
      },
    });
    const { result, text } = await call(client, "get_publish_approval", { approvalId: "deadbeef" });
    expect(result.isError).toBe(true);
    expect(text).toMatch(/among your own requests/);
  });

  it("172-AC2 any other failure of the administrator's view is not reported as 'only your own'", async () => {
    const { client } = await connected({
      "/api/v1/publish-approvals": (query: Query) => {
        if (query?.view === "all") throw new AxonityApiError("Server error", 500);
        return approvalsPage([]);
      },
    });
    const { result, text } = await call(client, "get_publish_approval", { approvalId: "deadbeef" });
    expect(result.isError).toBe(true);
    expect(text).toContain("Server error");
    expect(text).not.toMatch(/among your own requests/);
  });

  it("172-AC2 a list that goes on past what is read does not say none", async () => {
    const rows = Array.from({ length: 200 }, (_, i) => ({ id: `ffffffff-0000-4000-8000-${String(i).padStart(12, "0")}`, name: `n${i}` }));
    const { client, get } = await connected({ "/api/v1/data-tables": page(rows, "next") });
    const { result, text } = await call(client, "list_data_table_rows", { tableId: "5b0f6f0e" });
    expect(result.isError).toBe(true);
    expect(text).toMatch(/only the first 2000 were searched/);
    expect(text).not.toMatch(/^No data table/);
    expect(get).toHaveBeenCalledTimes(10);
  });

  it("172-AC2 the second hit ends the search: more pages cannot change the answer", async () => {
    const { client, get } = await connected({
      "/api/v1/data-tables": page([{ id: FULL, name: "Leads" }, { id: OTHER, name: "Orders" }], "next"),
    });
    const { result, text } = await call(client, "list_data_table_rows", { tableId: "5b0f6f0e" });
    expect(result.isError).toBe(true);
    expect(text).toContain("Leads");
    expect(text).toContain("Orders");
    expect(get).toHaveBeenCalledTimes(1);
  });

  it("172-AC2 a short id on get_action_approval never reads the publish approvals", async () => {
    const { client, get } = await connected({ "/api/v1/action-approvals": page([]) });
    const { result, text } = await call(client, "get_action_approval", { approvalId: "deadbeef" });
    expect(result.isError).toBe(true);
    expect(text).toMatch(/No action approval/);
    expect(askedPaths(get).filter((p) => p.includes("publish-approvals"))).toEqual([]);
  });

  it("172-AC2 a run is not searched", async () => {
    const { client, get } = await connected();
    const { result, text } = await call(client, "read_run", { runId: "0e2c9a4f" });
    expect(result.isError).toBe(true);
    expect(text).toContain("list_runs");
    expect(get).not.toHaveBeenCalled();
  });
});

describe("172-AC3 the other names are understood, and the answer says which one the tool uses", () => {
  it("172-AC3 get_publish_approval {id}", async () => {
    const { client, get } = await connected();
    const { result, text } = await call(client, "get_publish_approval", { id: FULL });
    expect(result.isError).toBeFalsy();
    expect(askedPaths(get)).toEqual([`/api/v1/publish-approvals/${FULL}`]);
    expect(text).toContain("`id` was read as `approvalId`");
  });

  it("172-AC3 read_run_value {hash}", async () => {
    const { client, get } = await connected();
    const { result, text } = await call(client, "read_run_value", { runId: RUN, hash: DIGEST });
    expect(result.isError).toBeFalsy();
    expect(askedPaths(get).some((p) => p.includes(DIGEST))).toBe(true);
    expect(text).toContain("`hash` was read as `digest`");
  });

  it("172-AC3 read_workflow_published {workflowId}", async () => {
    const { client, get } = await connected();
    const { result, text } = await call(client, "read_workflow_published", { workflowId: FULL });
    expect(result.isError).toBeFalsy();
    expect(askedPaths(get)).toEqual([`/api/v1/workflows/${FULL}/published`]);
    expect(text).toContain("`workflowId` was read as `id`");
  });
});

describe("172-AC4 an id that cannot be right is refused before the backend is asked", () => {
  it("172-AC4 read_run with a made-up id", async () => {
    const { client, backend } = await connected();
    const { result, text } = await call(client, "read_run", { runId: "run-1" });
    expect(result.isError).toBe(true);
    expect(text).toMatch(/`runId` must be a UUID/);
    expect(text).toContain(FULL);
    for (const method of ["get", "post", "put", "patch", "del"] as const) {
      expect(backend[method], method).not.toHaveBeenCalled();
    }
  });

  it("172-AC4 read_run_value with a short digest", async () => {
    const { client, get } = await connected();
    const { result, text } = await call(client, "read_run_value", { runId: RUN, digest: "abc123" });
    expect(result.isError).toBe(true);
    expect(text).toMatch(/32 lowercase hexadecimal characters/);
    expect(text).toContain(DIGEST);
    expect(get).not.toHaveBeenCalled();
  });
});

describe("172-AC5 a missing required parameter is named with its type and an example", () => {
  it("172-AC5 read_run_for_each_progress without batchId", async () => {
    const { client, get } = await connected();
    const { result, text } = await call(client, "read_run_for_each_progress", { runId: RUN });
    expect(result.isError).toBe(true);
    expect(text).toContain("`batchId`");
    expect(text).toContain("string");
    expect(text).toContain(`"batchId": "${FULL}"`);
    expect(get).not.toHaveBeenCalled();
  });
});

describe("3449 readable names cross the MCP boundary", () => {
  it("returns displayName on read_tool and list_secrets", async () => {
    const { client } = await connected({
      [`/api/v1/tools/${FULL}`]: { id: FULL, name: "lookup", displayName: "Order lookup" },
      "/api/v1/secrets": [{ id: FULL, name: "token", displayName: "Partner token", metadata: { token: "secret" } }],
    });
    const tool = await call(client, "read_tool", { id: FULL });
    const secrets = await call(client, "list_secrets", {});
    expect(tool.result.isError).toBeFalsy();
    expect(tool.text).toContain("Order lookup");
    expect(secrets.result.isError).toBeFalsy();
    expect(secrets.text).toContain("Partner token");
    expect(secrets.text).not.toContain('"secret"');
  });

  it.each(["tool", "policy"])("passes displayName on %s creation and update", async (kind) => {
    const { client, backend } = await connected();
    const created = await call(client, `create_${kind}`, { fields: { name: "working", displayName: "Readable" } });
    expect(created.result.isError).toBeFalsy();
    expect(backend.post).toHaveBeenCalledWith(`/api/v1/${kind === "policy" ? "policies" : "tools"}`, expect.objectContaining({ displayName: "Readable" }));
    const updated = await call(client, `update_${kind}`, { id: FULL, expectedVersion: 1, fields: { displayName: "Updated" } });
    expect(updated.result.isError).toBeFalsy();
    expect(backend.put).toHaveBeenCalledWith(`/api/v1/${kind === "policy" ? "policies" : "tools"}/${FULL}`, expect.objectContaining({ displayName: "Updated" }));
  });
});
