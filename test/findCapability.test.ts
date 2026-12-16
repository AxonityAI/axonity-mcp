import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it, vi } from "vitest";

import type { AxonityClient } from "../src/client.js";
import { AxonityApiError } from "../src/errors.js";
import { buildServer, registerAll } from "../src/index.js";
import { buildAuthoringGuide } from "../src/resources/authoringGuide.js";
import { registerFindCapabilityTools } from "../src/tools/findCapability.js";
import { RIGHTS_WORDS } from "./rightsWords.js";

/**
 * axonity-mcp#177 — ask whether the platform can do something, with a literal
 * hit and its source. Every test name starts with `177-AC<n>`, the story and
 * the criterion it proves.
 *
 * The backend is a fake that answers by route. The tool must only GET.
 */

type Handler = (args: Record<string, unknown>) => Promise<ToolResult>;
interface ToolResult {
  isError?: boolean;
  content: { text: string }[];
}
type Routes = Record<string, unknown>;

const CONTRACT_ROUTE = "/api/v1/authoring/entity-contracts";
const SPEC_ROUTE = "/api/v1/workflows/operations";
const TOOLS_ROUTE = "/api/v1/system-tools";

function backend(routes: Routes) {
  const answer = async (path: string) => {
    const hit = routes[path];
    if (hit === undefined) throw new AxonityApiError(`No route ${path}`, 404);
    if (hit instanceof Error) throw hit;
    return hit;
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

/** The sources of the hits, in order, each once: a source may hold several hits. */
const sourcesOf = (out: Record<string, any>): string[] => [...new Set<string>(out.hits.map((h: any) => h.source))];

const body = (r: ToolResult) => JSON.parse(r.content[0].text) as Record<string, any>;

const CONTRACT = {
  kinds: ["tool", "agent"],
  contracts: {
    tool: {
      create: [{ name: "implementation", description: "How the tool runs; a connector declares its effect." }],
      publish: { rules: [{ code: "connector_effect_missing", message: "A connector must declare implementation.effect" }] },
    },
    agent: { create: [{ name: "persona", description: "Who the agent is" }] },
  },
  rulesVersion: "c0ffee",
};

const SPEC = {
  rulesVersion: "a1b2c3",
  operations: [{ type: "add_step", description: "Add a step to the workflow." }],
  stepTypes: [{ type: "agent", authorable: true, description: "Runs an agent" }],
  triggerTypes: [{ typeId: "schedule", description: "Runs on a schedule" }],
  stepSettings: {
    agent: [{ name: "max_output_attempts", rule: "a whole number of at least 1, or left out for no limit" }],
    decision: [],
  },
};

const SYSTEM_TOOLS = [
  { id: "web_search", label: "Web search", description: "Search the web for a page", category: "research" },
  { id: "read_excel", label: "Read Excel", description: "Read a spreadsheet file", category: "files" },
];

function allRoutes(extra: Routes = {}): Routes {
  return { [CONTRACT_ROUTE]: CONTRACT, [SPEC_ROUTE]: SPEC, [TOOLS_ROUTE]: SYSTEM_TOOLS, ...extra };
}

function run(routes: Routes, args: Record<string, unknown>) {
  const client = backend(routes);
  const { server, handlers, descriptions } = fakeServer();
  registerFindCapabilityTools(server as never, client as unknown as AxonityClient);
  return { client, descriptions, result: handlers.get("find_capability")!(args) };
}

describe("177-AC1 a literal hit comes back with its source, path and matching words", () => {
  it("177-AC1 unit: the step setting of 14/12 is found in the step settings, case-insensitively", async () => {
    const { client, result } = run(allRoutes(), { query: "Max_Output_Attempts" });
    const out = body(await result);

    expect(out.found).toBe(true);
    const hit = out.hits.find((h: any) => h.path === "stepSettings.agent[0].name");
    expect(hit).toMatchObject({
      source: "get_workflow_authoring_spec",
      matched: ["Max_Output_Attempts"],
      text: "max_output_attempts",
    });
    noWrites(client);
  });

  it("177-AC1 unit: a hit in each source, in the order of the sources, each with the words that fitted", async () => {
    const { result } = run(allRoutes(), { query: "effect schedule spreadsheet" });
    const out = body(await result);

    expect(sourcesOf(out)).toEqual(["get_entity_authoring_contract", "get_workflow_authoring_spec", "list_system_tools"]);
    // the description, the rule's code and the rule's message all say "effect"
    expect(out.hits.filter((h: any) => h.source === "get_entity_authoring_contract")).toHaveLength(3);
    const contractHit = out.hits.find((h: any) => h.path.startsWith("contracts.tool.create"));
    expect(contractHit.matched).toEqual(["effect"]);
    expect(out.hits.find((h: any) => h.path === "triggerTypes[0].description")).toMatchObject({
      source: "get_workflow_authoring_spec",
      matched: ["schedule"],
    });
    expect(out.hits.find((h: any) => h.source === "list_system_tools")).toMatchObject({
      path: "[1].description",
      matched: ["spreadsheet"],
    });
  });

  it("177-AC1 unit: a word fits a key, and a key hit has no text of its own", async () => {
    const out = body(await run(allRoutes(), { query: "decision" }).result);
    expect(out.hits).toEqual([
      { source: "get_workflow_authoring_spec", path: "stepSettings.decision", matched: ["decision"] },
    ]);
    const top = body(await run(allRoutes(), { query: "operations" }).result);
    expect(top.hits[0]).toEqual({ source: "get_workflow_authoring_spec", path: "operations", matched: ["operations"] });
  });

  it("177-AC1 unit: nothing is stemmed or reworded", async () => {
    const none = body(await run(allRoutes(), { query: "personas" }).result);
    expect(none.found).toBe(false);
    const one = body(await run(allRoutes(), { query: "persona" }).result);
    expect(one.hits.map((h: any) => h.path)).toContain("contracts.agent.create[0].name");
  });

  it("177-AC1 unit: asking for stepSettings itself, or one of its settings, gives a hit against an answer that carries stepSettings", async () => {
    const byName = body(await run(allRoutes(), { query: "stepSettings" }).result);
    expect(byName.found).toBe(true);
    expect(byName.hits).toContainEqual({
      source: "get_workflow_authoring_spec",
      path: "stepSettings",
      matched: ["stepSettings"],
    });
    expect(byName.message).not.toMatch(/nothing found/i);

    const bySetting = body(await run(allRoutes(), { query: "max_output_attempts" }).result);
    expect(bySetting.hits.map((h: any) => h.path)).toContain("stepSettings.agent[0].name");
  });

  it("177-AC1 unit: every hit is given, however many; none drops silently and none is cut short", async () => {
    const many = Array.from({ length: 80 }, (_, i) => ({ id: `the_${i}`, description: `the tool ${i}` }));
    const long = "x".repeat(500) + " needle " + "y".repeat(500);
    const routes = allRoutes({ [TOOLS_ROUTE]: [...many, { id: "read_excel", description: "excel", note: long }] });
    const out = body(await run(routes, { query: "the excel needle" }).result);

    // 80 ids + 80 descriptions say "the"; the one true hit on "excel" must still be there
    expect(out.hits.filter((h: any) => h.source === "list_system_tools" && h.matched.includes("the")).length).toBeGreaterThanOrEqual(160);
    expect(out.hits.some((h: any) => h.matched.includes("excel"))).toBe(true);
    expect(out).not.toHaveProperty("omitted");
    const needle = out.hits.find((h: any) => h.matched.includes("needle"));
    expect(needle.text).toBe(long);
    expect(out.message).toMatch(new RegExp(`^${out.hits.length} hits`));
  });

  it("177-AC1 unit: it searches the sources it names and its description says only what it does", () => {
    const { descriptions } = run(allRoutes(), { query: "x" });
    const d = descriptions.get("find_capability")!;
    for (const source of ["get_entity_authoring_contract", "get_workflow_authoring_spec", "list_system_tools"]) {
      expect(d).toContain(source);
    }
    expect(d).not.toMatch(RIGHTS_WORDS);
    // it says what the tool does, not how to use it
    expect(d).not.toMatch(/e\.g\.|give the words|you would expect/i);
  });

  it("177-AC1 integration: registered with the other tools, asking only the three existing routes, reading only", async () => {
    const client = backend(allRoutes());
    const { server, handlers } = fakeServer();
    registerAll(server as never, client as unknown as AxonityClient);
    const out = body(await handlers.get("find_capability")!({ query: "max_output_attempts" }));

    expect(out.hits.length).toBeGreaterThan(0);
    expect(client.get.mock.calls.map(([path]) => path).sort()).toEqual([CONTRACT_ROUTE, SPEC_ROUTE, TOOLS_ROUTE].sort());
    noWrites(client);
  });

  it("177-AC1 end-to-end: through the MCP layer an agent gets the hit with its source", async () => {
    const client = backend(allRoutes());
    const server = buildServer(client as unknown as AxonityClient);
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    const mcp = new Client({ name: "probe", version: "0.0.0" });
    await mcp.connect(clientSide);

    expect((await mcp.listTools()).tools.map((t) => t.name)).toContain("find_capability");
    const out = (await mcp.callTool({ name: "find_capability", arguments: { query: "retry max_output_attempts" } })) as ToolResult;
    expect(out.isError).toBeFalsy();
    const answer = JSON.parse(out.content[0].text);
    expect(answer.hits[0]).toMatchObject({ source: "get_workflow_authoring_spec", path: "stepSettings.agent[0].name" });
    noWrites(client);
  });
});

describe("177-AC2 no hit is said as nothing found, never as 'cannot'", () => {
  it("177-AC2 unit: the answer names the sources it searched and says nothing was found", async () => {
    const { client, result } = run(allRoutes(), { query: "teleport" });
    const out = body(await result);

    expect(out.found).toBe(false);
    expect(out.hits).toEqual([]);
    expect(out.searched).toEqual([
      "get_entity_authoring_contract",
      "get_workflow_authoring_spec",
      "get_workflow_authoring_spec: stepSettings",
      "list_system_tools",
    ]);
    expect(out.message).toMatch(/nothing found/i);
    expect(out.message).toContain("get_entity_authoring_contract");
    expect(JSON.stringify(out)).not.toMatch(/cannot|can't|can not|not possible|impossible|unable/i);
    noWrites(client);
  });

  it("177-AC2 unit: a deploy without step settings names them as a source that was not searched", async () => {
    const { stepSettings: _gone, ...specWithout } = SPEC;
    const { result } = run(allRoutes({ [SPEC_ROUTE]: specWithout }), { query: "teleport" });
    const out = body(await result);

    expect(out.found).toBe(false);
    expect(out.searched).not.toContain("get_workflow_authoring_spec: stepSettings");
    expect(out.notSearched).toEqual([
      expect.objectContaining({ source: "get_workflow_authoring_spec: stepSettings" }),
    ]);
    expect(out.message).toContain("stepSettings");
  });

  it("177-AC2 integration: nothing found through the registered tool", async () => {
    const client = backend(allRoutes());
    const { server, handlers } = fakeServer();
    registerAll(server as never, client as unknown as AxonityClient);
    const r = await handlers.get("find_capability")!({ query: "teleport" });
    expect(r.isError).toBeFalsy();
    expect(body(r).found).toBe(false);
    noWrites(client);
  });
});

describe("177-AC3 a source that cannot be read is named, the other hits stay", () => {
  it("177-AC3 unit: the contract route answers 404, the hits of the other sources stay", async () => {
    const { client, result } = run(allRoutes({ [CONTRACT_ROUTE]: undefined }), { query: "max_output_attempts web" });
    const out = body(await result);

    expect(out.notSearched).toEqual([
      expect.objectContaining({ source: "get_entity_authoring_contract", reason: expect.stringContaining("404") }),
    ]);
    expect(out.searched).not.toContain("get_entity_authoring_contract");
    expect(sourcesOf(out)).toEqual(["get_workflow_authoring_spec", "list_system_tools"]);
    expect(out.message).toContain("get_entity_authoring_contract");
    noWrites(client);
  });

  it("177-AC3 unit: a server error on the system tools is named, the spec hit stays", async () => {
    const { result } = run(allRoutes({ [TOOLS_ROUTE]: new AxonityApiError("boom", 500) }), { query: "max_output_attempts" });
    const out = body(await result);

    expect(out.notSearched).toEqual([expect.objectContaining({ source: "list_system_tools", reason: expect.stringContaining("boom") })]);
    expect(out.hits.length).toBeGreaterThan(0);
  });

  it("177-AC3 unit: with every source down the answer lists all three and does not claim to have searched", async () => {
    const { result } = run({}, { query: "anything" });
    const out = body(await result);

    expect(out.found).toBe(false);
    expect(out.searched).toEqual([]);
    expect(out.notSearched.map((n: any) => n.source)).toEqual([
      "get_entity_authoring_contract",
      "get_workflow_authoring_spec",
      "list_system_tools",
    ]);
    expect(out.message).not.toMatch(/nothing found in/i);
  });

  it("177-AC3 unit: a source that answers with an empty body is named, not dropped", async () => {
    const { result } = run(allRoutes({ [TOOLS_ROUTE]: null }), { query: "max_output_attempts" });
    const none = body(await run(allRoutes({ [TOOLS_ROUTE]: null }), { query: "teleport" }).result);
    const out = body(await result);

    expect(out.searched).not.toContain("list_system_tools");
    expect(out.notSearched).toEqual([expect.objectContaining({ source: "list_system_tools", reason: expect.stringMatching(/empty/i) })]);
    expect(out.hits.length).toBeGreaterThan(0);
    expect(none.message).toContain("list_system_tools");
  });

  it("177-AC3 integration: through the registered tool a broken source leaves the rest, and nothing is written", async () => {
    const client = backend(allRoutes({ [SPEC_ROUTE]: new AxonityApiError("down", 503) }));
    const { server, handlers } = fakeServer();
    registerAll(server as never, client as unknown as AxonityClient);
    const r = await handlers.get("find_capability")!({ query: "effect" });
    const out = body(r);

    expect(r.isError).toBeFalsy();
    expect(out.notSearched[0].source).toBe("get_workflow_authoring_spec");
    expect(out.hits.every((h: any) => h.source === "get_entity_authoring_contract")).toBe(true);
    expect(out.hits.length).toBeGreaterThan(0);
    noWrites(client);
  });
});

describe("177-AC4 the build guide says: never 'cannot' without the failed call and a quoted contract", () => {
  const down = { get: async () => { throw new Error("no route"); } } as unknown as AxonityClient;

  it("177-AC4 unit: the working method carries the rule and points to find_capability", async () => {
    const guide = await buildAuthoringGuide(down);
    expect(guide).toMatch(/never say[^.]*cannot[^.]*without[^.]*failed call[^.]*quoted contract/i);
    expect(guide).toContain("find_capability");
  });

  it("177-AC4 unit: the prompt build-or-change-agent carries the same text", async () => {
    const server = buildServer(down);
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    const mcp = new Client({ name: "probe", version: "0.0.0" });
    await mcp.connect(clientSide);
    const got = await mcp.getPrompt({ name: "build-or-change-agent", arguments: {} });
    const text = got.messages.map((m) => (m.content as { text: string }).text).join("\n");
    expect(text).toMatch(/never say[^.]*cannot[^.]*without[^.]*failed call[^.]*quoted contract/i);
  });
});
