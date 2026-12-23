#!/usr/bin/env node
/**
 * Record the tool surface this connector serves — the name, description and
 * input schema of every tool, on stdio and on the hosted route — into a
 * baseline file that test/toolAnnotations.test.ts pins the surface against
 * (#3693 AC3: the annotations change nothing else about a tool).
 *
 * Run in the checkout whose surface you want to record, after `npm run build`:
 *
 *   node scripts/dump-tools-list.mjs -o test/fixtures/tools-list.baseline.json
 *
 * Both lists come from the served tools/list of the real transports, against a
 * backend that answers nothing: registration asks the backend for nothing, so
 * what is recorded is the connector's own surface, and only that.
 */
import { execSync } from "node:child_process";
import { createServer } from "node:http";
import { writeFileSync } from "node:fs";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { startHostedServer } from "../dist/http.js";
import { buildServer, HOSTED_SURFACE, registerHosted, SERVER_INFO } from "../dist/index.js";

/** A backend that answers nothing: the registration asks it for nothing. */
const backend = {
  get: async () => ({}),
  post: async () => ({}),
  put: async () => ({}),
  patch: async () => ({}),
  del: async () => ({}),
};

/** The served tools/list of the local connector, over an in-memory transport. */
async function stdioTools() {
  const server = buildServer(backend);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: "surface-dump", version: "0.0.0" });
  await client.connect(clientSide);
  try {
    return (await client.listTools()).tools;
  } finally {
    await client.close();
    await server.close();
  }
}

/** The served tools/list of the hosted connector, over real HTTP against a fake API. */
async function hostedTools() {
  const api = createServer(async (req, res) => {
    for await (const _ of req) {
      /* drain */
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end("{}");
  });
  await new Promise((resolve) => api.listen(0, "127.0.0.1", resolve));
  try {
    const hosted = await startHostedServer({
      apiUrl: `http://127.0.0.1:${api.address().port}`,
      port: 0,
      maxInFlight: 4,
      maxQueued: 64,
      maxInFlightPerToken: 100,
      maxQueuedPerToken: 100,
      maxLargeBodies: 100,
      largeBodyBytes: 512 * 1024,
      maxBodyBytes: 1024 * 1024,
      maxStructure: 100_000,
      maxStructureInFlight: 1_000_000,
      apiTimeoutMs: 10_000,
      serverInfo: SERVER_INFO,
      register: registerHosted,
      ...HOSTED_SURFACE,
      log: () => {},
    });
    try {
      const client = new Client({ name: "surface-dump", version: "0.0.0" });
      await client.connect(
        new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${hosted.port}/mcp`), {
          requestInit: { headers: { Authorization: "Bearer axp_hosted" } },
        }),
      );
      try {
        return (await client.listTools()).tools;
      } finally {
        await client.close();
      }
    } finally {
      await hosted.close();
    }
  } finally {
    await new Promise((resolve) => api.close(resolve));
  }
}

const outIndex = process.argv.indexOf("-o");
const out = outIndex === -1 ? undefined : process.argv[outIndex + 1];
if (!out) {
  console.error("Usage: node scripts/dump-tools-list.mjs -o <file.json>");
  process.exit(2);
}

const commit = execSync("git rev-parse HEAD", { encoding: "utf8" }).trim();
const of = (tools) =>
  tools
    .map((tool) => ({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

const baseline = {
  provenance: {
    repo: "AxonityAI/axonity-mcp",
    commit,
    command: "node scripts/dump-tools-list.mjs -o <file>",
    note:
      "The served tool surface — name, description, input schema per tool, on stdio and hosted — " +
      "recorded for the #3693 AC3 regression test. Regenerate at the commit that deliberately " +
      "changes the surface, never to make a red test green.",
  },
  stdio: of(await stdioTools()),
  hosted: of(await hostedTools()),
};
writeFileSync(out, JSON.stringify(baseline, null, 2) + "\n");
console.log(`${baseline.stdio.length} stdio tools, ${baseline.hosted.length} hosted tools, commit ${commit} → ${out}`);
