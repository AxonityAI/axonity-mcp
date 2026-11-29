import { existsSync, readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { followBackendContract as follow } from "../src/contract.js";
import { ROUTE_SHAPES } from "../src/generated/routeShapes.js";

const script = new URL("../scripts/check-deployed-contracts.mjs", import.meta.url);
async function gate() {
  expect(existsSync(script), "release gate script must exist").toBe(true);
  return import(script.href);
}
const register = (server: any, client: any) => {
  server.tool("list_workflows", "List", {}, async () => client.get("/api/v1/workflows"));
};
const endpoints = { sandbox: "https://sandbox.test", staging: "", production: "https://prod.test" };

it("records a green verdict only for a complete matching contract", async () => {
  const { checkDeployments } = await gate();
  const result = await checkDeployments({ endpoints: { sandbox: endpoints.sandbox }, version: "1.4.1", register, follow, log: vi.fn(),
    fetcher: async () => new Response(JSON.stringify({ routes: ["GET /api/v1/workflows"],
      routeShapes: ROUTE_SHAPES, minConnectorVersion: "1.4.0", buildVersion: "green-build", contractHash: "green-hash" })) });
  expect(result.failed).toBe(false);
  expect(result.results[0]).toMatchObject({ status: "compatible", build: "green-build", contractHash: "green-hash", connector: "1.4.1" });
});
it("does not turn an internal evaluator failure into an environment warning", async () => {
  const { checkDeployments } = await gate();
  await expect(checkDeployments({ endpoints: { sandbox: endpoints.sandbox }, version: "1.4.1", register,
    follow: async () => { throw new Error("broken evaluator"); }, log: vi.fn(),
    fetcher: async () => new Response(JSON.stringify({ routes: ["GET /api/v1/workflows"] })),
  })).rejects.toThrow("broken evaluator");
});

it("fails the release on a readable incompatible deploy and binds evidence to its build", async () => {
  const { checkDeployments } = await gate();
  const log = vi.fn();
  const result = await checkDeployments({ endpoints, version: "1.4.1", register, follow, log,
    fetcher: async () => new Response(JSON.stringify({ routes: ["GET /api/v1/workflows"],
      routeShapes: { "GET /api/v1/workflows": "changed" }, minConnectorVersion: "1.4.0",
      buildVersion: "build-123", contractHash: "hash-123" })) });
  expect(result.failed).toBe(true);
  expect(result.results[0]).toMatchObject({ environment: "sandbox", build: "build-123", status: "incompatible" });
  expect(log.mock.calls.flat().join(" ")).toContain("build-123");
});
it("warns on auth, offline and unspecified URLs without failing a release", async () => {
  const { checkDeployments } = await gate();
  const result = await checkDeployments({ endpoints, version: "1.4.1", register, follow, log: vi.fn(),
    fetcher: async (url: string) => {
      if (url.includes("prod")) throw new Error("offline");
      return new Response("", { status: 401 });
    } });
  expect(result.failed).toBe(false);
  expect(result.results.map((r: any) => r.status)).toEqual(["warning", "warning", "warning"]);
});
it("checks the candidate version, rather than the previous package version", async () => {
  const { checkDeployments } = await gate();
  const result = await checkDeployments({ endpoints: { sandbox: endpoints.sandbox }, version: "2.0.0", register, follow, log: vi.fn(),
    fetcher: async (_url: string, options: RequestInit) => {
      expect(new Headers(options.headers).get("X-Axonity-Connector-Version")).toBe("2.0.0");
      return new Response(JSON.stringify({ routes: ["GET /api/v1/workflows"], minConnectorVersion: "3.0.0" }));
    } });
  expect(result.failed).toBe(true);
});
it("wires the gate into CI and before the release version commit", () => {
  const ci = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
  const release = readFileSync(new URL("../.github/workflows/release.yml", import.meta.url), "utf8");
  expect(ci).toContain("check:deployed-contracts");
  expect(release).toContain("check:deployed-contracts");
  expect(release.indexOf("check:deployed-contracts")).toBeLessThan(release.indexOf("- name: Versiecommit en tag"));
});
