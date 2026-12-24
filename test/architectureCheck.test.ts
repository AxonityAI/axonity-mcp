import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it, vi } from "vitest";

import type { AxonityClient } from "../src/client.js";
import { AxonityApiError } from "../src/errors.js";
import { buildServer, registerAll } from "../src/index.js";
import { ROUTE_SHAPES, ROUTE_SHAPE_VARIANTS } from "../src/generated/routeShapes.js";
import { TOKEN_ROUTE_CLASSES } from "../src/generated/tokenRouteClasses.js";
import { forbids } from "./denyList.js";
import { PLACEMENT_MAP_SECTION } from "../src/tools/conventions.js";
import { registerArchitectureCheckTools } from "../src/tools/architectureCheck.js";
import { followBackendContract } from "../src/contract.js";
import { RIGHTS_WORDS } from "./rightsWords.js";

/**
 * axonity-mcp#175 (175a) — a read-only architecture check of an agent. Every
 * test name starts with `175-AC<n>`, the story and the criterion it proves.
 *
 * The backend is a fake that answers by route. Nothing here talks to Flow, and
 * the tool must never call anything but a GET.
 */

const TOOL = "review_agent_architecture";
const UNAVAILABLE = "niet beschikbaar op deze deploy";

/** Jonathan, 16/12/2026, as the story has it: the rule is quoted letter for letter, no paraphrase. */
const JONATHAN =
  "grens aandeel code vs model. dat is zeer moeilijk te bepalen. het moet een balans zijn. we zijn een guardrailed agentic platform. voor mij is het vooral: je mag niet beginnen met code te werken op dingen die interpretatie nodig hebben, want dan ga je eindeloos veel uitzonderingen hebben";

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
const EMPTY_AGENT = "33333333-3333-4333-8333-333333333333";
const WORKFLOW = "22222222-2222-4222-8222-222222222222";

const place = (name: string, access: "reads" | "writes" | "describes", reads: unknown, how = "tool") => ({
  entityType: "agent",
  entityId: `id-${name}`,
  name,
  how,
  access,
  ...(reads === undefined ? {} : { reads }),
  where: "Lookup",
  namedIn: "published",
  breaksOnDelete: access !== "describes",
  version: 1,
  rows: "live",
});
const page = (items: unknown[], nextCursor: string | null = null) => ({
  items,
  nextCursor,
  pageSize: 50,
  hasMore: nextCursor !== null,
});

/** An agent with four table tools, three code tools, one connector tool, and three kinds of knowledge. */
function agentRoutes(extra: Routes = {}): Routes {
  return {
    [`/api/v1/agents/${AGENT}`]: {
      id: AGENT,
      name: "Writer",
      toolIds: ["t-tb1", "t-tb2", "t-tb3", "t-tb4", "t-code", "t-valid", "t-eval", "t-conn"],
    },
    "/api/v1/tools/t-tb1": { id: "t-tb1", name: "Prices list", type: "table", implementation: { tableId: "tb-1" } },
    "/api/v1/tools/t-tb2": { id: "t-tb2", name: "Offers add", type: "table", implementation: { tableId: "tb-2" } },
    "/api/v1/tools/t-tb3": { id: "t-tb3", name: "Leads", type: "table", implementation: { tableId: "tb-3" } },
    "/api/v1/tools/t-tb4": { id: "t-tb4", name: "Archive", type: "table", implementation: { tableId: "tb-4" } },
    "/api/v1/tools/t-code": { id: "t-code", name: "Scraper", type: "function", description: "Fetches the price page", implementation: { code: "def run(): ..." } },
    "/api/v1/tools/t-valid": { id: "t-valid", name: "Price shape", type: "validator", description: "Checks the offer fields" },
    "/api/v1/tools/t-eval": { id: "t-eval", name: "Margin gate", type: "evaluator", description: "Says if the margin is enough" },
    "/api/v1/tools/t-conn": { id: "t-conn", name: "CRM", type: "connector", description: "Reads the CRM" },
    "/api/v1/data-tables/tb-1": { id: "tb-1", name: "Prices" },
    "/api/v1/data-tables/tb-2": { id: "tb-2", name: "Offers" },
    "/api/v1/data-tables/tb-3": { id: "tb-3", name: "Leads table" },
    "/api/v1/data-tables/tb-4": { id: "tb-4", name: "Archive table" },
    // tb-1: an Insights measure reads it. tb-2: only a writer. tb-3: one agent lists and adds (access
    // writes, reads true). tb-4: the reader is on page 2.
    "/api/v1/data-tables/tb-1/reaches": page([place("Margin", "reads", true, "measure"), place("Writer", "writes", false)]),
    "/api/v1/data-tables/tb-2/reaches": page([place("Writer", "writes", false)]),
    "/api/v1/data-tables/tb-3/reaches": page([place("Writer", "writes", true)]),
    "/api/v1/data-tables/tb-4/reaches": (p: Params) =>
      p?.cursor === "c2" ? page([place("Reporter", "reads", true)]) : page([place("Writer", "writes", false)], "c2"),
    "/api/v1/workspace/knowledge-choices": {
      choices: { skill: [{ id: "sk-2" }], policy: [{ id: "po-1" }], reference_doc: [] },
      version: 3,
    },
    [`/api/v1/agents/${AGENT}/skills-v2`]: {
      agentId: AGENT,
      skills: [
        { id: "sk-1", name: "Tone", bodyMd: "Write warm, short offers.", linkSource: "agent" },
        { id: "sk-2", name: "House style", bodyMd: "Write short offers, warm in tone.", linkSource: "tenant_wide" },
        { id: "sk-3", name: "testversie prijzen", bodyMd: "Old prices.", linkSource: "agent" },
      ],
    },
    [`/api/v1/agents/${AGENT}/policies`]: {
      agentId: AGENT,
      policies: [{ id: "po-1", name: "No discounts", bodyMd: "Never offer a discount.", summary: "No discount.", linkSource: "link" }],
    },
    [`/api/v1/agents/${AGENT}/reference-docs`]: {
      agentId: AGENT,
      references: [
        { id: "rd-1", title: "Latest news", bodyMd: "News.", linkSource: "workflow" },
        { id: "rd-2", title: "Contest rules", bodyMd: "Rules.", linkSource: "workflow" },
      ],
    },
    ...extra,
  };
}

