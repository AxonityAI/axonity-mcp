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

// UUID-shaped: the MCP input layer only lets a UUID or 8 hex characters through.
const AGENT = "11111111-1111-4111-8111-111111111111";
const WORKFLOW = "22222222-2222-4222-8222-222222222222";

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
      references: [{ id: "rd-1", title: "Price list PDF", linkSource: "workflow" }],
    },
    "/api/v1/data-tables/tb-1": { id: "tb-1", name: "Prices", versioning: "live", rowCount: 42 },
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
        { section: "tables", kind: "data_table", entityId: "tb-2", name: "Old rates", sources: ["Price step"], publicationState: "not_published", reach: 1 },
        { section: "knowledge", kind: "skill", entityId: "sk-1", name: "Tone", sources: ["via Writer"], publicationState: "live", reach: 1 },
        { section: "knowledge", kind: "reference_doc", entityId: "rd-9", name: "Forgotten doc", sources: ["Write offer"], publicationState: "missing", reach: 1 },
      ],
    },
    "/api/v1/data-tables/tb-2": { id: "tb-2", name: "Old rates", versioning: "config", rowCount: 0 },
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
    expect(byId(map.knowledge, "rd-1")).toMatchObject({ kind: "reference_doc", name: "Price list PDF", reachedVia: [{ agentId: AGENT, linkSource: "workflow" }] });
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

  it("188-AC1 unit: a piece that is not live or no longer readable says so on its row, and there is no list of unread things", async () => {
    const { result } = run(workflowRoutes(), { workflowId: WORKFLOW });
    const map = body(await result);

    expect(map.tables.find((t: any) => t.id === "tb-2")).toMatchObject({ publicationState: "not_published", sources: ["Price step"] });
    expect(map.knowledge.find((r: any) => r.id === "rd-9")).toMatchObject({ publicationState: "missing", sources: ["Write offer"] });
    expect(map).not.toHaveProperty("unread");
  });

  it("188-AC1 unit: with both agentId and workflowId, only what that agent reaches is shown", async () => {
    const { result } = run(workflowRoutes(), { agentId: AGENT, workflowId: WORKFLOW });
    const map = body(await result);

    expect(map.agentIds).toEqual([AGENT]);
    // rd-9 and tb-2 belong to the workflow, not to this agent.
    expect(map.knowledge.map((r: any) => r.id).sort()).toEqual(["po-1", "rd-1", "sk-1", "sk-2"]);
    expect(map.tables.map((t: any) => t.id)).toEqual(["tb-1"]);
    expect(map.tables[0]).toMatchObject({ sources: ["via Prices"], viaTools: ["tool-table"] });
  });

  it("188-AC1 unit: the description does not list the values of linkSource, it points to the list tools", () => {
    const { descriptions } = run(agentRoutes(), { agentId: AGENT });
    const d = descriptions.get("read_agent_knowledge_map")!;
    expect(d).toContain("list_agent_skills");
    expect(d).not.toMatch(/tenant_wide|whole workspace/);
    expect(d).not.toMatch(/unread|no link leads/i);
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
    // Only the agent was asked; no list or tool was read after the 404.
    expect(client.get).toHaveBeenCalledTimes(1);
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

describe("188-AC3 a list, a tool or a table's versioning that cannot be read is named, the rest stays", () => {
  it("188-AC3 unit: a failing knowledge list is a note, the other lists stay", async () => {
    const routes = agentRoutes({
      [`/api/v1/agents/${AGENT}/skills-v2`]: new AxonityApiError("Skills gone", 404),
    });
    const { client, result } = run(routes, { agentId: AGENT });
    const out = await result;
    expect(out.isError).toBeFalsy();
    const map = body(out);
    expect(map.notes).toEqual([expect.stringMatching(/skill list of agent .* not available: Skills gone/)]);
    expect(map.knowledge.map((r: any) => r.id).sort()).toEqual(["po-1", "rd-1"]);
    expect(map.tables[0].id).toBe("tb-1");
    noWrites(client);
  });

  it("188-AC3 unit: a tool that cannot be read is a note, the other tool still brings its table", async () => {
    const routes = agentRoutes({ "/api/v1/tools/tool-code": new AxonityApiError("Tool gone", 404) });
    const { result } = run(routes, { agentId: AGENT });
    const map = body(await result);
    expect(map.notes).toEqual([expect.stringMatching(/tool tool-code not available: Tool gone/)]);
    expect(map.tables[0]).toMatchObject({ id: "tb-1", viaTools: ["tool-table"], rowCount: 42 });
    expect(map.knowledge).toHaveLength(4);
  });

  it("188-AC3 unit: a table whose versioning cannot be read says so, with the count intact", async () => {
    const routes = agentRoutes({ "/api/v1/data-tables/tb-1": new AxonityApiError("Nope", 500) });
    const { result } = run(routes, { agentId: AGENT });
    const map = body(await result);
    expect(map.tables[0].versioning).toBeNull();
    expect(map.tables[0].versioningNote).toMatch(/not available/i);
    expect(map.tables[0].rowCount).toBe(42);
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
