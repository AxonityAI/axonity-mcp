import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it, vi } from "vitest";

import { z } from "zod";

import { ANSWER_LIMIT, cut, decodeCursor, encodeCursor, withAnswerLimit } from "../src/answerLimit.js";
import type { AxonityClient } from "../src/client.js";
import { buildServer } from "../src/index.js";
import type { ToolRegistrar } from "../src/toolInput.js";
import { READS, WRITES } from "../src/toolAnnotations.js";
import { CONVENTIONS } from "../src/tools/conventions.js";
import { PLACEMENT_RESPONSE } from "./placementStub.js";

/**
 * #171 — an answer past the limit comes in parts. The unit tests cut text
 * directly; the integration tests run the real MCP server (the SDK's client,
 * an in-memory transport) against a backend that answers with the shapes of
 * the pinned snapshot: `RunTraceResponse`, `RunOutlineResponse`,
 * `RunValueResponse`, `InvocationMessagesResponse`, `GetWorkflowResponse`,
 * `PublishedVersionInfo`, `Page_RunSummary_`, `TaskQueueListResponse`, and the
 * bare array of `GET /api/v1/tools`.
 */

const RUN = "0e2c9a4f-1b6d-4c3e-8f50-7a9b1c2d3e4f";
const WORKFLOW = "5b0f6f0e-3a43-4d1e-9a7e-0c6a1f6a9c11";
const INVOCATION = "7d1b2c3e-4f50-4a61-8b72-9c83d4e5f607";
const DIGEST = "0f1e2d3c4b5a69788796a5b4c3d2e1f0";

/** Text of a given length that is not one repeated character, so a gap or a repeat shows. */
const words = (length: number, seed: number): string => {
  let out = "";
  for (let i = 0; out.length < length; i++) out += `w${seed}-${i} `;
  return out.slice(0, length);
};

const entry = (i: number, size: number) => ({
  timestamp: "2026-12-16T09:00:00Z",
  orderWithinStep: i,
  runId: RUN,
  isChild: false,
  workflowStepId: `step-${i % 7}`,
  workflowStepName: `Step ${i % 7}`,
  toolName: "search_people",
  arguments: { query: `person ${i}` },
  output: { text: words(size, i) },
  status: "completed",
});
const timelineRow = (i: number) => ({
  invocationId: INVOCATION,
  agentName: "Screener",
  stepId: `step-${i % 7}`,
  messageIndex: i,
  kind: "tool",
  name: "search_people",
  startedAt: "2026-12-16T09:00:00Z",
  seconds: 1.5,
});
const trace = (entries: number, size: number, timeline = 0) => ({
  runId: RUN,
  entries: Array.from({ length: entries }, (_, i) => entry(i, size)),
  timeline: Array.from({ length: timeline }, (_, i) => timelineRow(i)),
});
const outlineNode = (i: number) => ({
  id: `item-${i}`,
  parentId: "fanout",
  kind: "item",
  name: `Person ${i} ${words(300, i)}`,
  status: "done",
  startedAt: "2026-12-16T09:00:00Z",
  completedAt: "2026-12-16T09:00:05Z",
  refId: `child-${i}`,
});

const pretty = (value: unknown) => JSON.stringify(value, null, 2);

type Query = Record<string, unknown> | undefined;
type Answers = Record<string, unknown | ((query: Query) => unknown)>;

async function connected(answers: Answers) {
  const get = vi.fn(async (path: string, query?: Query) => {
    const answer = path in answers ? answers[path] : {};
    return typeof answer === "function" ? (answer as (q: Query) => unknown)(query) : answer;
  });
  const backend = {
    get,
    post: vi.fn(async () => ({})),
    put: vi.fn(async () => ({})),
    patch: vi.fn(async () => ({})),
    del: vi.fn(async () => ({})),
  };
  const server = buildServer(backend as unknown as AxonityClient);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: "probe", version: "0.0.0" });
  await client.connect(clientSide);
  return { client, get };
}

interface Answer {
  isError?: boolean;
  content: { type: string; text?: string }[];
}