/** A workflow in which the agent owns a step that uses the function tool, followed by two decisions. */
function workflowRoutes(extra: Routes = {}): Routes {
  return {
    [`/api/v1/workflows/${WORKFLOW}`]: {
      id: WORKFLOW,
      name: "Offer flow",
      document: {
        steps: {
          all: [
            {
              id: "s1",
              type: "agent",
              name: "Write offer",
              contract: {
                owners: [{ type: "agent", id: AGENT }],
                tools: { toolIds: ["t-code"] },
                activities: [{ kind: "agent", text: "Write the offer in a warm, short tone." }, { kind: "tool", toolId: "t-code", label: "Fetch prices" }],
              },
            },
            { id: "s2", type: "decision", name: "Check margin", config: { evalMethod: "automation", automationType: "evaluator", toolId: "t-eval2" } },
            { id: "s3", type: "decision", name: "Ask the agent", config: { evalMethod: "agent" } },
            { id: "s4", type: "end", name: "Done" },
          ],
          edges: [
            { id: "e1", from: "s1", to: "s2" },
            { id: "e2", from: "s2", to: "s3" },
            { id: "e3", from: "s2", to: "s4" },
            { id: "e4", from: "s3", to: "s4" },
          ],
        },
      },
    },
    "/api/v1/tools/t-eval2": { id: "t-eval2", name: "Margin rule", type: "evaluator", description: "Routes on the margin" },
    ...extra,
  };
}

/** An agent that has nothing: no tools, no knowledge, a clean name. */
function emptyAgentRoutes(extra: Routes = {}): Routes {
  return {
    [`/api/v1/agents/${EMPTY_AGENT}`]: { id: EMPTY_AGENT, name: "Clerk", toolIds: [] },
    [`/api/v1/agents/${EMPTY_AGENT}/skills-v2`]: { agentId: EMPTY_AGENT, skills: [] },
    [`/api/v1/agents/${EMPTY_AGENT}/policies`]: { agentId: EMPTY_AGENT, policies: [] },
    [`/api/v1/agents/${EMPTY_AGENT}/reference-docs`]: { agentId: EMPTY_AGENT, references: [] },
    "/api/v1/workspace/knowledge-choices": { choices: { skill: [], policy: [], reference_doc: [] }, version: 1 },
    ...extra,
  };
}

function run(routes: Routes, args: Record<string, unknown>) {
  const client = backend(routes);
  const { server, handlers, descriptions } = fakeServer();
  registerArchitectureCheckTools(server as never, client as unknown as AxonityClient);
  return { client, descriptions, result: handlers.get(TOOL)!(args) };
}

const finding = (map: Record<string, any>, rule: string) => (map.findings as any[]).filter((f) => f.rule === rule);

