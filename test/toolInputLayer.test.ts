import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { describe, expect, it, vi } from "vitest";

import type { AxonityClient } from "../src/client.js";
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

type Answers = Record<string, unknown>;

async function connected(answers: Answers = {}) {
  const get = vi.fn(async (path: string) => (path in answers ? answers[path] : {}));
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
    const layered = await shape(client);
    const unlayered = await shape(plain);
    // buildServer also registers the entry surface (prompts, resources), never tools.
    expect(layered).toEqual(unlayered);
    expect(layered.length).toBeGreaterThan(400);
  });
});

describe("172-AC1 a short id that names one object is read as that object", () => {
  it("172-AC1 get_publish_release with 8 characters runs and says which release was meant", async () => {
    const { client, get } = await connected({
      "/api/v1/publish-approvals/release": { items: [{ id: FULL, name: "Release April" }, { id: RUN }], nextCursor: null },
    });
    const { result, text } = await call(client, "get_publish_release", { releaseId: "5b0f6f0e" });
    expect(result.isError).toBeFalsy();
    expect(askedPaths(get)).toContain(`/api/v1/publish-approvals/release/${FULL}`);
    expect(text).toContain(`\`5b0f6f0e\` was read as \`${FULL}\``);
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
      "/api/v1/publish-approvals/release": {
        items: [
          { id: FULL, name: "Release April" },
          { id: OTHER, name: "Release May" },
        ],
      },
    });
    const { result, text } = await call(client, "get_publish_release", { releaseId: "5b0f6f0e" });
    expect(result.isError).toBe(true);
    expect(text).toContain("Release April");
    expect(text).toContain("Release May");
    expect(text).toContain(OTHER);
    expect(askedPaths(get).filter((p) => p.includes(`/release/`))).toEqual([]);
  });

  it("172-AC2 none: the error says so", async () => {
    const { client } = await connected({ "/api/v1/publish-approvals/release": { items: [] } });
    const { result, text } = await call(client, "get_publish_release", { releaseId: "deadbeef" });
    expect(result.isError).toBe(true);
    expect(text).toMatch(/No release approval/);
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