async function call(client: Client, name: string, args: Record<string, unknown>) {
  const result = (await client.callTool({ name, arguments: args })) as Answer;
  return { result, text: result.content.map((c) => c.text ?? "").join("\n") };
}

/** The parsed parts of a JSON answer, followed by their cursors to the end. */
async function walk(client: Client, name: string, args: Record<string, unknown>) {
  const parts: Record<string, any>[] = [];
  let cursor: string | undefined;
  for (let i = 0; i < 60; i++) {
    const { result, text } = await call(client, name, cursor ? { ...args, cursor } : args);
    expect(result.isError, text.slice(0, 300)).toBeFalsy();
    expect(text.length).toBeLessThanOrEqual(ANSWER_LIMIT);
    const part = JSON.parse(text) as Record<string, any>;
    parts.push(part);
    // The cursor of this layer is followed; the end of a page of Flow, a cursor of Flow, is where a walk of one answer ends.
    if (typeof part.nextCursor !== "string" || !part.nextCursor.startsWith("mcp1.")) return parts;
    cursor = part.nextCursor;
  }
  throw new Error("the cursors never ended");
}

const TRACE_PATH = `/api/v1/runs/${RUN}/trace`;

describe("171-AC1 an answer past the limit is compact, with what is left out", () => {
  it("171-AC1 the limit is under the fixed 50,000 characters of Claude Code, and the smallest answer refused (about 54 KB) comes in parts", () => {
    // Claude Code saves a text result of more than 50,000 characters to a file, whatever its tokens (docs: MCP output limits and warnings).
    expect(ANSWER_LIMIT).toBeLessThan(50_000);
    // The smallest refused answer, as indented JSON in the shape of the trace: the first part is under the limit.
    let rows = 1;
    while (pretty(trace(rows, 1_000)).length < 54_000) rows++;
    const refused = pretty(trace(rows, 1_000));
    expect(refused.length).toBeLessThan(58_000);
    const first = cut(refused, 0, (o) => encodeCursor({ t: "t", a: "a", f: "f", o }));
    expect(first.text.length).toBeLessThanOrEqual(ANSWER_LIMIT);
    expect(first.next).toBeGreaterThan(0);
  });

  it("171-AC1 a trace past the limit comes as a part with nextCursor, hasMore and what is left out", async () => {
    const full = trace(200, 1_000, 300);
    expect(pretty(full).length).toBeGreaterThan(5 * ANSWER_LIMIT);
    const { client } = await connected({ [TRACE_PATH]: full });
    const { result, text } = await call(client, "read_run_trace", { runId: RUN });
    expect(result.isError).toBeFalsy();
    expect(text.length).toBeLessThanOrEqual(ANSWER_LIMIT);
    const part = JSON.parse(text);
    expect(part.runId).toBe(RUN);
    expect(part.hasMore).toBe(true);
    expect(part.nextCursor).toMatch(/^mcp1\./);
    const entries = part.answerLimit.lists.find((l: { list: string }) => l.list === "entries");
    expect(entries).toMatchObject({ from: 0, total: 200 });
    expect(entries.to).toBeGreaterThan(0);
    expect(entries.to).toBeLessThan(200);
    expect(part.entries).toHaveLength(entries.to);
    expect(part.answerLimit.lists.find((l: { list: string }) => l.list === "timeline")).toMatchObject({ total: 300 });
  });

  it("171-AC1 a run outline past the limit comes as a part, too", async () => {
    const full = { itemCap: 100, nodes: Array.from({ length: 400 }, (_, i) => outlineNode(i)) };
    expect(pretty(full).length).toBeGreaterThan(ANSWER_LIMIT);
    const { client, get } = await connected({ [`/api/v1/runs/${RUN}/outline`]: full });
    const { text } = await call(client, "read_run_outline", { runId: RUN });
    expect(text.length).toBeLessThanOrEqual(ANSWER_LIMIT);
    const part = JSON.parse(text);
    expect(part).toMatchObject({ itemCap: 100, hasMore: true });
    expect(part.nodes.length).toBeLessThan(400);
    expect(part.answerLimit.lists[0]).toMatchObject({ list: "nodes", from: 0, total: 400, to: part.nodes.length });
    expect(get).toHaveBeenCalledWith(`/api/v1/runs/${RUN}/outline`, expect.anything());
  });

  it("171-AC1 an answer that fits is given as it is today, with no cursor", async () => {
    const small = trace(5, 200, 5);
    const { client } = await connected({ [TRACE_PATH]: small });
    const { text } = await call(client, "read_run_trace", { runId: RUN });
    expect(text).toBe(pretty(small));
  });

  it("171-AC1 an answer of exactly the limit is not cut", () => {
    const text = "x".repeat(ANSWER_LIMIT);
    expect(cut(text, 0, () => "c")).toEqual({ text });
    expect(cut(`${text}x`, 0, () => "c").next).toBeDefined();
  });

  it("171-AC1 a refused answer of 15 MB still comes in parts under the limit", () => {
    const huge = pretty(trace(3_000, 5_000));
    expect(huge.length).toBeGreaterThan(15_000_000);
    const first = cut(huge, 0, (o) => encodeCursor({ t: "t", a: "a", f: "f", o }));
    expect(first.text.length).toBeLessThanOrEqual(ANSWER_LIMIT);
    expect(first.next).toBeDefined();
  });
});

