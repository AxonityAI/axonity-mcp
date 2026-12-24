/**
 * #3693 — every tool says whether it only reads or also writes, so a client
 * can put the two in separate groups and ask before a write.
 *
 * The classification is by bewerking: the generator's list and read bewerkingen
 * read, every other bewerking writes, and each tool the generator does not
 * make has its own rule in `SPECIAL_RULES`. A tool the classifier does not
 * know is never read — an unclassified write in the read group is the one
 * mistake this story exists to prevent, so the default is the write side.
 *
 * The unit tests drive `annotationsFor` directly; the integration tests read
 * `tools/list` from the real registration, on stdio and hosted, through the
 * SDK's own client over an in-memory transport.
 */

import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { describe, afterAll, beforeAll, expect, it, vi } from "vitest";
import { z } from "zod";

import { ANSWER_LIMIT, withAnswerLimit } from "../src/answerLimit.js";
import type { AxonityClient } from "../src/client.js";
import { followBackendContract, matchesRoute } from "../src/contract.js";
import { type HostedServer, startHostedServer } from "../src/http.js";
import { SERVER_INSTRUCTIONS } from "../src/instructions.js";
import {
  ENTITIES,
  HOSTED_SURFACE,
  VERSIONED,
  buildServer,
  registerAll,
  registerHosted,
  SERVER_INFO,
} from "../src/index.js";
import { ROUTE_SHAPES } from "../src/generated/routeShapes.js";
import { type RegisteredTool, recordTools, routesPerTool } from "../src/routeClasses.js";
import { withInputLayer } from "../src/toolInput.js";
import {
  READS,
  WRITES,
  annotationsFor,
  SPECIAL_RULES,
  withToolAnnotations,
} from "../src/toolAnnotations.js";
import { registerEntityTools } from "../src/tools/register.js";
import { registerVersionTools } from "../src/tools/versions.js";
import { registerExecutionTools } from "../src/tools/validation.js";

/** The tools the generator makes, live: the entity families and their versions, aliases included. */
function generatedTools(): string[] {
  const client = {} as never;
  const recorded = recordTools((server, client) => {
    for (const def of ENTITIES) registerEntityTools(server as never, client, def);
    for (const def of VERSIONED) registerVersionTools(server as never, client, def);
  }, client);
  return recorded.map((tool) => tool.name);
}

/** A backend that answers every call from `answers`, keyed by path: registration asks for nothing else. */
function fakeBackend(answers: Record<string, unknown> = {}) {
  const at = (path: string) => answers[path.split("?")[0]] ?? {};
  return {
    get: vi.fn(async (path: string) => at(path)),
    post: vi.fn(async (path: string) => at(path)),
    put: vi.fn(async () => ({})),
    patch: vi.fn(async () => ({})),
    del: vi.fn(async () => ({})),
  };
}

/** The local server over an in-memory transport, against a backend that answers from `answers`. */
async function stdioClient(answers: Record<string, unknown> = {}) {
  const backend = fakeBackend(answers);
  const server = buildServer(backend as unknown as AxonityClient);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: "probe", version: "0.0.0" });
  await client.connect(clientSide);
  return { client, backend, done: async () => { await client.close(); await server.close(); } };
}

type Listed = { name: string; description?: string; annotations?: Record<string, unknown>; inputSchema?: Record<string, unknown> & { properties?: Record<string, unknown> } };

/** `tools/list` of the local server. */
async function stdioList(answers?: Record<string, unknown>): Promise<Listed[]> {
  const { client, done } = await stdioClient(answers);
  try {
    return (await client.listTools()).tools as Listed[];
  } finally {
    await done();
  }
}

/** The hosted registration, as recorded data — the same tools `replay` serves. */
function hostedTools(): RegisteredTool[] {
  return recordTools((server, client) => registerHosted(server, client), {} as never);
}

/**
 * What the story asks per tool: the list and read bewerkingen (and the tools
 * beside them that only read, all GET) are read-only; every other tool writes.
 * Written out here in names, independently of the classifier it checks.
 */