describe("175-AC1 size and names are not available on this deploy, and the tool computes nothing itself", () => {
  it("175-AC1 unit: the answer says 'niet beschikbaar op deze deploy' for the size and for the names", async () => {
    const { client, result } = run(agentRoutes(), { agentId: AGENT });
    const map = body(await result);
    const checks = (map.unavailable as any[]).filter((u) => u.status === UNAVAILABLE).map((u) => u.check);
    expect(checks).toContain("size_of_activities_skills_reference_docs");
    expect(checks).toContain("names_in_a_skill_or_activity");
    noWrites(client);
  });

  it("175-AC1 unit: it asks for no rule and counts no character", async () => {
    const { client, result } = run(agentRoutes(), { agentId: AGENT });
    const map = body(await result);
    const paths = client.get.mock.calls.map((c) => c[0]);
    expect(paths.some((p) => p.includes("prompt-placement"))).toBe(false);
    expect(JSON.stringify(map)).not.toMatch(/"(length|chars|characters|size|budget)"/i);
  });
});

describe("175-AC2 the material for 'the same topic in two elements', and nothing that recognises a topic", () => {
  it("175-AC2 unit: skills, policies and reference docs come with their text and their place", async () => {
    const { result } = run(agentRoutes(), { agentId: AGENT });
    const elements = body(await result).material.sameTopic.elements as any[];
    const by = (id: string) => elements.find((e) => e.id === id);
    expect(by("sk-1")).toMatchObject({ kind: "skill", name: "Tone", text: "Write warm, short offers." });
    expect(by("sk-1").place).toContain("agent");
    expect(by("sk-2")).toMatchObject({ kind: "skill", text: "Write short offers, warm in tone." });
    expect(by("sk-2").place).toContain("tenant_wide");
    expect(by("po-1")).toMatchObject({ kind: "policy", name: "No discounts", text: "Never offer a discount." });
    expect(by("rd-1")).toMatchObject({ kind: "reference_doc", name: "Latest news", text: "News." });
  });

  it("175-AC2 unit: with a workflow, the activities of the agent's steps come in with their step as place", async () => {
    const { result } = run({ ...agentRoutes(), ...workflowRoutes() }, { agentId: AGENT, workflowId: WORKFLOW });
    const elements = body(await result).material.sameTopic.elements as any[];
    const activities = elements.filter((e) => e.kind === "activity");
    expect(activities).toHaveLength(2);
    expect(activities[0]).toMatchObject({ text: "Write the offer in a warm, short tone." });
    expect(activities[0].place).toContain("Write offer");
    expect(activities[1].text).toContain("Fetch prices");
  });

  it("175-AC2 unit: the answer recognises no topic: no duplicate, no similarity, no grouping", async () => {
    const { result } = run(agentRoutes(), { agentId: AGENT });
    const sameTopic = body(await result).material.sameTopic;
    expect(Object.keys(sameTopic).sort()).toEqual(["elements", "note", "rule"]);
    expect(sameTopic.rule).toContain("One topic, one place");
    expect(JSON.stringify(sameTopic)).not.toMatch(/duplicate|similar|overlap/i);
  });

  it("175-AC2 integration: through the MCP layer an agent gets every element of the agent, once", async () => {
    const client = backend({ ...agentRoutes(), ...workflowRoutes() });
    const server = buildServer(client as unknown as AxonityClient);
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    const mcp = new Client({ name: "probe", version: "0.0.0" });
    await mcp.connect(clientSide);
    expect((await mcp.listTools()).tools.map((t) => t.name)).toContain(TOOL);
    const out = (await mcp.callTool({ name: TOOL, arguments: { agentId: AGENT, workflowId: WORKFLOW } })) as ToolResult;
    expect(out.isError).toBeFalsy();
    const elements = JSON.parse(out.content[0].text).material.sameTopic.elements as any[];
    expect(elements.map((e) => `${e.kind}:${e.id}`).filter((k) => !k.startsWith("activity")).sort()).toEqual([
      "policy:po-1",
      "reference_doc:rd-1",
      "reference_doc:rd-2",
      "skill:sk-1",
      "skill:sk-2",
      "skill:sk-3",
    ]);
    expect(elements.filter((e) => e.kind === "activity")).toHaveLength(2);
    noWrites(client);
  });
});

