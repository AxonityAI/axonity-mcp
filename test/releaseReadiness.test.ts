import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AxonityClient } from "../src/client.js";
import { errorForStatus } from "../src/errors.js";
import { buildServer, registerAll } from "../src/index.js";
import { followBackendContract } from "../src/contract.js";
import { TOKEN_ROUTE_CLASSES } from "../src/generated/tokenRouteClasses.js";
import { RIGHTS_WORDS } from "./rightsWords.js";

const TOOL = "check_release_readiness";
const PATH = "/api/v1/publish-approvals/release/readiness";
const ID = "22222222-2222-4222-8222-222222222222";
const CONTRACT = JSON.parse(readFileSync(new URL("./fixtures/backend-contract.snapshot.json", import.meta.url), "utf8"));
const finding = (code: string, severity: string) => ({ code, severity, message: code, entityType: "workflow", entityId: ID });
// ReleaseReadiness + ReleaseMemberItem + ReleaseScheduleItem from Flow origin/main.
const answer = () => ({
  workflowId: ID, name: "Intake", ready: false,
  blockers: [finding("constant_without_value", "error")],
  members: [{
    entityType: "workflow", entityId: ID, name: "Intake", reason: "root", state: "changed",
    changedFields: ["document"], ready: false, liveVersion: 1, draftVersion: 2,
    blockers: [finding("constant_without_value", "error"), finding("tool_input_required_missing", "error")],
    warnings: [finding("tool_input_field_unknown", "warning")],
  }],
  totalCount: 1, changedCount: 1, schedules: [], computedAt: "2026-12-24T12:00:00Z",
});
// The refusal `request_publish_release` gives for the warnings of `answer()`'s
// member (axonity-mcp#228, AC2): the same text builder on `members[].warnings`,
// written out here in full, not computed from the connector's own function.
const REQUEST_REFUSAL =
  "Not put in the approval queue, and nothing was requested: a member of the release " +
  "has the warnings below. Fix each one, then request again.\n" +
  `- workflow ${ID} (Intake): tool_input_field_unknown: tool_input_field_unknown`;
type Result = { isError?: boolean; content: { type: string; text?: string }[] };
type Reply = { status: number; body: unknown };
const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });
const body = (result: Result) => JSON.parse(result.content[0].text!);