const EXTRA_READS = new Set([
  "axonity_conventions",
  "axonity_semantic_conventions",
  "check_release_readiness",
  "count_data_table_rows",
  "export_task_queue",
  "find_capability",
  "publish_approvals_summary",
  "review_agent_architecture",
  "search_knowledge_graph",
  "trash_summary",
]);
const expectedOf = (name: string) =>
  /^(list_|read_|get_)/.test(name) || EXTRA_READS.has(name) ? READS : WRITES;

describe("3693-AC1 unit — classification per bewerking, per special tool, and the unknown tool", () => {
  it("marks the generator's list and read bewerkingen as read and every other bewerking as write", () => {
    const read = ["list_workflows", "read_workflow", "read_workflow_published", "list_workflow_versions",
      "read_workflow_version", "list_deleted_workflows", "list_flows", "read_flow"];
    for (const name of read) expect(annotationsFor(name), name).toEqual(READS);
    const write = ["create_workflow", "update_workflow", "delete_workflow", "restore_workflow",
      "discard_workflow_draft", "archive_workflow", "unarchive_workflow", "request_publish_workflow",
      "restore_workflow_version", "delete_workflow_version", "restore_deleted_workflow_version",
      "create_workflow_major_version", "ensure_workflow_major_version", "name_workflow_major_version"];
    for (const name of write) expect(annotationsFor(name), name).toEqual(WRITES);
  });

  it("gives the tools the story names their own rule: they modify, so they write", () => {
    const write = ["execute_stored_connector", "start_workflow_run", "run_cron_schedule_now",
      "answer_run_question", "complete_run_step", "send_run_message"];
    for (const name of write) expect(annotationsFor(name), name).toEqual(WRITES);
  });

  it("never marks a tool the generator does not know as read", () => {
    expect(annotationsFor("mystery_tool")).toEqual(WRITES);
    expect(annotationsFor("list_mystery")).toEqual(WRITES);
    expect(annotationsFor("read_mystery_published")).toEqual(WRITES);
  });

  it("gives exactly the tools the generator does not make a rule of their own", () => {
    const generated = new Set(generatedTools());
    const specials = hostedTools().map((tool) => tool.name).filter((name) => !generated.has(name));
    expect(Object.keys(SPECIAL_RULES).sort()).toEqual([...new Set(specials)].sort());
  });
});

describe("3693-AC1 integration — tools/list of the real registration annotates every tool", () => {
  it("gives every tool the annotation its bewerking says, and none is left without one", async () => {
    const tools = await stdioList();
    expect(tools.length).toBeGreaterThan(400);
    const unannotated = tools.filter(
      (tool) =>
        !tool.annotations ||
        typeof tool.annotations.readOnlyHint !== "boolean" ||
        typeof tool.annotations.destructiveHint !== "boolean",
    );
    expect(unannotated.map((tool) => tool.name)).toEqual([]);
    const wrong = tools.filter((tool) => JSON.stringify(tool.annotations) !== JSON.stringify(expectedOf(tool.name)));
    expect(wrong.map((tool) => `${tool.name}: ${JSON.stringify(tool.annotations)}`)).toEqual([]);
  });
});

/**
 * The two reads that take their filter in a body, in the words of the AC2 line:
 * Flow gives them no GET form, so their POST is a read's route, not a write's.
 * The exception stays at exactly these two (the team leader's decision on
 * review ronde 1 of #3693), each because Flow's own code shows the route
 * writes nothing (axonity-flow `origin/main`, `b0d52ad6a`):
 *
 * - `POST /api/v1/measures/rows` — `backend/src/modules/insights/routes/measures.py:175`,
 *   `top_rows`: "The first rows of a published dynamic table in an order — a
 *   list tile." It runs one SELECT with a windowed COUNT and writes nothing
 *   (`backend/src/modules/insights/repositories/measure_query_repository.py:1814`,
 *   `top_rows`: `WITH source … SELECT *, COUNT(*) OVER () AS matched`).
 * - `POST /api/v1/tools/{tool_id}/execute-connector-read` — `backend/src/routes/sandbox.py:155`,
 *   `execute_stored_read_connector_endpoint`: Flow refuses a connector whose
 *   effect is not `reads` before anything is sent
 *   (`backend/src/services/tool_execution_service.py:270`), so only a connector
 *   Flow itself classifies as reading can run here (axonity-flow#3694).
 *
 * Any OTHER non-GET route under a read mark fails the AC2 line; the mutation
 * control in the describe below proves it over the real registration.
 */