describe("175-AC3 a table nobody reads, knowledge on the whole workspace, a part with 'test' in its name", () => {
  it("175-AC3 unit: a table with no place that reads is a finding, with its places and without the word 'niemand'", async () => {
    const { client, result } = run(agentRoutes(), { agentId: AGENT });
    const map = body(await result);
    const tables = finding(map, "table_not_read");
    expect(tables.map((f) => f.id)).toEqual(["tb-2"]);
    expect(tables[0]).toMatchObject({ kind: "table", name: "Offers", viaTools: ["t-tb2"] });
    expect(tables[0].message).toBe("Flow noemt voor deze lezer geen plek die deze tabel leest");
    expect(tables[0].places).toEqual([
      { entityType: "agent", name: "Writer", how: "tool", access: "writes", where: "Lookup", namedIn: "published" },
    ]);
    expect(tables[0].notSeen).toMatch(/function tool/);
    expect(JSON.stringify(tables)).not.toMatch(/niemand/i);
    noWrites(client);
  });

  it("175-AC3 unit: a table an Insights measure reads, or an agent that lists and adds, is no finding", async () => {
    const { result } = run(agentRoutes(), { agentId: AGENT });
    const ids = finding(body(await result), "table_not_read").map((f) => f.id);
    expect(ids).not.toContain("tb-1");
    expect(ids).not.toContain("tb-3");
  });

  it("175-AC3 unit: a reader on page 2 counts, and every page is asked with the cursor", async () => {
    const { client, result } = run(agentRoutes(), { agentId: AGENT });
    const map = body(await result);
    expect(finding(map, "table_not_read").map((f) => f.id)).not.toContain("tb-4");
    expect(client.get).toHaveBeenCalledWith("/api/v1/data-tables/tb-4/reaches", expect.objectContaining({ cursor: "c2" }));
  });

  it("175-AC3 unit: rows without `reads` (an older Flow) say 'niet beschikbaar op deze deploy' for the tables, the rest stays, no tool name is classified", async () => {
    const old = (name: string) => page([place(name, "writes", undefined)]);
    const { client, result } = run(
      agentRoutes({
        "/api/v1/data-tables/tb-1/reaches": old("Margin"),
        "/api/v1/data-tables/tb-2/reaches": old("Writer"),
        "/api/v1/data-tables/tb-3/reaches": old("Writer"),
        "/api/v1/data-tables/tb-4/reaches": old("Writer"),
      }),
      { agentId: AGENT },
    );
    const map = body(await result);
    expect(finding(map, "table_not_read")).toEqual([]);
    const gone = (map.unavailable as any[]).find((u) => u.check === "table_not_read");
    expect(gone).toMatchObject({ status: UNAVAILABLE });
    expect(gone.tables.sort()).toEqual(["tb-1", "tb-2", "tb-3", "tb-4"]);
    // The rest of the answer stays.
    expect(finding(map, "workspace_knowledge")).toHaveLength(2);
    expect(map.material.sameTopic.elements.length).toBeGreaterThan(0);
    // No tool name was read to guess who reads (the tools are only read for the table they name).
    expect(JSON.stringify(map)).not.toMatch(/_list|_add|classif/);
    noWrites(client);
  });

  it("175-AC3 unit: a 404 or an error of the reaches route is the same: unavailable for that table, the rest stays", async () => {
    const { result } = run(
      agentRoutes({
        "/api/v1/data-tables/tb-2/reaches": new AxonityApiError("Not found", 404),
        "/api/v1/data-tables/tb-3/reaches": new AxonityApiError("Boom", 500),
      }),
      { agentId: AGENT },
    );
    const map = body(await result);
    const gone = (map.unavailable as any[]).find((u) => u.check === "table_not_read");
    expect(gone).toMatchObject({ status: UNAVAILABLE });
    expect(gone.tables.sort()).toEqual(["tb-2", "tb-3"]);
    expect(finding(map, "table_not_read")).toEqual([]);
    expect(finding(map, "test_name")).toHaveLength(1);
  });

  it("175-AC3 unit: every connection in `choices` is a finding with its kind, id and name", async () => {
    const { result } = run(
      agentRoutes({
        "/api/v1/workspace/knowledge-choices": {
          choices: { skill: [{ id: "sk-2" }, { id: "sk-9" }], policy: [{ id: "po-1" }], reference_doc: [] },
          version: 3,
        },
      }),
      { agentId: AGENT },
    );
    const found = finding(body(await result), "workspace_knowledge");
    expect(found).toEqual([
      expect.objectContaining({ kind: "skill", id: "sk-2", name: "House style" }),
      expect.objectContaining({ kind: "skill", id: "sk-9" }),
      expect.objectContaining({ kind: "policy", id: "po-1", name: "No discounts" }),
    ]);
    expect(found[1].name).toBeUndefined();
  });

  it("175-AC3 unit: an empty `choices` gives no finding; a 404 or an error of the route is unavailable and the rest stays", async () => {
    const empty = body(
      await run(agentRoutes({ "/api/v1/workspace/knowledge-choices": { choices: {}, version: 1 } }), { agentId: AGENT }).result,
    );
    expect(finding(empty, "workspace_knowledge")).toEqual([]);
    expect((empty.unavailable as any[]).some((u) => u.check === "workspace_knowledge")).toBe(false);

    for (const failure of [new AxonityApiError("Not found", 404), new AxonityApiError("Boom", 500)]) {
      const map = body(await run(agentRoutes({ "/api/v1/workspace/knowledge-choices": failure }), { agentId: AGENT }).result);
      expect(finding(map, "workspace_knowledge")).toEqual([]);
      expect((map.unavailable as any[]).find((u) => u.check === "workspace_knowledge")).toMatchObject({ status: UNAVAILABLE });
      expect(finding(map, "table_not_read")).toHaveLength(1);
    }
  });

  it("175-AC3 unit: a name with the word 'test' is a finding by the word-boundary rule of #174, not 'latest' or 'contest'", async () => {
    const { result } = run(agentRoutes(), { agentId: AGENT });
    const found = finding(body(await result), "test_name");
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ kind: "skill", id: "sk-3", name: "testversie prijzen" });
  });

  it("175-AC3 unit: the rule of #174 stands in one place: the tool does not carry its own pattern", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync(new URL("../src/tools/architectureCheck.ts", import.meta.url), "utf8");
    expect(source).toContain("testNameNotices");
    expect(source).not.toMatch(/test\(\?:versie|\\p\{L\}/);
  });

  it("175-AC3 integration: the reaches route is called, and only with GET; the weigerlijst lets it through", async () => {
    const client = backend(agentRoutes());
    const { server, handlers } = fakeServer();
    registerAll(server as never, client as unknown as AxonityClient);
    await handlers.get(TOOL)!({ agentId: AGENT });
    const paths = client.get.mock.calls.map((c) => c[0]);
    expect(paths).toContain("/api/v1/data-tables/tb-2/reaches");
    expect(paths).toContain("/api/v1/workspace/knowledge-choices");
    noWrites(client);
    expect(forbids("GET", "/api/v1/data-tables/tb-2/reaches")).toBe(false);
  });

  it("175-AC3 integration: both routes are in the pin, the old and the new form of reaches are both accepted", () => {
    expect(ROUTE_SHAPES["GET /api/v1/workspace/knowledge-choices"]).toBeTypeOf("string");
    expect(TOKEN_ROUTE_CLASSES["GET /api/v1/workspace/knowledge-choices"]?.class).toBe("lezen");
    expect(TOKEN_ROUTE_CLASSES["GET /api/v1/data-tables/{table_id}/reaches"]?.class).toBe("lezen");
    const variants = ROUTE_SHAPE_VARIANTS["GET /api/v1/data-tables/{table_id}/reaches"] ?? [];
    expect(variants.length).toBeGreaterThan(0);
    expect(variants).not.toContain(ROUTE_SHAPES["GET /api/v1/data-tables/{table_id}/reaches"]);
  });
});

