import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { type HostedServer, startHostedServer } from "../src/http.js";
import { HOSTED_SURFACE, SERVER_INFO, registerHosted } from "../src/index.js";

/**
 * #172 — the input layer on the route the agents take in production: the hosted
 * connector, over real HTTP, against a fake API that records every request with
 * the bearer it saw. `buildServer` is the local route; this is the other one.
 */

const FULL = "5b0f6f0e-3a43-4d1e-9a7e-0c6a1f6a9c11";
const RELEASE_LIST = "/api/v1/publish-approvals/release";

const ANSWERS: Record<string, unknown> = {
  [RELEASE_LIST]: {
    items: [{ id: FULL, workflowId: FULL, workflowName: "Intake", status: "pending" }],
    nextCursor: null,
    pageSize: 200,
    hasMore: false,
  },
};

interface Seen {
  path: string;
  authorization: string | undefined;
}

let api: Server;
let apiUrl: string;
let seen: Seen[] = [];
let inFlight = 0;
let maxInFlight = 0;
/** While set, the API holds every request for the release list until it is released. */
let held: Promise<void> | undefined;
/** The same for the read of one release by its full id, the tool the lookup is for. */
let heldTool: Promise<void> | undefined;

beforeAll(async () => {
  api = createServer(async (req: IncomingMessage, res) => {
    const path = (req.url ?? "").split("?")[0];
    seen.push({ path, authorization: req.headers.authorization });
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    for await (const _ of req) {
      /* drain */
    }
    if (held && path === RELEASE_LIST) await held;
    if (heldTool && path === `${RELEASE_LIST}/${FULL}`) await heldTool;
    inFlight -= 1;
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(ANSWERS[path] ?? { sawBearer: req.headers.authorization ?? null }));
  });
  await new Promise<void>((r) => api.listen(0, "127.0.0.1", () => r()));
  apiUrl = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((r) => api.close(() => r()));
});

const running: HostedServer[] = [];
afterEach(async () => {
  while (running.length) await running.pop()!.close();
  seen = [];
  inFlight = 0;
  maxInFlight = 0;
  held = undefined;
  heldTool = undefined;
});

async function start(overrides: Partial<{ maxInFlight: number; maxQueued: number }> = {}) {
  const hosted = await startHostedServer({
    apiUrl,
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
    ...overrides,
    serverInfo: SERVER_INFO,
    register: registerHosted,
    ...HOSTED_SURFACE,
    log: () => {},
  });
  running.push(hosted);
  return `http://127.0.0.1:${hosted.port}`;
}

const HEADERS = {
  "Content-Type": "application/json",
  Accept: "application/json, text/event-stream",
  "MCP-Protocol-Version": "2025-11-25",
};

const call = (name: string, args: Record<string, unknown>, id = 1) => ({
  jsonrpc: "2.0",
  id,
  method: "tools/call",
  params: { name, arguments: args },
});