const READS_WITH_BODY = [
  "POST /api/v1/measures/rows",
  "POST /api/v1/tools/{tool_id}/execute-connector-read",
];

/** The AC2 violations: a tool marked read that calls a route that writes. */
const readRouteViolations = (
  tools: Iterable<{ name: string; calls: { method: string; path: string }[] }>,
  classify: (name: string) => typeof READS | typeof WRITES = annotationsFor,
) => {
  const wrong: string[] = [];
  for (const tool of tools) {
    if (classify(tool.name) !== READS) continue;
    for (const call of tool.calls) {
      if (call.method === "GET" || READS_WITH_BODY.some((route) => matchesRoute(call, route))) continue;
      wrong.push(`${tool.name}: ${call.method} ${call.path}`);
    }
  }
  return wrong;
};

describe("3693-AC2 — a tool marked read calls no route that writes", () => {
  it("no tool of the whole registration marked read calls a writing route, beside the two body-taking reads", async () => {
    const routes = await routesPerTool((server, client) => registerAll(server, client));
    const wrong = readRouteViolations([...routes].map(([name, calls]) => ({ name, calls: calls as { method: string; path: string }[] })));
    expect(wrong).toEqual([]);
  });

  it("the check names the tool and the route: a tool deliberately marked read with a POST route is flagged", () => {
    // The negative control: without it, an empty `wrong` could also mean a check that looks at nothing.
    // `list_workflows` is genuinely read (its own calls are GET), so a POST route under that name is a violation.
    const wrong = readRouteViolations([
      { name: "list_workflows", calls: [{ method: "POST", path: "/api/v1/workflow-rows-copy" }] },
    ]);
    expect(wrong).toEqual(["list_workflows: POST /api/v1/workflow-rows-copy"]);
  });

  it("the two body-taking reads pass the line by their own routes", () => {
    const wrong = readRouteViolations([
      { name: "list_measure_rows", calls: [{ method: "POST", path: "/api/v1/measures/rows" }] },
      { name: "read_stored_connector", calls: [{ method: "POST", path: "/api/v1/tools/t-1/execute-connector-read" }] },
    ]);
    expect(wrong).toEqual([]);
  });

  it("the mutation control: a classifier that marks one more POST tool read is flagged over the real registration", async () => {
    // The AC2 line must fail for ANY other non-GET route a read mark lands on.
    // The mutation marks `create_workflow` — POST /api/v1/workflows, a genuine
    // write — read, and runs the check over the real registration: the
    // violation is named, tool and route, and it is the only one.
    const routes = await routesPerTool((server, client) => registerAll(server, client));
    const tools = [...routes].map(([name, calls]) => ({ name, calls: calls as { method: string; path: string }[] }));
    const asRead = (name: string) => (name === "create_workflow" ? READS : annotationsFor(name));
    expect(readRouteViolations(tools, asRead)).toEqual(["create_workflow: POST /api/v1/workflows"]);
  });
});

/**
 * The pinned basis of the surface: what origin/main (`58a73fb9`, before the
 * annotations) served on both transports, recorded with
 * `scripts/dump-tools-list.mjs` — name, description and input schema per
 * tool. AC3's promise is that the annotations change nothing else, so every
 * tool of the basis must be served unchanged, and the one tool this story
 * adds is named up front: nothing else may arrive.
 */
type BaselineTool = { name: string; description?: string; inputSchema?: Listed["inputSchema"] };
const BASELINE = JSON.parse(
  readFileSync(fileURLToPath(new URL("./fixtures/tools-list.baseline.json", import.meta.url)), "utf8"),
) as { provenance: { commit: string }; stdio: BaselineTool[]; hosted: BaselineTool[] };
const NEW_TOOLS = ["read_stored_connector", "check_release_readiness"];