describe("175-AC4 an agent without findings says so and says what was checked", () => {
  it("175-AC4 unit: no finding, and the rules that were checked", async () => {
    const { client, result } = run(emptyAgentRoutes(), { agentId: EMPTY_AGENT });
    const map = body(await result);
    expect(map.findings).toEqual([]);
    expect(map.noFindings).toBe(true);
    expect(map.checked).toEqual(
      expect.arrayContaining(["table_not_read", "workspace_knowledge", "test_name", "same_topic_in_two_elements", "code_versus_model"]),
    );
    noWrites(client);
  });

  it("175-AC4 unit: an agent with findings has no `noFindings`", async () => {
    const map = body(await run(agentRoutes(), { agentId: AGENT }).result);
    expect(map.noFindings).toBe(false);
    expect(map.findings.length).toBeGreaterThan(0);
  });
});

describe("175-AC5 an unknown agent or one that may not be read is a clear error, and nothing is written", () => {
  it("175-AC5 unit: a 404 on the agent is an error and no list is built", async () => {
    const { client, result } = run({ [`/api/v1/agents/${AGENT}`]: new AxonityApiError("Agent not found", 404) }, { agentId: AGENT });
    const out = await result;
    expect(out.isError).toBe(true);
    expect(out.content[0].text).toMatch(/not found/i);
    expect(client.get).toHaveBeenCalledTimes(1);
    noWrites(client);
  });

  it("175-AC5 unit: a 403 on the agent is an error", async () => {
    const { client, result } = run({ [`/api/v1/agents/${AGENT}`]: new AxonityApiError("Forbidden", 403) }, { agentId: AGENT });
    const out = await result;
    expect(out.isError).toBe(true);
    expect(out.content[0].text).toMatch(/forbidden|403/i);
    noWrites(client);
  });

  it("175-AC5 integration: a workflow that does not exist is an error too", async () => {
    const client = backend(agentRoutes());
    const { server, handlers } = fakeServer();
    registerAll(server as never, client as unknown as AxonityClient);
    const out = await handlers.get(TOOL)!({ agentId: AGENT, workflowId: WORKFLOW });
    expect(out.isError).toBe(true);
    noWrites(client);
  });

  it("175-AC5 integration: a full check calls only GET", async () => {
    const client = backend({ ...agentRoutes(), ...workflowRoutes() });
    const { server, handlers } = fakeServer();
    registerAll(server as never, client as unknown as AxonityClient);
    const out = await handlers.get(TOOL)!({ agentId: AGENT, workflowId: WORKFLOW });
    expect(out.isError).toBeFalsy();
    expect(client.get.mock.calls.length).toBeGreaterThan(10);
    noWrites(client);
  });

  it("175-AC5 unit: the description says what the tool does, not who may call it", () => {
    const { descriptions } = run(agentRoutes(), { agentId: AGENT });
    const d = descriptions.get(TOOL)!;
    expect(d).toMatch(/read-only/i);
    expect(d).not.toMatch(RIGHTS_WORDS);
  });
});

