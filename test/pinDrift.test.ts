/**
 * axonity-mcp#195: the pin must follow the Flow that runs, and a route a tool
 * uses that has no valid pin must turn the CI red before a release.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { ROUTE_SHAPES, ROUTE_SHAPE_VARIANTS } from "../src/generated/routeShapes.js";
import { FLOW_CONTRACTS, loadFlowContracts, pinProblems, type FlowContract } from "./flowPin.js";

const exports = loadFlowContracts();
const production = Object.entries(exports).find(([file]) => file.startsWith("production-"))![1];
const main = Object.entries(exports).find(([file]) => file.startsWith("main-"))![1];
const copy = (flow: FlowContract, shapes: Record<string, string> = {}): FlowContract =>
  ({ ...flow, routeShapes: { ...flow.routeShapes, ...shapes } });

/** The routes the 38 tools of the story call (verslag pin-drift, 17/12), with one tool per route. */
const STORY_TOOLS: Record<string, string> = {
  read_workflow: "GET /api/v1/workflows/{workflow_id}",
  update_workflow: "PATCH /api/v1/workflows/{workflow_id}",
  read_run_trace: "GET /api/v1/runs/{run_id}/trace",
  list_policies: "GET /api/v1/policies",
  request_publish_release: "POST /api/v1/publish-approvals/release",
  list_modules: "GET /api/v1/modules",
};
const STORY_38 = ["attach_policy_to_agent", "attach_reference_to_agent", "attach_skill_to_agent", "attach_skill_to_workflow",
  "create_policy", "create_reference_doc", "create_webhook_trigger", "detach_policy_from_agent", "detach_reference_from_agent",
  "detach_skill_from_agent", "detach_skill_from_workflow", "get_publish_release", "list_agent_policies", "list_agent_reference_docs",
  "list_audit_events", "list_in_flight_runs", "list_modules", "list_policies", "list_publish_releases", "list_reference_docs",
  "list_workflow_reference_docs", "read_agent_knowledge_map", "read_module_settings", "read_module_settings_schema", "read_policy",
  "read_queue_overview", "read_reference_doc", "read_run_invocation_messages", "read_run_trace", "read_run_value", "read_workflow",
  "request_module_enable", "request_publish_release", "rotate_webhook_trigger", "update_module_settings", "update_policy",
  "update_reference_doc", "update_workflow"];

it("195-AC1 keeps the 38 tools of the story visible on Flow production b45224aa1, status ok", async () => {
  const { hidden, status } = await pinProblems(production);
  expect(production.buildVersion.startsWith("b45224aa1")).toBe(true);
  expect(STORY_38).toHaveLength(38);
  expect(STORY_38.filter((tool) => hidden.has(tool))).toEqual([]);
  expect([...hidden.keys()]).toEqual([]);
  expect(status).toBe("ok");
});

it("195-AC1 integration: every route of the production export is the pin or one of its variants", () => {
  const unaccepted = Object.entries(production.routeShapes).filter(([route, hash]) =>
    route in ROUTE_SHAPES && hash !== ROUTE_SHAPES[route] && !ROUTE_SHAPE_VARIANTS[route]?.includes(hash)).map(([route]) => route);
  expect(unaccepted).toEqual([]);
});

it("195-AC2 accepts both forms of a route where Flow main differs from production, and only those", () => {
  const route = "GET /api/v1/workflows/operations";
  expect(production.routeShapes[route]).not.toBe(main.routeShapes[route]);
  const accepted = (r: string) => [ROUTE_SHAPES[r], ...(ROUTE_SHAPE_VARIANTS[r] ?? [])];
  expect(accepted(route)).toContain(production.routeShapes[route]);
  expect(accepted(route)).toContain(main.routeShapes[route]);
  // The form of this route is not valid for another route.
  expect(accepted("GET /api/v1/workflows/{workflow_id}")).not.toContain(main.routeShapes[route]);
});

/** The routes with file fields (three, as on origin/main), whose variants are the other spellings of the pin (FILE_SPELLINGS), not a Flow form. */
const FILE_FIELD_ROUTES = ["POST /api/v1/app-surface/workflows/{workflow}/files", "POST /api/v1/conversation-attachments",
  "POST /api/v1/run-input-files"];

it("195-AC2 every variant is a form of its own route in a Flow export, or a file-field spelling", () => {
  const strangers: string[] = [];
  for (const [route, hashes] of Object.entries(ROUTE_SHAPE_VARIANTS)) {
    expect(route in ROUTE_SHAPES, `${route} has a variant but no pin`).toBe(true);
    if (FILE_FIELD_ROUTES.includes(route)) continue;
    for (const hash of hashes) {
      if (!Object.values(exports).some((flow) => flow.routeShapes[route] === hash)) strangers.push(`${route}: ${hash}`);
    }
  }
  expect(strangers).toEqual([]);
});

it("195-AC2 integration: a Flow main form of one route hides nothing, the same form on another route does", async () => {
  const operations = "GET /api/v1/workflows/operations";
  const form = main.routeShapes[operations];
  expect((await pinProblems(copy(production, { [operations]: form }))).problems).toEqual([]);
  const elsewhere = await pinProblems(copy(production, { "GET /api/v1/workflows/{workflow_id}": form }));
  // review_agent_architecture (#175) reads the same route, so a foreign form there hides it as well.
  expect(elsewhere.problems).toEqual([
    expect.stringContaining("read_workflow"),
    expect.stringContaining("review_agent_architecture"),
  ]);
}, 150_000);