async function post(base: string, body: unknown, token: string) {
  const res = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: { ...HEADERS, Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  const json = (await res.json()) as { result: { isError?: boolean; content: { text: string }[] } };
  return { status: res.status, isError: json.result.isError, text: json.result.content.map((c) => c.text).join("\n") };
}

describe("172-AC1 the hosted connector reads a call before the SDK checks it", () => {
  it("172-AC1 a short release id is looked up with the caller's own token, and the answer names the release", async () => {
    const base = await start();
    const answer = await post(base, call("get_publish_release", { releaseId: "5b0f6f0e" }), "axp_caller1");
    expect(answer.isError).toBeFalsy();
    expect(seen.map((s) => s.path)).toEqual([RELEASE_LIST, `${RELEASE_LIST}/${FULL}`]);
    expect(seen.map((s) => s.authorization)).toEqual(["Bearer axp_caller1", "Bearer axp_caller1"]);
    expect(answer.text).toContain(`\`5b0f6f0e\` was read as \`${FULL}\` (Intake)`);
  });

  it("172-AC3 `id` for `approvalId` is understood, and the answer says which name the tool uses", async () => {
    const base = await start();
    const answer = await post(base, call("get_publish_approval", { id: FULL }), "axp_caller2");
    expect(answer.isError).toBeFalsy();
    expect(seen.map((s) => s.path)).toEqual([`/api/v1/publish-approvals/${FULL}`]);
    expect(answer.text).toContain("`id` was read as `approvalId`");
  });

  it("172-AC4 an id that cannot be right is refused before the API is asked", async () => {
    const base = await start();
    const answer = await post(base, call("read_run", { runId: "run-1" }), "axp_caller3");
    expect(answer.isError).toBe(true);
    expect(answer.text).toMatch(/`runId` must be a UUID/);
    expect(seen).toEqual([]);
  });
});

describe("172 a lookup is work of the request, like the tool call after it", () => {
  it("172-AC1 a caller that hangs up in the middle of a lookup does not give its seat back", async () => {
    // Without it, connecting, sending a short id and hanging up ran every
    // lookup at once, past the ceiling of the seats (hosted review S-1).
    let release!: () => void;
    held = new Promise<void>((r) => (release = r));
    const base = await start({ maxInFlight: 1, maxQueued: 32 });
    const aborted: Promise<unknown>[] = [];
    for (let i = 0; i < 6; i++) {
      const controller = new AbortController();
      aborted.push(
        fetch(`${base}/mcp`, {
          method: "POST",
          headers: { ...HEADERS, Authorization: `Bearer axp_gone${i}` },
          body: JSON.stringify(call("get_publish_release", { releaseId: "5b0f6f0e" }, i + 1)),
          signal: controller.signal,
        }).catch(() => undefined),
      );
      for (let t = 0; t < 50 && inFlight === 0 && i === 0; t++) await new Promise((r) => setTimeout(r, 10));
      await new Promise((r) => setTimeout(r, 30));
      controller.abort();
    }
    await Promise.all(aborted);
    await new Promise((r) => setTimeout(r, 100));
    expect(maxInFlight).toBe(1);
    release();
    // Nothing leaked: once the lookup is done, a new call is served.
    const after = await post(base, call("get_publish_release", { releaseId: FULL }), "axp_after");
    expect(after.status).toBe(200);
  });

  it("172-AC1 a caller that hangs up in the lookup keeps its seat until the tool after it is done", async () => {
    // The lookup and the tool are one piece of work: the seat does not come
    // back when the lookup ends and the tool is still to run.
    let releaseLookup!: () => void;
    let releaseTool!: () => void;
    held = new Promise<void>((r) => (releaseLookup = r));
    heldTool = new Promise<void>((r) => (releaseTool = r));
    const base = await start({ maxInFlight: 1, maxQueued: 32 });
    const controller = new AbortController();
    const gone = fetch(`${base}/mcp`, {
      method: "POST",
      headers: { ...HEADERS, Authorization: "Bearer axp_hangs" },
      body: JSON.stringify(call("get_publish_release", { releaseId: "5b0f6f0e" })),
      signal: controller.signal,
    }).catch(() => undefined);
    for (let t = 0; t < 100 && inFlight === 0; t++) await new Promise((r) => setTimeout(r, 10));
    controller.abort();
    await gone;
    await new Promise((r) => setTimeout(r, 50));

    // The second caller waits for the seat; only the lookup of the first is let go.
    const second = post(base, call("get_publish_release", { releaseId: FULL }, 2), "axp_waits");
    releaseLookup();
    for (let t = 0; t < 100 && !seen.some((s) => s.path === `${RELEASE_LIST}/${FULL}`); t++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    await new Promise((r) => setTimeout(r, 150));
    // The first caller's tool is running (held), and nobody else was let in.
    expect(seen.map((s) => s.authorization)).toEqual(["Bearer axp_hangs", "Bearer axp_hangs"]);
    expect(maxInFlight).toBe(1);

    releaseTool();
    const answered = await second;
    expect(answered.status).toBe(200);
    expect(maxInFlight).toBe(1);
  });
});
