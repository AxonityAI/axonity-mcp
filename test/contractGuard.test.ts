import { afterEach, expect, it, vi } from "vitest";
import { AxonityClient } from "../src/client.js";
import { followBackendContract, type ProbeServer } from "../src/contract.js";
import { readFileSync } from "node:fs";
import { ROUTE_SHAPES } from "../src/generated/routeShapes.js";

const version = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
const register = (server: ProbeServer, client: AxonityClient) => {
  server.tool("list_workflows", "List", {}, async () => client.get("/api/v1/workflows"));
  server.tool("local_help", "Help", {}, async () => ({}));
};
const routes = ["GET /api/v1/workflows"];
const run = (contract: unknown, extra = {}) => followBackendContract(
  { get: async () => contract } as unknown as AxonityClient, register,
  { apiUrl: "https://guard.test", ignoreCache: true, log: vi.fn(), ...extra },
);
afterEach(() => vi.unstubAllGlobals());

it("offers matching tools with no warning and rechecks even an unchanged hash", async () => {
  const contract = { routes, routeShapes: { [routes[0]]: ROUTE_SHAPES[routes[0]] }, minConnectorVersion: "1.4.0", contractHash: "same" };
  const plan = await run(contract, { ignoreCache: false });
  expect(plan.status).toBe("ok");
  expect(plan.hidden.size).toBe(0);
  expect(plan.notice).toBeUndefined();
  const changed = await run({ ...contract, routeShapes: { [routes[0]]: "changed" } }, { ignoreCache: false });
  expect(changed.hidden.has("list_workflows")).toBe(true);
  const minimum = await run({ ...contract, minConnectorVersion: "99.0.0" }, { ignoreCache: false });
  expect(minimum.hidden.has("list_workflows")).toBe(true);
});
it.each([null, {}, { routes, routeShapes: [] }, { routes, routeShapes: {}, minConnectorVersion: "broken" }])(
  "warns without refusing on incomplete or malformed metadata: %j", async contract => {
    const plan = await run(contract);
    expect(plan.hidden.size).toBe(0);
    expect(plan.notice).toMatch(/could not|older/i);
  },
);
it.each([
  ["1.4.0", "1.4.0", false], ["1.4.1", "1.4.0", false],
  ["1.10.0", "1.9.0", false], ["2.0.0", "1.99.0", false],
  ["1.3.99", "1.4.0", true], ["1.4.0", "1.4.1", true],
])("compares connector %s against backend floor %s", async (connector, minimum, refused) => {
  const plan = await run({ routes, routeShapes: { [routes[0]]: ROUTE_SHAPES[routes[0]] }, minConnectorVersion: minimum }, { connectorVersion: connector });
  expect(plan.hidden.has("list_workflows")).toBe(refused);
});

it("switches off a tool whose mounted route changed form and tells the agent", async () => {
  const plan = await run({ routes, routeShapes: { [routes[0]]: "changed" }, minConnectorVersion: "1.4.0" });
  expect(plan.hidden.has("list_workflows")).toBe(true);
  expect(plan.hidden.has("local_help")).toBe(false);
  expect(plan.notice).toMatch(/form|shape/i);
  expect(plan.notice).toMatch(/version|connector/i);
});
it("refuses API tools below the backend minimum and names the fitting version", async () => {
  const plan = await run({ routes, minConnectorVersion: "99.0.0" });
  expect(plan.hidden.has("list_workflows")).toBe(true);
  expect(plan.hidden.has("local_help")).toBe(false);
  expect(plan.notice).toContain("99.0.0");
});
it("warns about missing form metadata on an older backend but preserves route gating", async () => {
  const plan = await run({ routes });
  expect(plan.hidden.size).toBe(0);
  expect(plan.notice).toMatch(/cannot|could not|older/i);
  const missing = await run({ routes: ["GET /api/v1/other"] });
  expect(missing.hidden.has("list_workflows")).toBe(true);
});
it("sends the package version on JSON, multipart and contract requests", async () => {
  const fetcher = vi.fn(async () => new Response("{}"));
  vi.stubGlobal("fetch", fetcher);
  const client = new AxonityClient({ apiUrl: "https://api.test", token: "secret" });
  await client.get("/api/v1/contract");
  await client.post("/api/v1/workflows", {});
  await client.post("/api/v1/workflows", new FormData());
  for (const [, options] of fetcher.mock.calls as unknown as [string, RequestInit][]) {
    expect(new Headers(options.headers).get("X-Axonity-Connector-Version")).toBe(version);
  }
});