describe("171-AC1 one row too wide for a part is cut one level deeper, and a piece of text keeps whole characters", () => {
  const invocation = (id: number, calls: number) => ({
    invocationId: `inv-${id}`,
    agentName: "Screener",
    toolCalls: Array.from({ length: calls }, (_, i) => ({ name: "search_people", startedAt: "2026-12-16T09:00:00Z", seconds: 1.5, status: "completed", note: words(100, i) })),
  });

  it("171-AC1 view toolCalls with one invocation of 400 calls gives parts that are valid JSON, every call once", async () => {
    const body = { runId: RUN, invocations: [invocation(1, 400), invocation(2, 3)] };
    expect(pretty(body).length).toBeGreaterThan(2 * ANSWER_LIMIT);
    const { client } = await connected({ [TRACE_PATH]: body });
    const parts = await walk(client, "read_run_trace", { runId: RUN, view: "toolCalls" });
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.flatMap((p) => p.invocations[0].toolCalls)).toEqual(body.invocations[0].toolCalls);
    expect(parts.flatMap((p) => p.invocations[1].toolCalls)).toEqual(body.invocations[1].toolCalls);
    expect(parts[0].answerLimit.lists[0].list).toBe("invocations.0.toolCalls");
    expect(parts[0].answerLimit.note).toContain("not empty");
    expect(parts.at(-1)!.hasMore).toBe(false);
  });

  it("171-AC1 a piece of text is never cut between the two halves of an emoji", () => {
    const text = "a".repeat(38_499) + "😀" + "b".repeat(5_000);
    const first = cut(text, 0, (o) => `c${o}`);
    expect(first.text).not.toMatch(/\ud83d(?![\ude00-\udfff])/);
    expect(first.text).not.toMatch(/(?<![\ud800-\udbff])[\ude00-\udfff]/);
    const second = cut(text, first.next!, (o) => `c${o}`);
    expect(second.text).toContain("😀".slice(0, 1) + "😀".slice(1));
  });

  it("171-AC1 the last part of a page that pages by offset says that more rows may follow", () => {
    const body = { items: Array.from({ length: 100 }, (_, i) => ({ id: i, text: words(700, i) })), limit: 100, offset: 0, total: 400 };
    let from = 0;
    let last = "";
    for (let i = 0; i < 20; i++) {
      const part = cut(pretty(body), from, (o) => `c${o}`);
      last = part.text;
      if (part.next === undefined) break;
      from = part.next;
    }
    expect(JSON.parse(last).answerLimit.note).toContain("more rows may follow this page");
  });
});