describe("175-AC6 every code element is listed for the model's judgement, against the rule of Jonathan, verbatim", () => {
  it.each([new AxonityApiError("forbidden", 403), new AxonityApiError("missing", 404), new Error("network down"), null, { document: null }])("175-AC6 incomplete toolbox is unavailable: %s", async (response) => {
    const routes = emptyAgentRoutes({
      [`/api/v1/agents/${EMPTY_AGENT}`]: { id: EMPTY_AGENT, toolIds: [], toolboxIds: ["box"] },
      "/api/v1/toolboxes/box/versions/published": response,
    });
    const map = body(await run(routes, { agentId: EMPTY_AGENT }).result);
    expect(map.unavailable).toEqual(expect.arrayContaining([expect.objectContaining({ check: "code_versus_model", status: UNAVAILABLE, reason: expect.any(String) })]));
    for (const check of ["code_versus_model", "table_not_read", "test_name"]) {
      expect(map.unavailable).toEqual(expect.arrayContaining([expect.objectContaining({ check, status: UNAVAILABLE, reason: expect.stringContaining("toolbox box") })]));
      expect(map.checked).not.toContain(check);
    }
    expect(map.material.code.note ?? "").not.toMatch(/no code elements/i);
  });

  it("175-AC3 non-string reaches cursor is incomplete", async () => {
    const routes = agentRoutes({ "/api/v1/data-tables/tb-1/reaches": { items: [], nextCursor: 42 } });
    const map = body(await run(routes, { agentId: AGENT }).result);
    expect(map.unavailable).toEqual(expect.arrayContaining([expect.objectContaining({ check: "table_not_read", tables: expect.arrayContaining(["tb-1"]) })]));
    expect(finding(map, "table_not_read").some((f: any) => f.id === "tb-1")).toBe(false);
  });
  const code = async (args: Record<string, unknown>, routes: Routes) => body(await run(routes, args).result).material.code;

  it("175-AC6 unit: tools of type function, validator and evaluator are listed, with the fixed fields; a table or connector tool is not", async () => {
    const section = await code({ agentId: AGENT }, agentRoutes());
    expect(section.status).toBe("oordeel van het model nodig");
    const names = (section.elements as any[]).map((e) => e.name).sort();
    expect(names).toEqual(["Margin gate", "Price shape", "Scraper"]);
    expect((section.elements as any[]).find((e) => e.name === "Scraper")).toEqual({
      kind: "tool",
      id: "t-code",
      name: "Scraper",
      type: "function",
      description: "Fetches the price page",
      usedBy: [],
      outcomeGoesTo: [],
    });
  });

  it("175-AC6 unit: with a workflow, the step that uses the tool and where its outcome goes are given, and a decision with an evaluator is an element", async () => {
    const section = await code({ agentId: AGENT, workflowId: WORKFLOW }, { ...agentRoutes(), ...workflowRoutes() });
    const els = section.elements as any[];
    expect(els.find((e) => e.name === "Scraper")).toMatchObject({
      usedBy: [{ stepId: "s1", stepName: "Write offer" }],
      outcomeGoesTo: [{ stepId: "s2", stepName: "Check margin" }],
    });
    const decision = els.find((e) => e.kind === "decision");
    expect(decision).toEqual({
      kind: "decision",
      id: "s2",
      name: "Check margin",
      type: "evaluator",
      description: "Routes on the margin",
      usedBy: [{ stepId: "s2", stepName: "Check margin" }],
      outcomeGoesTo: [
        { stepId: "s3", stepName: "Ask the agent" },
        { stepId: "s4", stepName: "Done" },
      ],
    });
    // A decision that the agent takes is not code.
    expect(els.some((e) => e.id === "s3")).toBe(false);
  });

  it("175-AC6 unit: the rule is Jonathan's quote, letter for letter, with its date, and nothing else: no example, no threshold", async () => {
    const section = await code({ agentId: AGENT }, agentRoutes());
    expect(section.rule).toEqual({ source: "Jonathan, 16/12/2026", text: JONATHAN });
    expect(Object.keys(section).sort()).toEqual(["elements", "rule", "status"]);
    expect(JSON.stringify(section.rule)).not.toMatch(/example|threshold|for instance|e\.g\./i);
  });

  it("175-AC6 unit: the tool decides nothing and recognises nothing: no verdict field on any element", async () => {
    const section = await code({ agentId: AGENT, workflowId: WORKFLOW }, { ...agentRoutes(), ...workflowRoutes() });
    for (const element of section.elements as any[]) {
      expect(Object.keys(element).sort()).toEqual(["description", "id", "kind", "name", "outcomeGoesTo", "type", "usedBy"]);
    }
  });

  it("175-AC6 unit: an agent without code elements says so", async () => {
    const section = await code({ agentId: EMPTY_AGENT }, emptyAgentRoutes());
    expect(section.elements).toEqual([]);
    expect(section.note).toMatch(/no code elements/i);
    expect(section.rule.text).toBe(JONATHAN);
  });

  it("175-AC6 integration: the rule of the placement map has the same quote, with its date, in one place", () => {
    expect(PLACEMENT_MAP_SECTION).toContain(JONATHAN);
    expect(PLACEMENT_MAP_SECTION).toContain("16/12/2026");
    expect(PLACEMENT_MAP_SECTION.split(JONATHAN)).toHaveLength(2);
  });

  it("175-AC6 integration: the answer takes the rule from that one place, not from a copy in the tool", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync(new URL("../src/tools/architectureCheck.ts", import.meta.url), "utf8");
    expect(source).not.toContain("guardrailed");
  });
});