async function httpBackend(reply: Reply, contract = CONTRACT) {
  const calls: { method: string; url: string; auth?: string }[] = [];
  const server = createServer((req, res) => {
    calls.push({ method: req.method!, url: req.url!, auth: req.headers.authorization });
    const hit = req.url === "/api/v1/contract" ? { status: 200, body: contract } : reply;
    res.writeHead(hit.status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(hit.body));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanup.push(() => new Promise<void>((resolve, reject) => server.close((err) => err ? reject(err) : resolve())));
  return { calls, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

async function setup(mode: "unit" | "integration", reply: Reply, contract = CONTRACT) {
  if (mode === "unit") {
    const get = vi.fn(async (path: string) => {
      if (path === "/api/v1/contract") return contract;
      if (reply.status >= 400) throw errorForStatus(reply.status, reply.body);
      return reply.body;
    });
    const writes = { post: vi.fn(), put: vi.fn(), patch: vi.fn(), del: vi.fn() };
    const tools = new Map<string, { description: string; handler: (args: unknown) => Promise<Result> }>();
    registerAll({ tool: (name: string, description: string, _schema: unknown, handler: never) => tools.set(name, { description, handler }) } as never, { get, ...writes } as never);
    expect(tools.has(TOOL), "tool registered").toBe(true);
    return {
      call: () => tools.get(TOOL)!.handler({ workflowId: ID }),
      verify: () => {
        expect(get).toHaveBeenCalledWith(PATH, { workflowId: ID });
        for (const write of Object.values(writes)) expect(write).not.toHaveBeenCalled();
      },
    };
  }
  const http = await httpBackend(reply, contract);
  const server = buildServer(new AxonityClient({ apiUrl: http.url, token: "fixture-token" }));
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b);
  const client = new Client({ name: "release-readiness-test", version: "0" });
  await client.connect(a);
  cleanup.push(() => client.close());
  expect((await client.listTools()).tools.some((t) => t.name === TOOL), "tool registered").toBe(true);
  return {
    call: async () => await client.callTool({ name: TOOL, arguments: { workflowId: ID } }) as Result,
    verify: () => {
      expect(http.calls).toContainEqual({ method: "GET", url: `${PATH}?workflowId=${ID}`, auth: "Bearer fixture-token" });
      expect(http.calls.every((c) => c.method === "GET")).toBe(true);
      expect(http.calls.every((c) => c.url === "/api/v1/contract" || c.url === `${PATH}?workflowId=${ID}`)).toBe(true);
    },
  };
}

for (const mode of ["unit", "integration"] as const) describe(mode, () => {
  it("176-AC1 forwards Flow's members, verdicts and totals without computing a closure", async () => {
    const expected = answer();
    const s = await setup(mode, { status: 200, body: expected });
    expect(body(await s.call())).toEqual({ ...expected, requestRefusal: REQUEST_REFUSAL });
    s.verify();
  });
  it("176-AC2 preserves required-field errors, unknown-field warnings, empty constants and changed fields", async () => {
    const expected = answer();
    const s = await setup(mode, { status: 200, body: expected });
    expect(body(await s.call()).members).toEqual(expected.members);
    s.verify();
  });
  it("176-AC3 preserves schedules and uses the existing word-boundary notice for every member", async () => {
    const expected = { ...answer(), name: "Test intake", schedules: [{ workflowId: ID, workflowName: "Test intake", triggerId: "start", name: "Monthly", rules: [], cronExpr: null, timezone: "Europe/Brussels", enabled: true }] };
    expected.members = ["test2", "testversie r2", "latest", "contest", "testing"].map((name) => ({ ...answer().members[0], name }));
    const s = await setup(mode, { status: 200, body: expected });
    const result = body(await s.call());
    expect(result).toMatchObject(expected);
    expect(result.notices.map((n: { name: string }) => n.name)).toEqual(["Test intake", "test2", "testversie r2"]);
    s.verify();
  });
  for (const status of [403, 404, 422, 500]) it(`176-AC4 preserves Flow refusal ${status} and never writes or executes`, async () => {
    const s = await setup(mode, { status, body: { code: "not_found", message: "Workflow cannot be read", detail: status === 422 ? [{ loc: ["query", "workflowId"], msg: "invalid workflow" }] : undefined } });
    const result = await s.call();
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("Workflow cannot be read");
    expect(result.content[0].text).not.toContain("niet beschikbaar");
    s.verify();
  });
  for (const status of [404, 405, 422]) it(`176-AC5 says unavailable on an older deploy (${status}), without a fallback calculation`, async () => {
    const contract = { ...CONTRACT, routes: CONTRACT.routes.filter((r: string) => r !== `GET ${PATH}`) };
    const s = await setup(mode, { status, body: { detail: status === 422 ? [{ loc: ["path", "release_id"], msg: "not a UUID" }] : "Not Found" } }, contract);
    expect(body(await s.call())).toEqual({ checked: false, unavailable: "niet beschikbaar op deze deploy" });
    s.verify();
  });
});

it("176-AC1 end-to-end: a stdio agent reads the release through the connector and HTTP", async () => {
  const expected = answer();
  const http = await httpBackend({ status: 200, body: expected });
  const transport = new StdioClientTransport({ command: process.execPath, args: ["--import", "tsx", "src/index.ts"], env: { PATH: process.env.PATH!, AXONITY_API_URL: http.url, AXONITY_TOKEN: "fixture-token", AXONITY_MCP_TRANSPORT: "stdio" }, stderr: "pipe" });
  const client = new Client({ name: "agent", version: "0" });
  cleanup.push(() => client.close());
  await client.connect(transport);
  const tool = (await client.listTools()).tools.find((t) => t.name === TOOL);
  expect(tool).toBeDefined();
  expect(tool!.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
  expect(tool!.description).not.toMatch(RIGHTS_WORDS);
  expect(TOKEN_ROUTE_CLASSES[`GET ${PATH}`].class).toBe("lezen");
  expect(body(await client.callTool({ name: TOOL, arguments: { workflowId: ID } }) as Result)).toEqual({ ...expected, requestRefusal: REQUEST_REFUSAL });
  expect(http.calls).toEqual([
    { method: "GET", url: "/api/v1/contract", auth: "Bearer fixture-token" },
    { method: "GET", url: `${PATH}?workflowId=${ID}`, auth: "Bearer fixture-token" },
  ]);
}, 20000);

it("176-AC5 an older backend contract keeps the diagnostic available", async () => {
  const older = { ...CONTRACT, routes: CONTRACT.routes.filter((r: string) => r !== `GET ${PATH}`) };
  const plan = await followBackendContract({ get: async () => older } as never, (server, client) => registerAll(server as never, client), { apiUrl: "https://fixture", log: () => {} });
  const tools: string[] = [];
  registerAll({ tool: (name: string) => tools.push(name) } as never, {} as never);
  expect(tools).toContain(TOOL);
  expect(plan.hidden.has(TOOL)).toBe(false);
});