describe("171-AC2 the cursor gives the next part, without repeat or gap", () => {
  it("171-AC2 the parts of a trace hold every entry and every timeline row once, in order, and the last says hasMore false", async () => {
    const full = trace(200, 1_000, 300);
    const { client } = await connected({ [TRACE_PATH]: full });
    const parts = await walk(client, "read_run_trace", { runId: RUN });
    expect(parts.length).toBeGreaterThan(5);
    expect(parts.flatMap((p) => p.entries)).toEqual(full.entries);
    expect(parts.flatMap((p) => p.timeline)).toEqual(full.timeline);
    expect(parts.at(-1)).toMatchObject({ hasMore: false, nextCursor: null });
    for (const part of parts.slice(0, -1)) expect(part.hasMore).toBe(true);
  });

  it("171-AC2 a run value that is one long text comes in parts that join to the whole", async () => {
    const full = { digest: DIGEST, value: words(150_000, 1) };
    const { client } = await connected({ [`/api/v1/runs/${RUN}/values/${DIGEST}`]: full });
    const joined: string[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < 20; i++) {
      const { result, text } = await call(client, "read_run_value", { runId: RUN, digest: DIGEST, ...(cursor ? { cursor } : {}) });
      expect(result.isError).toBeFalsy();
      expect(text.length).toBeLessThanOrEqual(ANSWER_LIMIT);
      const parsed = /^\[This answer was too long[^\n]*\]\n([\s\S]*)\n\[hasMore: (true|false)[^\n]*\]$/.exec(text);
      expect(parsed, text.slice(0, 200)).not.toBeNull();
      joined.push(parsed![1]);
      if (parsed![2] === "false") break;
      cursor = /nextCursor: (mcp1\.[A-Za-z0-9_-]+)/.exec(text)![1];
    }
    expect(joined.join("")).toBe(pretty(full));
    expect(joined.length).toBeGreaterThan(3);
  });

  it("171-AC2 axonity_conventions, 84,580 characters of text, comes in parts that follow each other", async () => {
    const { client } = await connected({ "/api/v1/authoring/prompt-placement": PLACEMENT_RESPONSE });
    expect(CONVENTIONS.length).toBeGreaterThan(80_000);
    let cursor: string | undefined;
    let expectedFrom = 0;
    let parts = 0;
    let first = "";
    for (let i = 0; i < 20; i++) {
      const { result, text } = await call(client, "axonity_conventions", cursor ? { cursor } : {});
      expect(result.isError).toBeFalsy();
      expect(text.length).toBeLessThanOrEqual(ANSWER_LIMIT);
      const range = /characters (\d+)-(\d+) of (\d+)/.exec(text)!;
      expect(Number(range[1])).toBe(expectedFrom);
      expectedFrom = Number(range[2]);
      parts++;
      if (i === 0) first = text;
      if (text.includes("[hasMore: false")) {
        expect(expectedFrom).toBe(Number(range[3]));
        break;
      }
      cursor = /nextCursor: (mcp1\.[A-Za-z0-9_-]+)/.exec(text)![1];
    }
    expect(parts).toBeGreaterThanOrEqual(3);
    expect(first).toContain("# Authoring conventions for Axonity entities");
  });

  it("171-AC2 a bare list (the answer of list_tools) comes as items, in order, to the end", async () => {
    const tools = Array.from({ length: 150 }, (_, i) => ({
      id: `tool-${i}`,
      name: `Tool ${i}`,
      description: words(600, i),
      type: "code",
      version: 1,
    }));
    const { client } = await connected({ "/api/v1/tools": tools });
    const parts = await walk(client, "list_tools", {});
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.flatMap((p) => p.items)).toEqual(tools);
    expect(parts.at(-1)!.hasMore).toBe(false);
  });
});

