import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { type HostedServer, startHostedServer } from "../src/http.js";
import { HOSTED_SURFACE, SERVER_INFO, registerHosted } from "../src/index.js";

/** #171 — the hosted connector shows the `cursor` in `tools/list`, as the local one does. */

let api: Server;
let hosted: HostedServer;
let client: Client;

beforeAll(async () => {
  api = createServer((req, res) => {
    req.resume();
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end("{}");
  });
  await new Promise<void>((r) => api.listen(0, "127.0.0.1", () => r()));
  hosted = await startHostedServer({
    apiUrl: `http://127.0.0.1:${(api.address() as AddressInfo).port}`, port: 0, maxInFlight: 4, maxQueued: 8,
    maxInFlightPerToken: 4, maxQueuedPerToken: 8, maxLargeBodies: 2, largeBodyBytes: 512 * 1024, maxBodyBytes: 1024 * 1024,
    maxStructure: 100_000, maxStructureInFlight: 1_000_000, apiTimeoutMs: 10_000,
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

describe("171-AC3 the hosted tool list shows the cursor of a reading tool", () => {
  it("171-AC3 read_run_trace has a cursor in its schema, update_workflow has none", async () => {
    const tools = new Map((await client.listTools()).tools.map((t) => [t.name, t]));
    expect(Object.keys(tools.get("read_run_trace")!.inputSchema.properties ?? {})).toContain("cursor");
    expect(Object.keys(tools.get("update_workflow")!.inputSchema.properties ?? {})).not.toContain("cursor");
  });
});
