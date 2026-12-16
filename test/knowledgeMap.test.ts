import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it, vi } from "vitest";

import type { AxonityClient } from "../src/client.js";
import { AxonityApiError } from "../src/errors.js";
import { buildServer, registerAll } from "../src/index.js";
import { registerKnowledgeMapTools } from "../src/tools/knowledgeMap.js";
import { RIGHTS_WORDS } from "./rightsWords.js";

/**
 * axonity-mcp#188 — which knowledge an agent reaches, built from what Flow
 * already gives. Every test name starts with `188-AC<n>`, the story and the
 * criterion it proves.
 *
 * The backend is a fake that answers by route. Nothing here talks to Flow, and
 * the tool must never call anything but a GET.
 */

type Handler = (args: Record<string, unknown>) => Promise<ToolResult>;
interface ToolResult {
  isError?: boolean;
  content: { text: string }[];
}

type Params = Record<string, unknown> | undefined;
type Routes = Record<string, unknown | ((params: Params) => unknown)>;

function backend(routes: Routes) {
  const answer = async (path: string, params?: Params) => {
    const hit = routes[path];
    if (hit === undefined) throw new AxonityApiError(`No route ${path}`, 404);
    const value = typeof hit === "function" ? (hit as (p: Params) => unknown)(params) : hit;
    if (value instanceof Error) throw value;
    return value;
  };
  return {
    get: vi.fn(answer),
    post: vi.fn(async () => ({})),
    put: vi.fn(async () => ({})),
    patch: vi.fn(async () => ({})),
    del: vi.fn(async () => ({})),
  };
}

function noWrites(client: ReturnType<typeof backend>) {
  for (const method of ["post", "put", "patch", "del"] as const) {
    expect(client[method], method).not.toHaveBeenCalled();
  }
}

function fakeServer() {
  const handlers = new Map<string, Handler>();
  const descriptions = new Map<string, string>();
  const server = {
    tool: (name: string, description: string, _s: unknown, handler: (a: never) => Promise<ToolResult>) => {
      handlers.set(name, handler as Handler);
      descriptions.set(name, description);
    },
  };
  return { server, handlers, descriptions };
}

const body = (r: ToolResult) => JSON.parse(r.content[0].text) as Record<string, any>;

const AGENT = "ag-1";
const WORKFLOW = "wf-1";

/** An agent with a table tool and a function tool, three kinds of knowledge, one table. */
function agentRoutes(extra: Routes = {}): Routes {
  return {
    [`/api/v1/agents/${AGENT}`]: { id: AGENT, name: "Writer", toolIds: ["tool-table", "tool-code"] },
    "/api/v1/tools/tool-table": { id: "tool-table", name: "Prices", implementation: { tableId: "tb-1" } },
    "/api/v1/tools/tool-code": { id: "tool-code", name: "Scraper", implementation: { code: "def run(): ..." } },
    [`/api/v1/agents/${AGENT}/skills-v2`]: {
      agentId: AGENT,
      skills: [
        { id: "sk-1", name: "Tone", linkSource: "agent" },
        { id: "sk-2", name: "House style", linkSource: "tenant_wide" },
      ],
    },
    [`/api/v1/agents/${AGENT}/policies`]: {
      agentId: AGENT,
      policies: [{ id: "po-1", name: "No discounts", linkSource: "link" }],
    },
    [`/api/v1/agents/${AGENT}/reference-docs`]: {
      agentId: AGENT,
      references: [{ id: "rd-1", name: "Price list PDF", linkSource: "workflow" }],
    },
    "/api/v1/data-tables/tb-1": { id: "tb-1", name: "Prices", versioning: "live", rows: [{ cells: {} }] },
    "/api/v1/data-tables/tb-1/rows/count": { count: 42 },
    ...extra,
  };
}

function workflowRoutes(extra: Routes = {}): Routes {
  return {
    [`/api/v1/workflows/${WORKFLOW}/components`]: {
      items: [
        { section: "agents", kind: "agent", entityId: AGENT, name: "Writer", sources: ["Write offer"], publicationState: "live", reach: 1 },
        { section: "tools", kind: "tool", entityId: "tool-table", name: "Prices", sources: ["via Writer"], publicationState: "live", reach: 1 },
        { section: "tables", kind: "data_table", entityId: "tb-1", name: "Prices", sources: ["via Prices"], publicationState: "live", reach: 2 },
        { section: "tables", kind: "data_table", entityId: "tb-2", name: "Old rates", sources: [], publicationState: "not_published", reach: 1 },
        { section: "knowledge", kind: "skill", entityId: "sk-1", name: "Tone", sources: ["via Writer"], publicationState: "live", reach: 1 },
        { section: "knowledge", kind: "reference_doc", entityId: "rd-9", name: "Forgotten doc", sources: [], publicationState: "missing", reach: 1 },
      ],
    },
    "/api/v1/data-tables/tb-2": { id: "tb-2", name: "Old rates", versioning: "config", rows: [] },
    "/api/v1/data-tables/tb-2/rows/count": { count: 0 },
    ...agentRoutes(),
    ...extra,
  };
}