/** Key-order-blind JSON, so only a schema's content decides equality. */
const canonical = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
};

/** What the served list changed against the basis: a tool gone, a name changed (gone + new), re-described or re-schemed. */
const regressionsOf = (basis: BaselineTool[], served: Listed[]): string[] => {
  const byName = new Map(served.map((tool) => [tool.name, tool]));
  const wrong: string[] = [];
  for (const old of basis) {
    const now = byName.get(old.name);
    if (!now) {
      wrong.push(`${old.name}: gone`);
      continue;
    }
    if (now.description !== old.description) wrong.push(`${old.name}: description`);
    if (canonical(now.inputSchema) !== canonical(old.inputSchema)) wrong.push(`${old.name}: schema`);
  }
  const known = new Set([...basis.map((tool) => tool.name), ...NEW_TOOLS]);
  for (const name of byName.keys()) if (!known.has(name)) wrong.push(`${name}: new`);
  return wrong;
};

describe("3693-AC3 — the annotations change nothing else about the tool", () => {
  it("the layer adds the annotations and nothing else: name, description, schema and handler pass through unchanged", () => {
    const calls: { args: unknown[] }[] = [];
    const sink = { tool: (...args: unknown[]) => { calls.push({ args }); } };
    const shape = { a: z.string().optional() };
    const description = "What the tool does.";
    const handler = async () => ({ content: [{ type: "text", text: "{}" }] });
    withToolAnnotations(sink as never).tool("update_thing", description, shape, handler);
    expect(calls.length).toBe(1);
    const [name, givenDescription, givenShape, annotations, givenHandler] = calls[0].args as [string, string, unknown, unknown, unknown];
    expect(name).toBe("update_thing");
    expect(givenDescription).toBe(description);
    expect(givenShape).toBe(shape);
    expect(annotations).toEqual(WRITES);
    expect(givenHandler).toBe(handler);
  });

  it("against the registration without the layer: name, description and schema stay as they were, only the annotations are new", async () => {
    // The same layers buildServer uses, minus withToolAnnotations: everything
    // else in the two lists must be equal, so the layer is the only difference.
    const backend = fakeBackend();
    const bare = new McpServer(SERVER_INFO, { instructions: SERVER_INSTRUCTIONS });
    registerAll(withAnswerLimit(withInputLayer(bare, backend as unknown as AxonityClient, new Map())), backend as unknown as AxonityClient);
    const [bareSide, bareServerSide] = InMemoryTransport.createLinkedPair();
    await bare.connect(bareServerSide);
    const bareClient = new Client({ name: "probe", version: "0.0.0" });
    await bareClient.connect(bareSide);
    try {
      const without = (await bareClient.listTools()).tools as Listed[];
      const withLayer = await stdioList();
      expect(withLayer.map((tool) => tool.name)).toEqual(without.map((tool) => tool.name));
      expect(withLayer.length).toBeGreaterThan(400);
      for (let i = 0; i < without.length; i++) {
        expect(withLayer[i].description, withLayer[i].name).toBe(without[i].description);
        expect(JSON.stringify(withLayer[i].inputSchema), withLayer[i].name).toBe(JSON.stringify(without[i].inputSchema));
        expect(withLayer[i].annotations, withLayer[i].name).toEqual(expectedOf(withLayer[i].name));
        expect(without[i].annotations, without[i].name).toBeUndefined();
      }
    } finally {
      await bareClient.close();
      await bare.close();
    }
  });
});

