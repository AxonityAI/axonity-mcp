/**
 * Flow #3468 added `stepSettings` to the answer of GET /api/v1/workflows/operations,
 * so the form hash of that route moved while older Flow deploys (production) still
 * serve the form the snapshot pins. The connector must accept both at once; any
 * other form still hides `get_workflow_authoring_spec`.
 */
import { expect, it, vi } from "vitest";
import type { AxonityClient } from "../src/client.js";
import { followBackendContract } from "../src/contract.js";
import { ROUTE_SHAPES } from "../src/generated/routeShapes.js";
import { registerAll } from "../src/index.js";

const ROUTE = "GET /api/v1/workflows/operations";
const OLD_FORM = "755290396001"; // Flow before #3468 (the pinned snapshot)
const NEW_FORM = "5eab2e441541"; // Flow d338b8659 (#3468) and origin/main 9fc9a21fe

const follow = (hash: string) => {
  const routeShapes = { ...ROUTE_SHAPES, [ROUTE]: hash };
  return followBackendContract(
    { get: async () => ({ routes: Object.keys(routeShapes), routeShapes, minConnectorVersion: "1.4.0", buildVersion: "t", environment: "t" }) } as unknown as AxonityClient,
    (server, client) => registerAll(server as never, client as never),
    { apiUrl: "https://operations-form.test", ignoreCache: true, log: vi.fn() },
  );
};

it("3468-AC1 keeps get_workflow_authoring_spec on a Flow with the new operations form", async () => {
  const plan = await follow(NEW_FORM);
  expect([...plan.hidden.keys()]).toEqual([]);
  expect(plan.status).toBe("ok");
});

it("3468-AC2 keeps it on a Flow with the old operations form", async () => {
  expect([...(await follow(OLD_FORM)).hidden.keys()]).toEqual([]);
});

it("3468-AC3 still hides get_workflow_authoring_spec for any other form of the route", async () => {
  const plan = await follow("000000000000");
  expect([...plan.hidden.keys()]).toContain("get_workflow_authoring_spec");
  expect([...plan.hidden.values()].every((routes) => routes.includes(ROUTE))).toBe(true);
});