function run(routes: Routes, args: Record<string, unknown>) {
  const client = backend(routes);
  const { server, handlers, descriptions } = fakeServer();
  registerKnowledgeMapTools(server as never, client as unknown as AxonityClient);
  return { client, descriptions, result: handlers.get("read_agent_knowledge_map")!(args) };
}

describe("188-AC1 the map shows what an agent reaches, and through what", () => {
  it("188-AC1 unit: per skill, policy, reference doc and table — the link, live or config, rows, the tool that reads it", async () => {
    const { client, result } = run(agentRoutes(), { agentId: AGENT });
    const map = body(await result);

    const byId = (rows: any[], id: string) => rows.find((r) => r.id === id);
    expect(byId(map.knowledge, "sk-1")).toMatchObject({ kind: "skill", name: "Tone", reachedVia: [{ agentId: AGENT, linkSource: "agent" }] });
    expect(byId(map.knowledge, "sk-2").reachedVia).toEqual([{ agentId: AGENT, linkSource: "tenant_wide" }]);
    expect(byId(map.knowledge, "po-1")).toMatchObject({ kind: "policy", reachedVia: [{ agentId: AGENT, linkSource: "link" }] });
    expect(byId(map.knowledge, "rd-1")).toMatchObject({ kind: "reference_doc", reachedVia: [{ agentId: AGENT, linkSource: "workflow" }] });
    expect(map.tables).toHaveLength(1);
    expect(map.tables[0]).toMatchObject({ id: "tb-1", versioning: "live", rowCount: 42, viaTools: ["tool-table"] });
    // The function tool brings no table the platform can see.
    expect(JSON.stringify(map.tables)).not.toContain("tool-code");
    noWrites(client);
  });

  it("188-AC1 unit: the answer says code in a function tool is not seen", async () => {
    const { result } = run(agentRoutes(), { agentId: AGENT });
    const map = body(await result);
    expect(map.notSeen).toMatch(/function tool can read a table in its code/i);
    expect(map.notSeen).toMatch(/does not see that/i);
  });

  it("188-AC1 unit: with a workflow, the steps (sources), publication state and reach come from list_workflow_components, and the agent lists are asked with the workflow", async () => {
    const { client, result } = run(workflowRoutes(), { workflowId: WORKFLOW });
    const map = body(await result);

    const skill = map.knowledge.find((r: any) => r.id === "sk-1");
    expect(skill).toMatchObject({ sources: ["via Writer"], publicationState: "live", reachedVia: [{ agentId: AGENT, linkSource: "agent" }] });
    const table = map.tables.find((r: any) => r.id === "tb-1");
    expect(table).toMatchObject({ sources: ["via Prices"], reach: 2, versioning: "live", rowCount: 42 });

    const calls = client.get.mock.calls.map(([path, params]) => `${path} ${JSON.stringify(params ?? {})}`);
    expect(calls).toContain(`/api/v1/agents/${AGENT}/skills-v2 {"workflow_id":"${WORKFLOW}"}`);
    expect(calls).toContain(`/api/v1/agents/${AGENT}/policies {"workflow_id":"${WORKFLOW}"}`);
    expect(calls).toContain(`/api/v1/agents/${AGENT}/reference-docs {"workflow_id":"${WORKFLOW}"}`);
    noWrites(client);
  });

  it("188-AC1 unit: what nothing reaches is only what is structurally unlinked, with the reason", async () => {
    const { result } = run(workflowRoutes(), { workflowId: WORKFLOW });
    const map = body(await result);

    const unread = map.unread.map((u: any) => `${u.kind}:${u.id}`).sort();
    // tb-2: no step or tool brings it and it is not published; rd-9: deleted while still referenced.
    expect(unread).toEqual(["data_table:tb-2", "reference_doc:rd-9"]);
    for (const u of map.unread) expect(u.why).toEqual(expect.any(String));
    // Linked things are never listed as unread.
    expect(unread).not.toContain("skill:sk-1");
    expect(unread).not.toContain("data_table:tb-1");
  });

  it("188-AC1 integration: registered with the other tools, reading only", async () => {
    const client = backend(agentRoutes());
    const { server, handlers } = fakeServer();
    registerAll(server as never, client as unknown as AxonityClient);
    const map = body(await handlers.get("read_agent_knowledge_map")!({ agentId: AGENT }));
    expect(map.tables[0]).toMatchObject({ id: "tb-1", rowCount: 42 });
    noWrites(client);
  });

  it("188-AC1 end-to-end: through the MCP layer an agent gets the map", async () => {
    const client = backend(agentRoutes());
    const server = buildServer(client as unknown as AxonityClient);
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    const mcp = new Client({ name: "probe", version: "0.0.0" });
    await mcp.connect(clientSide);

    expect((await mcp.listTools()).tools.map((t) => t.name)).toContain("read_agent_knowledge_map");
    const out = (await mcp.callTool({ name: "read_agent_knowledge_map", arguments: { agentId: AGENT } })) as {
      isError?: boolean;
      content: { text: string }[];
    };
    expect(out.isError).toBeFalsy();
    const map = JSON.parse(out.content[0].text);
    expect(map.knowledge.map((r: any) => r.id).sort()).toEqual(["po-1", "rd-1", "sk-1", "sk-2"]);
    expect(map.tables[0]).toMatchObject({ id: "tb-1", versioning: "live", rowCount: 42 });
    noWrites(client);
  });

  it("188-AC1 unit: the description says what the tool does, not who may call it", () => {
    const { descriptions } = run(agentRoutes(), { agentId: AGENT });
    const d = descriptions.get("read_agent_knowledge_map")!;
    expect(d).not.toMatch(RIGHTS_WORDS);
    expect(d).toMatch(/read-only/i);
  });
});