describe("3693-AC3 regression — both transports serve the pinned basis of origin/main, plus declared new tools", () => {
  it("the local list keeps the name, description and schema of every tool of the basis", async () => {
    expect(regressionsOf(BASELINE.stdio, await stdioList())).toEqual([]);
  });

  it("the comparison catches a mutation in name, description and schema", async () => {
    // The control, beside the pinned comparison: an empty `wrong` could also
    // mean a comparison that looks at nothing. Each mutation of the served
    // list — a name, a description, a schema — must be caught, by name.
    const served = await stdioList();
    const withName = served.map((tool) =>
      tool.name === "update_workflow" ? { ...tool, name: "update_workflows" } : tool,
    );
    expect(regressionsOf(BASELINE.stdio, withName)).toEqual(["update_workflow: gone", "update_workflows: new"]);
    const withDescription = served.map((tool) =>
      tool.name === "update_workflow" ? { ...tool, description: `${tool.description} More.` } : tool,
    );
    expect(regressionsOf(BASELINE.stdio, withDescription)).toEqual(["update_workflow: description"]);
    const withSchema = served.map((tool) =>
      tool.name === "update_workflow"
        ? { ...tool, inputSchema: { ...tool.inputSchema, properties: {} } }
        : tool,
    );
    expect(regressionsOf(BASELINE.stdio, withSchema)).toEqual(["update_workflow: schema"]);
  });
});

/** A long page of runs, the shape of `Page_RunSummary_` in the pinned snapshot. */
const WORKFLOW = "5b0f6f0e-3a43-4d1e-9a7e-0c6a1f6a9c11";
const longRunPage = () => ({
  items: Array.from({ length: 60 }, (_, i) => ({
    id: `run-${i}`,
    workflowId: WORKFLOW,
    name: `Run ${i} ${"w".repeat(1_000)}`,
    status: "succeeded",
  })),
  nextCursor: null,
  pageSize: 60,
  hasMore: false,
});

const READ_CONNECTOR = "/api/v1/tools/c-read/execute-connector-read";
const ACT_CONNECTOR = "/api/v1/tools/c-act/execute-connector-read";
/** What Flow says in its own words when the read route meets a connector that writes. */
const ACT_REFUSAL = "This connector's act writes. Only a connector whose act reads can be read through this route.";

/**
 * The hosted connector, over real HTTP, against a fake API that answers the
 * routes the tests call: the long run page (AC4), the read of a connector that
 * reads and the refusal of one that writes (AC5). Started once for the file.
 */