it("195-AC3 still hides a tool whose route has a foreign form, with that one route as the reason", async () => {
  const { hidden, status } = await pinProblems(copy(production, { [STORY_TOOLS.read_workflow]: "000000000000" }));
  expect(hidden.get("read_workflow")).toEqual([STORY_TOOLS.read_workflow]);
  expect([...hidden.values()].flat().every((route) => route === STORY_TOOLS.read_workflow)).toBe(true);
  expect(status).toBe("incompatible");
});

it("195-AC3 integration: one foreign form per route hides exactly the tool of that route", async () => {
  for (const [tool, route] of Object.entries(STORY_TOOLS)) {
    const { hidden } = await pinProblems(copy(production, { [route]: "000000000000" }));
    expect(hidden.get(tool), tool).toEqual([route]);
    expect([...hidden.values()].flat().every((r) => r === route), tool).toBe(true);
  }
}, 150_000);

it("195-AC4 names the tool and the route when a route a tool uses has no valid pin", async () => {
  const { problems } = await pinProblems(copy(main, { [STORY_TOOLS.update_workflow]: "000000000000" }));
  expect(problems).toEqual([`update_workflow: ${STORY_TOOLS.update_workflow}`]);
});

it("195-AC4 stays green for a route no tool uses", async () => {
  const unused = "GET /api/v1/config/branches";
  expect(unused in main.routeShapes).toBe(true);
  expect((await pinProblems(copy(main, { [unused]: "000000000000" }))).problems).toEqual([]);
});

/** Run the pin test the way the CI does (npm test), on another set of exports. */
const runPinTest = (dir: string) => spawnSync("npx", ["vitest", "run", "test/backendContractCompatibility.test.ts"], {
  encoding: "utf8", env: { ...process.env, AXONITY_FLOW_CONTRACTS_DIR: dir }, timeout: 120_000,
});
const dirs: string[] = [];
const tmp = (setup: (dir: string) => void) => {
  const dir = mkdtempSync(join(tmpdir(), "flow-contracts-"));
  dirs.push(dir);
  setup(dir);
  return dir;
};
afterAll(() => { for (const dir of dirs) rmSync(dir, { recursive: true, force: true }); });
const exportsIn = (setup: (dir: string) => void) => runPinTest(tmp(setup));
const put = (dir: string, name: string, flow: FlowContract) => writeFileSync(join(dir, name), JSON.stringify(flow));

it("195-AC4 integration: the CI test fails on an export with a deviating route and says tool and route", () => {
  const run = exportsIn((dir) => {
    put(dir, "production-b45224aa1.json", production);
    put(dir, "main-test.json", copy(main, { [STORY_TOOLS.read_run_trace]: "000000000000" }));
  });
  expect(run.status).not.toBe(0);
  expect(run.stdout + run.stderr).toContain(`read_run_trace: ${STORY_TOOLS.read_run_trace}`);
}, 150_000);

it("195-AC5 fails when the export of Flow main or of Flow production is missing", () => {
  const onlyProduction = tmp((dir) => put(dir, "production-b45224aa1.json", production));
  expect(() => loadFlowContracts(onlyProduction)).toThrow("No Flow main export");
  const onlyMain = tmp((dir) => put(dir, "main-test.json", main));
  expect(() => loadFlowContracts(onlyMain)).toThrow("No Flow production export");
});

it("195-AC5 fails when an export is empty or has no build", () => {
  const empty = tmp((dir) => { put(dir, "production-b45224aa1.json", production); put(dir, "main-x.json", { ...main, routes: [], routeShapes: {} }); });
  expect(() => loadFlowContracts(empty)).toThrow("main-x.json has no routeShapes");
  const nameless = tmp((dir) => { put(dir, "production-b45224aa1.json", production); put(dir, "main-x.json", { ...main, buildVersion: "" }); });
  expect(() => loadFlowContracts(nameless)).toThrow("main-x.json has no buildVersion");
});

it("195-AC5 fails when the directory of exports is missing", () => {
  expect(() => loadFlowContracts(join(tmpdir(), "flow-contracts-does-not-exist"))).toThrow("does not exist");
});

it("195-AC5 the CI pin test itself fails, as a suite, when its directory of exports is missing", () => {
  const run = runPinTest(join(tmpdir(), "flow-contracts-does-not-exist"));
  expect(run.status).not.toBe(0);
  expect(run.stdout + run.stderr).toContain("does not exist");
}, 150_000);

it("195 fixtures: each export comes from Flow's contract and says which Flow", () => {
  expect(FLOW_CONTRACTS).toContain("flow-contracts");
  for (const flow of [production, main]) {
    expect(flow.buildVersion).toMatch(/^[0-9a-f]{40}$/);
    expect(Object.keys(flow.routeShapes).sort()).toEqual([...flow.routes].sort());
  }
});

it("3556-AC4 keeps list_audit_events on a Flow whose audit trail knows the platform actor", async () => {
  // The form of GET /api/v1/audit-events once ActorKind holds "platform" (axonity-flow#3556).
  const flow = copy(main, { "GET /api/v1/audit-events": "cd16c7c104b2" });
  const { hidden } = await pinProblems(flow);
  expect(hidden.has("list_audit_events")).toBe(false);
});