describe("171-AC3 the other tools get the same rule from the same place", () => {
  const rows = (n: number, size: number) =>
    Array.from({ length: n }, (_, i) => ({ id: `row-${i}`, name: `Row ${i}`, note: words(size, i) }));

  const cases: { tool: string; args: Record<string, unknown>; path: string; body: Record<string, any>; rows: (b: any) => unknown[]; list: string }[] = [
    {
      tool: "read_run_invocation_messages",
      args: { runId: RUN, invocationId: INVOCATION },
      path: `/api/v1/runs/${RUN}/invocations/${INVOCATION}/messages`,
      body: { activity: null, invocationId: INVOCATION, messages: rows(100, 900) },
      rows: (b) => b.messages,
      list: "messages",
    },
    {
      tool: "read_workflow",
      args: { id: WORKFLOW },
      path: `/api/v1/workflows/${WORKFLOW}`,
      body: { id: WORKFLOW, name: "Intake", version: 4, document: { steps: rows(80, 1_000), edges: [], triggers: [] } },
      rows: (b) => b.document.steps,
      list: "document.steps",
    },
    {
      tool: "read_workflow_published",
      args: { id: WORKFLOW },
      path: `/api/v1/workflows/${WORKFLOW}/published`,
      body: { name: "Intake", majorVersion: 3, publishedAt: "2026-12-10T08:00:00Z", publishedByName: "Jo", document: { steps: rows(80, 1_000) } },
      rows: (b) => b.document.steps,
      list: "document.steps",
    },
    {
      tool: "list_task_queue",
      args: {},
      path: "/api/v1/task-queue",
      body: { items: rows(100, 700), limit: 100, offset: 0, total: 100 },
      rows: (b) => b.items,
      list: "items",
    },
  ];

  it.each(cases)("171-AC3 $tool is cut and continued like the trace", async ({ tool, args, path, body, rows: pick, list }) => {
    expect(pretty(body).length).toBeGreaterThan(ANSWER_LIMIT);
    const { client, get } = await connected({ [path]: body });
    const parts = await walk(client, tool, args);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts[0].answerLimit.lists[0]).toMatchObject({ list, from: 0 });
    expect(parts.flatMap((p) => pick(p))).toEqual(pick(body));
    expect(parts.at(-1)!.hasMore).toBe(false);
    for (const [asked] of get.mock.calls) expect(asked).toBe(path);
  });

  it("171-AC3 every one of them, and the trace and the outline, takes a cursor", async () => {
    const { client } = await connected({});
    const tools = new Map((await client.listTools()).tools.map((t) => [t.name, t]));
    for (const name of [
      "read_run_trace", "read_run_outline", "read_run_value", "read_run_invocation_messages", "read_workflow",
      "read_workflow_published", "list_tools", "list_workflow_runs", "list_task_queue", "axonity_conventions",
    ]) {
      expect(Object.keys(tools.get(name)!.inputSchema.properties ?? {}), name).toContain("cursor");
    }
    // A tool that changes something is not a reading tool: it takes no cursor.
    expect(Object.keys(tools.get("update_workflow")!.inputSchema.properties ?? {})).not.toContain("cursor");
  });

  it("171-AC3 list_workflow_runs keeps the cursor of Flow: a cut page ends with Flow's nextCursor, and Flow's own cursor passes through", async () => {
    const page = (cursor: unknown) => ({
      items: rows(60, 1_000).map((r) => ({ ...r, status: "succeeded" })),
      nextCursor: cursor === "flow-page-2" ? null : "flow-page-2",
      pageSize: 60,
      hasMore: cursor !== "flow-page-2",
    });
    const { client, get } = await connected({ [`/api/v1/workflows/${WORKFLOW}/runs`]: (q: Query) => page(q?.cursor) });

    const parts = await walk(client, "list_workflow_runs", { workflowId: WORKFLOW, limit: 60 });
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.flatMap((p) => p.items)).toHaveLength(60);
    // Mid-page the cursor is ours; on the last part of the page it is Flow's, and Flow still has more.
    expect(parts[0].nextCursor).toMatch(/^mcp1\./);
    expect(parts.at(-1)).toMatchObject({ nextCursor: "flow-page-2", hasMore: true });
    // Every re-read asked Flow for the same first page.
    for (const [, query] of get.mock.calls) expect(query?.cursor).toBeUndefined();

    // Flow's cursor, as it was given, goes to Flow as it was given.
    get.mockClear();
    await call(client, "list_workflow_runs", { workflowId: WORKFLOW, limit: 60, cursor: "flow-page-2" });
    expect(get.mock.calls[0][1]?.cursor).toBe("flow-page-2");
  });

  it("171-AC3 a cut page of a later Flow page is re-read at that same Flow cursor", async () => {
    const { client, get } = await connected({
      [`/api/v1/workflows/${WORKFLOW}/runs`]: { items: rows(60, 1_000), nextCursor: null, pageSize: 60, hasMore: false },
    });
    const parts = await walk(client, "list_workflow_runs", { workflowId: WORKFLOW, limit: 60, cursor: "flow-page-7" });
    expect(parts.flatMap((p) => p.items)).toHaveLength(60);
    for (const [, query] of get.mock.calls) expect(query?.cursor).toBe("flow-page-7");
  });
});