describe("3693 hosted — the same tools on the hosted route", () => {
  let api: Server;
  let hosted: HostedServer;
  let client: Client;

  beforeAll(async () => {
    api = createServer(async (req: IncomingMessage, res) => {
      const path = (req.url ?? "").split("?")[0];
      for await (const _ of req) {
        /* drain */
      }
      if (path === ACT_CONNECTOR) {
        res.writeHead(422, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ detail: ACT_REFUSAL }));
        return;
      }
      const answers: Record<string, unknown> = {
        [`/api/v1/workflows/${WORKFLOW}/runs`]: longRunPage(),
        [READ_CONNECTOR]: { rows: [{ id: "r-1", name: "Row one" }] },
      };
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(answers[path] ?? {}));
    });
    await new Promise<void>((r) => api.listen(0, "127.0.0.1", () => r()));
    hosted = await startHostedServer({
      apiUrl: `http://127.0.0.1:${(api.address() as AddressInfo).port}`, port: 0, maxInFlight: 4, maxQueued: 64,
      maxInFlightPerToken: 100, maxQueuedPerToken: 100, maxLargeBodies: 100, largeBodyBytes: 512 * 1024,
      maxBodyBytes: 1024 * 1024, maxStructure: 100_000, maxStructureInFlight: 1_000_000, apiTimeoutMs: 10_000,
      serverInfo: SERVER_INFO, register: registerHosted, ...HOSTED_SURFACE, log: () => {},
    });
    client = new Client({ name: "t", version: "0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${hosted.port}/mcp`), {
        requestInit: { headers: { Authorization: "Bearer axp_hosted" } },
      }),
    );
  });
  afterAll(async () => {
    await client.close();
    await hosted.close();
    await new Promise<void>((r) => api.close(() => r()));
  });

  it("3693-AC3 the hosted list replays the recorded tools, with the same annotations as the local list", async () => {
    // The hosted registration rewrites the descriptions of the run tools that
    // behave differently hosted (`triggerInputPath`), so the list is not the
    // local one verbatim — the claim of AC3 is what the annotations change:
    // every tool keeps the rule of its bewerking, and what `replay` serves is
    // what `recordTools` recorded, with the annotations the record stored.
    const remote = (await client.listTools()).tools as Listed[];
    const local = await stdioList();
    const byName = new Map(local.map((tool) => [tool.name, tool]));
    const recorded = new Map(hostedTools().map((tool) => [tool.name, tool]));
    expect(remote.map((tool) => tool.name)).toEqual(local.map((tool) => tool.name));
    for (const tool of remote) {
      expect(tool.annotations, tool.name).toEqual(byName.get(tool.name)!.annotations);
      expect(tool.description, tool.name).toBe(recorded.get(tool.name)!.description);
    }
  });

  it("3693-AC3 the hosted list keeps the name, description and schema of every tool of the basis", async () => {
    expect(regressionsOf(BASELINE.hosted, (await client.listTools()).tools as Listed[])).toEqual([]);
  });

  it("3693-AC4 a long list answer still comes in parts with a cursor, hosted, with the annotations on the tool", async () => {
    const tools = new Map((await client.listTools()).tools.map((t) => [t.name, t]));
    expect(tools.get("list_workflow_runs")!.annotations).toEqual(READS);
    const first = (await client.callTool({ name: "list_workflow_runs", arguments: { workflowId: WORKFLOW } })) as
      { content: { text?: string }[] };
    const text = first.content.map((c) => c.text ?? "").join("\n");
    expect(text.length).toBeLessThanOrEqual(ANSWER_LIMIT);
    const part = JSON.parse(text) as { hasMore: boolean; nextCursor: string };
    expect(part.hasMore).toBe(true);
    expect(part.nextCursor).toMatch(/^mcp1\./);
    const second = (await client.callTool({
      name: "list_workflow_runs", arguments: { workflowId: WORKFLOW, cursor: part.nextCursor },
    })) as { isError?: boolean; content: { text?: string }[] };
    expect(second.isError).toBeFalsy();
    expect(JSON.parse(second.content.map((c) => c.text ?? "").join("\n"))).toMatchObject({ hasMore: false });
  });

  it("3693-AC5 the read tool reads through a connector that reads, and the backend's refusal reaches the caller in Flow's words", async () => {
    const read = (await client.callTool({
      name: "read_stored_connector", arguments: { toolId: "c-read", inputParams: { limit: 10 } },
    })) as { isError?: boolean; content: { text?: string }[] };
    expect(read.isError, JSON.stringify(read)).toBeFalsy();
    expect(read.content.map((c) => c.text ?? "").join("\n")).toContain("r-1");
    const refused = (await client.callTool({
      name: "read_stored_connector", arguments: { toolId: "c-act" },
    })) as { isError?: boolean; content: { text?: string }[] };
    expect(refused.isError).toBeTruthy();
    expect(refused.content.map((c) => c.text ?? "").join("\n")).toContain(ACT_REFUSAL);
  });
});

describe("3693-AC4 — the answer limit holds on the local route too, with the annotations on the tool", () => {
  it("a long list answer comes in parts with a cursor, with the annotations on the tool", async () => {
    const { client, backend, done } = await stdioClient({ [`/api/v1/workflows/${WORKFLOW}/runs`]: longRunPage() });
    try {
      const tools = new Map((await client.listTools()).tools.map((t) => [t.name, t]));
      expect(tools.get("list_workflow_runs")!.annotations).toEqual(READS);
      const first = (await client.callTool({ name: "list_workflow_runs", arguments: { workflowId: WORKFLOW } })) as
        { content: { text?: string }[] };
      const text = first.content.map((c) => c.text ?? "").join("\n");
      expect(text.length).toBeLessThanOrEqual(ANSWER_LIMIT);
      const part = JSON.parse(text) as { hasMore: boolean; nextCursor: string; items: unknown[] };
      expect(part.hasMore).toBe(true);
      expect(part.nextCursor).toMatch(/^mcp1\./);
      expect(part.items.length).toBeLessThan(60);
      let cursor = part.nextCursor;
      let seen = part.items.length;
      for (let i = 0; i < 40 && cursor !== undefined; i++) {
        const next = (await client.callTool({
          name: "list_workflow_runs", arguments: { workflowId: WORKFLOW, cursor },
        })) as { content: { text?: string }[] };
        const nextPart = JSON.parse(next.content.map((c) => c.text ?? "").join("\n")) as { hasMore: boolean; nextCursor?: string; items: unknown[] };
        seen += nextPart.items.length;
        cursor = nextPart.hasMore ? nextPart.nextCursor : undefined;
      }
      expect(cursor).toBeUndefined();
      expect(seen).toBe(60);
      expect(backend.get).toHaveBeenCalledWith(`/api/v1/workflows/${WORKFLOW}/runs`, expect.anything());
    } finally {
      await done();
    }
  });
});

