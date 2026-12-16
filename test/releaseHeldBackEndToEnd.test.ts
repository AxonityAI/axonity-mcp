import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";

import { AxonityClient } from "../src/client.js";
import { buildServer } from "../src/index.js";

/**
 * 184-AC1, end to end: the real client over HTTP against a stand-in for a Flow
 * that has `GET /publish-approvals/release/readiness` (axonity-flow#3444), in
 * the shape Flow answers it (`ReleaseReadiness`, camelCase). Nothing of the
 * connector is replaced: the MCP client, the server, the tool and the HTTP
 * client are the real ones. Only Flow is a stand-in.
 */

const WORKFLOW = "5b0f6f0e-3a43-4d1e-9a7e-0c6a1f6a9c11";
const TOOL = "5b0f6f0e-9999-4d1e-9a7e-0c6a1f6a9c22";

const member = (entityType: string, entityId: string, name: string, warnings: unknown[]) => ({
  entityType, entityId, name, reason: "needed by the workflow", state: "changed", changedFields: ["name"],
  ready: true, blockers: [], warnings, liveVersion: null, draftVersion: 1,
});
const answer = (warnings: unknown[]) => ({
  workflowId: WORKFLOW, name: "Intake", ready: true, blockers: [], changedCount: 2, totalCount: 2,
  computedAt: "2026-12-16T10:00:00Z",
  members: [member("workflow", WORKFLOW, "Intake", []), member("tool", TOOL, "Mail tool", warnings)],
});

let flow: Server | undefined;
afterEach(async () => {
  await new Promise((done) => (flow ? flow.close(done) : done(undefined)));
  flow = undefined;
});

async function connect(releaseRoute: (url: URL) => [number, unknown]) {
  const seen: string[] = [];
  flow = createServer((req: IncomingMessage, res) => {
    const url = new URL(req.url ?? "/", "http://flow.test");
    seen.push(`${req.method} ${url.pathname}`);
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (req.method === "POST" && url.pathname.endsWith("/validate")) return send(200, { issues: [] });
    if (req.method === "GET" && url.pathname === "/api/v1/publish-approvals/release/readiness") {
      return send(...releaseRoute(url));
    }
    if (req.method === "POST" && url.pathname === "/api/v1/publish-approvals/release") {
      return send(200, { id: "release-1", status: "pending" });
    }
    return send(404, { detail: "Not Found" });
  });
  await new Promise<void>((done) => flow!.listen(0, "127.0.0.1", done));
  const apiUrl = `http://127.0.0.1:${(flow!.address() as AddressInfo).port}`;
  const server = buildServer(new AxonityClient({ apiUrl, token: "axs_test" }));
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: "probe", version: "0.0.0" });
  await client.connect(clientSide);
  return { client, seen };
}

const ask = async (client: Client) =>
  (await client.callTool({ name: "request_publish_release", arguments: { workflowId: WORKFLOW } })) as {
    isError?: boolean;
    content: { text?: string }[];
  };

describe("184-AC1 end to end: a warning on a member holds the release back", () => {
  it("184-AC1 the release is not requested, and the answer names the member and its warning", async () => {
    const warning = { code: "credential_advice", message: "The credential is shared.", severity: "warning" };
    const { client, seen } = await connect((url) => {
      expect(url.searchParams.get("workflowId")).toBe(WORKFLOW);
      return [200, answer([warning])];
    });
    const result = await ask(client);
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain(`tool ${TOOL}`);
    expect(result.content[0]?.text).toContain("credential_advice");
    expect(seen).toContain("GET /api/v1/publish-approvals/release/readiness");
    expect(seen).not.toContain("POST /api/v1/publish-approvals/release");
  });

  it("184-AC1 without a warning the release is requested, after the route was read", async () => {
    const { client, seen } = await connect(() => [200, answer([])]);
    const result = await ask(client);
    expect(result.isError).toBeUndefined();
    expect(JSON.parse(result.content[0]?.text ?? "{}")).toMatchObject({ id: "release-1", status: "pending" });
    expect(seen.indexOf("GET /api/v1/publish-approvals/release/readiness")).toBeLessThan(
      seen.indexOf("POST /api/v1/publish-approvals/release"),
    );
  });

  it("184-AC2 a Flow without the route (it answers 404) gets the request as before", async () => {
    const { client, seen } = await connect(() => [404, { detail: "Not Found" }]);
    const result = await ask(client);
    expect(result.isError).toBeUndefined();
    expect(seen).toContain("POST /api/v1/publish-approvals/release");
  });
});