describe("171-AC4 a cursor that no longer holds is refused, with how to start again", () => {
  const refused = (r: { result: Answer; text: string }) => {
    expect(r.result.isError).toBe(true);
    expect(r.text).toMatch(/cursor is not valid/);
    expect(r.text).toMatch(/again without cursor/);
    // No part of an answer comes with the refusal.
    expect(r.text).not.toContain("entries");
    expect(r.result.content).toHaveLength(1);
  };

  async function firstCursor(full: object, extra: Answers = {}) {
    const answers: Answers = { [TRACE_PATH]: full, ...extra };
    const connection = await connected(answers);
    const { text } = await call(connection.client, "read_run_trace", { runId: RUN });
    return { ...connection, answers, cursor: JSON.parse(text).nextCursor as string };
  }

  it("171-AC4 a made-up cursor is refused", async () => {
    const { client } = await connected({ [TRACE_PATH]: trace(200, 1_000) });
    refused(await call(client, "read_run_trace", { runId: RUN, cursor: "mcp1.not-a-cursor" }));
    refused(await call(client, "read_run_trace", { runId: RUN, cursor: "page-2" }));
  });

  it("171-AC4 a cursor of a run that has gone on since is refused", async () => {
    const full = trace(200, 1_000);
    const answers: Answers = { [TRACE_PATH]: full };
    const { client } = await connected(answers);
    const cursor = JSON.parse((await call(client, "read_run_trace", { runId: RUN })).text).nextCursor;
    answers[TRACE_PATH] = trace(201, 1_000);
    const r = await call(client, "read_run_trace", { runId: RUN, cursor });
    refused(r);
    expect(r.text).toMatch(/changed/);
  });

  it("171-AC4 a cursor sent with other arguments is refused", async () => {
    const other = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
    const { client, cursor } = await firstCursor(trace(200, 1_000), { [`/api/v1/runs/${other}/trace`]: trace(200, 1_000) });
    const r = await call(client, "read_run_trace", { runId: other, cursor });
    refused(r);
    expect(r.text).toMatch(/other arguments/);
  });

  it("171-AC4 a cursor of another tool is refused", async () => {
    const { client, cursor } = await firstCursor(trace(200, 1_000), {
      [`/api/v1/runs/${RUN}/outline`]: { itemCap: 25, nodes: Array.from({ length: 400 }, (_, i) => outlineNode(i)) },
    });
    refused(await call(client, "read_run_outline", { runId: RUN, cursor }));
  });

  it("171-AC4 a cursor past the end of the answer is refused", async () => {
    const { client, cursor } = await firstCursor(trace(200, 1_000));
    const state = decodeCursor(cursor)!;
    refused(await call(client, "read_run_trace", { runId: RUN, cursor: encodeCursor({ ...state, o: 100_000 }) }));
  });

  it("171-AC4 a cursor survives the order of the arguments, and a valid one still works", async () => {
    const { client, cursor } = await firstCursor(trace(200, 1_000));
    const { result, text } = await call(client, "read_run_trace", { cursor, runId: RUN });
    expect(result.isError).toBeFalsy();
    expect(JSON.parse(text).entries[0].orderWithinStep).toBeGreaterThan(0);
  });
});