describe("3693-AC5 — the connector tools: one executes, one reads", () => {
  it("the two tools get their own rule: execute writes, read reads", () => {
    expect(annotationsFor("execute_stored_connector")).toEqual(WRITES);
    expect(annotationsFor("read_stored_connector")).toEqual(READS);
  });

  it("the read tool calls the read route of axonity-flow#3694, the execute tool stays on the execute route", async () => {
    const routes = await routesPerTool((server, client) => registerExecutionTools(server as never, client));
    expect(routes.get("execute_stored_connector")).toEqual([{ method: "POST", path: "/api/v1/tools/x/execute-connector" }]);
    expect(routes.get("read_stored_connector")).toEqual([{ method: "POST", path: "/api/v1/tools/x/execute-connector-read" }]);
  });

  it("the read tool's schema cannot carry a url or authConfig, like the execute tool's", () => {
    const captured: Record<string, string[]> = {};
    const capturingServer = {
      tool: (name: string, _d: string, shape: Record<string, unknown>) => {
        if (["execute_stored_connector", "read_stored_connector"].includes(name)) {
          captured[name] = Object.keys(shape).sort();
        }
      },
    };
    registerExecutionTools(capturingServer as never, {} as never);
    expect(captured["execute_stored_connector"]).toEqual(["inputParams", "toolId"]);
    expect(captured["read_stored_connector"]).toEqual(["inputParams", "toolId"]);
  });

  it("a backend without the read route switches the read tool off, with the execute tool left on", async () => {
    const follow = (routes: string[]) => followBackendContract(
      { get: async () => ({
        routes, routeShapes: Object.fromEntries(routes.map((route) => [route, ROUTE_SHAPES[route]])),
        minConnectorVersion: "1.4.0", buildVersion: "b", environment: "test",
      }) } as unknown as AxonityClient,
      (server, client) => registerExecutionTools(server as never, client),
      { apiUrl: "https://read.test", ignoreCache: true, log: vi.fn() },
    );
    const without = await follow(["POST /api/v1/tools/{tool_id}/execute-connector"]);
    expect(without.hidden.has("read_stored_connector")).toBe(true);
    expect(without.hidden.get("read_stored_connector")).toEqual(["POST /api/v1/tools/x/execute-connector-read"]);
    expect(without.hidden.has("execute_stored_connector")).toBe(false);
    const withRoute = await follow([
      "POST /api/v1/tools/{tool_id}/execute-connector",
      "POST /api/v1/tools/{tool_id}/execute-connector-read",
    ]);
    expect(withRoute.hidden.has("read_stored_connector")).toBe(false);
  });

  it("on the local route the read tool reads through the read route, sending only inputParams", async () => {
    const { client, backend, done } = await stdioClient({ "/api/v1/tools/t-1/execute-connector-read": { rows: [{ id: "r-1" }] } });
    try {
      const read = (await client.callTool({
        name: "read_stored_connector", arguments: { toolId: "t-1", inputParams: { limit: 5 } },
      })) as { isError?: boolean; content: { text?: string }[] };
      expect(read.isError, JSON.stringify(read)).toBeFalsy();
      expect(read.content.map((c) => c.text ?? "").join("\n")).toContain("r-1");
      expect(backend.post).toHaveBeenCalledWith("/api/v1/tools/t-1/execute-connector-read", { inputParams: { limit: 5 } });
    } finally {
      await done();
    }
  });
});