describe("188-AC2 an agent that does not exist is a clear error, and nothing is written", () => {
  it("188-AC2 unit: a 404 on the agent is the answer, and no list is built", async () => {
    const routes = agentRoutes({
      [`/api/v1/agents/${AGENT}`]: new AxonityApiError("Agent not found", 404),
    });
    const { client, result } = run(routes, { agentId: AGENT });
    const out = await result;
    expect(out.isError).toBe(true);
    expect(out.content[0].text).toMatch(/Agent not found/);
    noWrites(client);
  });

  it("188-AC2 unit: neither an agent nor a workflow is a clear error", async () => {
    const { client, result } = run(agentRoutes(), {});
    const out = await result;
    expect(out.isError).toBe(true);
    expect(out.content[0].text).toMatch(/agentId|workflowId/);
    expect(client.get).not.toHaveBeenCalled();
    noWrites(client);
  });

  it("188-AC2 integration: a workflow that does not exist is the same kind of error", async () => {
    const client = backend({
      [`/api/v1/workflows/${WORKFLOW}/components`]: new AxonityApiError("Workflow not found", 404),
    });
    const { server, handlers } = fakeServer();
    registerAll(server as never, client as unknown as AxonityClient);
    const out = await handlers.get("read_agent_knowledge_map")!({ workflowId: WORKFLOW });
    expect(out.isError).toBe(true);
    expect(out.content[0].text).toMatch(/Workflow not found/);
    noWrites(client);
  });
});

describe("188-AC3 a row count that cannot be read does not take the rest down", () => {
  const failing = () =>
    agentRoutes({
      "/api/v1/data-tables/tb-1/rows/count": new AxonityApiError("Boom", 500),
    });

  it("188-AC3 unit: the table says the count was not available, the rest stays", async () => {
    const { client, result } = run(failing(), { agentId: AGENT });
    const out = await result;
    expect(out.isError).toBeFalsy();
    const map = body(out);
    expect(map.tables[0].rowCount).toBeNull();
    expect(map.tables[0].rowCountNote).toMatch(/not available/i);
    expect(map.tables[0].versioning).toBe("live");
    expect(map.knowledge).toHaveLength(4);
    noWrites(client);
  });

  it("188-AC3 integration: one table failing leaves the other table's count in place", async () => {
    const routes = workflowRoutes({
      "/api/v1/data-tables/tb-2/rows/count": new AxonityApiError("Boom", 500),
    });
    const client = backend(routes);
    const { server, handlers } = fakeServer();
    registerAll(server as never, client as unknown as AxonityClient);
    const map = body(await handlers.get("read_agent_knowledge_map")!({ workflowId: WORKFLOW }));
    expect(map.tables.find((t: any) => t.id === "tb-1").rowCount).toBe(42);
    const broken = map.tables.find((t: any) => t.id === "tb-2");
    expect(broken.rowCount).toBeNull();
    expect(broken.rowCountNote).toMatch(/not available/i);
  });
});

describe("188-AC4 the route rows/count is a read tool", () => {
  it("188-AC4 unit: count_data_table_rows asks GET /data-tables/{id}/rows/count, with the filter", async () => {
    const client = backend({ "/api/v1/data-tables/tb-1/rows/count": { count: 7 } });
    const { server, handlers } = fakeServer();
    registerAll(server as never, client as unknown as AxonityClient);
    const out = await handlers.get("count_data_table_rows")!({ tableId: "tb-1", q: "benelux" });
    expect(client.get).toHaveBeenCalledWith("/api/v1/data-tables/tb-1/rows/count", { q: "benelux" });
    expect(body(out)).toEqual({ count: 7 });
    noWrites(client);
  });

  it("188-AC4 unit: the description says only what it does", () => {
    const { descriptions } = (() => {
      const { server, descriptions } = fakeServer();
      registerAll(server as never, backend({}) as unknown as AxonityClient);
      return { descriptions };
    })();
    const d = descriptions.get("count_data_table_rows")!;
    expect(d).toMatch(/how many rows/i);
    expect(d).not.toMatch(RIGHTS_WORDS);
  });

  it("188-AC4 integration: the route is covered, so test/completeness.test.ts no longer lists it as open", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync(new URL("./completeness.test.ts", import.meta.url), "utf8");
    expect(source).not.toContain('"GET /api/v1/data-tables/{table_id}/rows/count"');
  });
});