describe("171 the cursor", () => {
  it("171-AC4 reads back what it holds, and nothing else", () => {
    const state = { t: "read_run_trace", a: "aa", f: "ff", o: 7, c: "flow-1" };
    expect(decodeCursor(encodeCursor(state))).toEqual(state);
    expect(decodeCursor("mcp1.%%%")).toBeUndefined();
    expect(decodeCursor(`mcp1.${Buffer.from('{"t":1}').toString("base64url")}`)).toBeUndefined();
    expect(decodeCursor(`mcp1.${Buffer.from(JSON.stringify({ ...state, o: -1 })).toString("base64url")}`)).toBeUndefined();
    expect(decodeCursor("flow-page-2")).toBeUndefined();
  });
});

/**
 * #3693 — the annotations travel as the extra argument of `tool(...)`, between
 * the schema and the handler. The limit must not notice: a reading tool keeps
 * its `cursor` and its parts, and the annotations reach the registration.
 */
describe("3693-AC4 the annotations as an extra argument do not switch the limit off", () => {
  /** A registrar that records what reached it, and lets the test call the handler it was given. */
  const sink = () => {
    const calls: { args: unknown[] }[] = [];
    const server = {
      tool: (...args: unknown[]) => {
        calls.push({ args });
      },
    };
    return { server, calls };
  };
  const shape = { a: z.string().optional() };
  const longAnswer = () => {
    const rows = Array.from({ length: 400 }, (_, i) => ({ id: `row-${i}`, text: "x".repeat(150) }));
    return { content: [{ type: "text", text: JSON.stringify({ items: rows }, null, 2) }] };
  };

  it("3693-AC4 a reading tool registered with annotations still cuts the answer and offers a cursor", async () => {
    const { server, calls } = sink();
    const layer = withAnswerLimit(server as unknown as ToolRegistrar, ANSWER_LIMIT);
    layer.tool("list_rows", "description", shape, READS, longAnswer);
    // The registration carried the cursor the limit adds, and the annotations.
    expect(calls.length).toBe(1);
    const [, , fields, annotations, handler] = calls[0].args as [unknown, unknown, Record<string, unknown>, unknown, (args: unknown) => Promise<Answer>];
    expect(Object.keys(fields)).toContain("cursor");
    expect(annotations).toEqual(READS);
    expect(typeof handler).toBe("function");
    const cut = await handler({});
    expect(cut.content[0].text!.length).toBeLessThanOrEqual(ANSWER_LIMIT);
    const part = JSON.parse(cut.content[0].text!);
    expect(part.hasMore).toBe(true);
    expect(part.nextCursor).toMatch(/^mcp1\./);
    // The rest of the answer comes with the cursor, and the walk ends at the last part.
    let cursor: string | undefined = part.nextCursor;
    for (let i = 0; i < 20 && cursor !== undefined; i++) {
      const next = await handler({ cursor });
      const nextPart = JSON.parse(next.content[0].text!);
      cursor = nextPart.hasMore ? nextPart.nextCursor : undefined;
      expect(nextPart.answerLimit.note).toBeTruthy();
    }
    expect(cursor).toBeUndefined();
  });

  it("3693-AC4 a tool without annotations keeps the limit as before", async () => {
    const { server, calls } = sink();
    const layer = withAnswerLimit(server as unknown as ToolRegistrar, ANSWER_LIMIT);
    layer.tool("list_rows", "description", shape, longAnswer);
    const [, , fields, handler] = calls[0].args as [unknown, unknown, Record<string, unknown>, (args: unknown) => Promise<Answer>];
    expect(Object.keys(fields)).toContain("cursor");
    const cut = await handler({});
    expect(cut.content[0].text!.length).toBeLessThanOrEqual(ANSWER_LIMIT);
  });

  it("3693-AC4 a tool the limit does not read passes the annotations on unchanged", () => {
    const { server, calls } = sink();
    const layer = withAnswerLimit(server as unknown as ToolRegistrar, ANSWER_LIMIT);
    layer.tool("update_thing", "description", shape, WRITES, longAnswer);
    expect(calls.length).toBe(1);
    const [name, , , annotations] = calls[0].args as [string, unknown, unknown, unknown, unknown];
    expect(name).toBe("update_thing");
    expect(annotations).toEqual(WRITES);
  });
});