// #190: Flow owns the size/name rules, including their numbers and wording.
const PLACEMENT = `/api/v1/authoring/agents/${AGENT}/placement`;
const SHAPE_CHECKS = ["size_of_activities_skills_reference_docs", "names_in_a_skill_or_activity"];
const flowPlacement = {
  agentId: AGENT,
  findings: [
    { code: "skill_too_long", element: { kind: "skill", id: "sk-1", name: "Tone" }, rule: "Live budget: 12345", message: "Flow says too long.", excerpt: null, line: null },
    { code: "activities_name_a_tool_or_field", element: { kind: "step_activities", id: "wf:step", name: "Offer / Write" }, rule: "Live names rule", message: "Move this name.", excerpt: "customer_id", line: 7 },
    { code: "future_flow_rule", element: { kind: "reference_doc", id: "rd-1", name: "News" }, rule: "A future rule", message: "Future wording.", excerpt: null, line: null },
  ],
  checked: [{ code: "skill_too_long", rule: "Live budget: 12345" }, { code: "activities_name_a_tool_or_field", rule: "Live names rule" }],
};

describe("190 Flow placement", () => {
  it("190-AC1 unit: every Flow finding and checked rule passes through verbatim, without a local budget", async () => {
    const { client, result } = run(agentRoutes({ [PLACEMENT]: flowPlacement }), { agentId: AGENT });
    const map = body(await result);
    expect(map.flowPlacement).toEqual(flowPlacement);
    for (const f of flowPlacement.findings) expect(map.findings).toContainEqual(f);
    expect(map.checked).toEqual(expect.arrayContaining(SHAPE_CHECKS));
    expect(map.unavailable.some((u: any) => SHAPE_CHECKS.includes(u.check))).toBe(false);
    expect(client.get).toHaveBeenCalledWith(PLACEMENT);
    noWrites(client);
  });

  it("190-AC1 integration: the MCP transport returns the literal Flow answer and the route is pinned as lezen", async () => {
    const backendClient = backend(agentRoutes({ [PLACEMENT]: flowPlacement }));
    const server = buildServer(backendClient as unknown as AxonityClient);
    const [a, b] = InMemoryTransport.createLinkedPair();
    const mcp = new Client({ name: "shape-probe", version: "0" });
    await server.connect(b);
    await mcp.connect(a);
    try {
      const out = await mcp.callTool({ name: TOOL, arguments: { agentId: AGENT } }) as ToolResult;
      expect(body(out).flowPlacement).toEqual(flowPlacement);
      expect(body(out).findings).toEqual(expect.arrayContaining(flowPlacement.findings));
      const route = "GET /api/v1/authoring/agents/{agent_id}/placement";
      expect(ROUTE_SHAPES[route]).toBeTypeOf("string");
      expect(TOKEN_ROUTE_CLASSES[route]?.class).toBe("lezen");
      noWrites(backendClient);
    } finally { await mcp.close(); await server.close(); }
  });

  it.each([new AxonityApiError("missing", 404), new AxonityApiError("method", 405), new AxonityApiError("failed", 500), new Error("network"), null, {}, { findings: [], checked: null }])(
    "190-AC2 unit: a missing, failed or unreadable placement is unavailable and leaves the rest intact: %s", async (answer) => {
      const { client, result } = run(agentRoutes({ [PLACEMENT]: answer }), { agentId: AGENT });
      const map = body(await result);
      expect(client.get).toHaveBeenCalledWith(PLACEMENT);
      for (const check of SHAPE_CHECKS) {
        expect(map.unavailable).toContainEqual(expect.objectContaining({ check, status: UNAVAILABLE, reason: expect.any(String) }));
        expect(map.checked).not.toContain(check);
      }
      expect(map.flowPlacement).toBeUndefined();
      expect(finding(map, "workspace_knowledge")).toHaveLength(2);
      expect(map.material.sameTopic.elements.length).toBeGreaterThan(0);
      noWrites(client);
    },
  );

  it("190-AC2 integration: a deploy without placement still offers the tool and returns the other checks", async () => {
    const { readFileSync } = await import("node:fs");
    const pin = JSON.parse(readFileSync(new URL("./fixtures/backend-contract.snapshot.json", import.meta.url), "utf8"));
    const route = "GET /api/v1/authoring/agents/{agent_id}/placement";
    pin.routes = pin.routes.filter((r: string) => r !== route);
    delete pin.routeShapes[route];
    const c = backend(agentRoutes({ "/api/v1/contract": pin }));
    const plan = await followBackendContract(c as unknown as AxonityClient, (s, client) => registerAll(s, client), { apiUrl: "https://shape.test", ignoreCache: true, log: () => {} });
    expect(plan.hidden.has(TOOL)).toBe(false);
    const server = buildServer(c as unknown as AxonityClient, plan);
    const [a, b] = InMemoryTransport.createLinkedPair();
    const mcp = new Client({ name: "old-shape-probe", version: "0" });
    await server.connect(b); await mcp.connect(a);
    try {
      expect((await mcp.listTools()).tools.some((t) => t.name === TOOL)).toBe(true);
      const map = body(await mcp.callTool({ name: TOOL, arguments: { agentId: AGENT } }) as ToolResult);
      expect(c.get).toHaveBeenCalledWith(PLACEMENT);
      expect(map.unavailable).toContainEqual(expect.objectContaining({ check: SHAPE_CHECKS[0], status: UNAVAILABLE }));
      expect(finding(map, "test_name")).toHaveLength(1);
      noWrites(c);
    } finally { await mcp.close(); await server.close(); }
  });

  it("190-AC3 unit: an empty Flow result explicitly says the shape check ran and found nothing", async () => {
    const clean = { agentId: EMPTY_AGENT, findings: [], checked: flowPlacement.checked };
    const { result } = run(emptyAgentRoutes({ [`/api/v1/authoring/agents/${EMPTY_AGENT}/placement`]: clean }), { agentId: EMPTY_AGENT });
    const map = body(await result);
    expect(map.flowPlacement).toEqual(clean);
    expect(map.checked).toEqual(expect.arrayContaining(SHAPE_CHECKS));
    expect(map.noFindings).toBe(true);
    expect(map.notes).toContain("Flow placement check ran and found no findings.");
  });
});
