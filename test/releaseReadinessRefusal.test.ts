import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";

import { AxonityClient } from "../src/client.js";
import { buildServer } from "../src/index.js";

/**
 * 228-AC2 (T2a, T2b, T2c), next to releaseHeldBackEndToEnd.test.ts and
 * releaseReadinessDecides.test.ts: the real client over HTTP against a
 * stand-in for a Flow that has `GET /publish-approvals/release/readiness`
 * (axonity-flow#3444), in the shape Flow answers it (`ReleaseReadiness`,
 * camelCase). Nothing of the connector is replaced: the MCP client, the
 * server, both tools and the HTTP client are the real ones. Only Flow is a
 * stand-in.
 *
 * AC2 of axonity-mcp#228 (the MCP half of axonity-flow#3896): next to
 * `ready`, `check_release_readiness` shows the same refusal
 * `request_publish_release` would give — built from the same
 * `members[].warnings` with the same text builder, so both name the same
 * member, code, step, input and reason — and `ready` stays Flow's verdict.
 * The scenarios are T2 of the issue, with its fictitious names. Neither the
 * issue nor the architect fixes the new field's name; the tester fixes it
 * here, in this one place, as the contract for the builder:
 */
const REFUSAL_FIELD = "requestRefusal";

const WORKFLOW = "8d2e4f1a-1000-4d1e-9a7e-0c6a1f6a9c01"; // 'Verzend pakket'
const SUBFLOW = "8d2e4f1a-2000-4d1e-9a7e-0c6a1f6a9c02"; // 'Bereken verzending'
const TOOL = "8d2e4f1a-3000-4d1e-9a7e-0c6a1f6a9c03"; // 'Schrijf notitie'
const RELEASE_READINESS = "/api/v1/publish-approvals/release/readiness";
const RELEASE = "/api/v1/publish-approvals/release";

interface Warning {
  code: string;
  message: string;
  severity: string;
  stepIds: string[];
}

// T2's two warnings, in the shape Flow puts them on a member, with the
// issue's fictitious step and input names.
const SUBPROCESS_ORPHANED: Warning = {
  code: "subprocess_binding_orphaned",
  message:
    "Step \"Bereken pakket\": the input 'pakketgewicht' is bound to a name " +
    "the process it calls no longer declares, so the value does not arrive.",
  severity: "warning",
  stepIds: ["bereken-pakket"],
};
const TOOL_FIELD_UNKNOWN: Warning = {
  code: "tool_input_field_unknown",
  message: "Step \"Noteer zending\": the tool has no input field \"kleur\"",
  severity: "warning",
  stepIds: ["noteer-zending"],
};

interface Member {
  entityType: string;
  entityId: string;
  name: string;
  state: string;
  warnings: Warning[];
  [key: string]: unknown;
}

const member = (
  entityType: string,
  entityId: string,
  name: string,
  warnings: Warning[] = [],
  state = "changed",
): Member => ({
  entityType,
  entityId,
  name,
  reason: "needed by the workflow",
  state,
  changedFields: state === "changed" ? ["document"] : [],
  ready: true,
  blockers: [],
  warnings,
  liveVersion: 1,
  draftVersion: state === "changed" ? 2 : 1,
});

// Flow's answer (`ReleaseReadiness`): `ready` counts blockers only, so it
// stays true while warnings ride along on the members.
const flowAnswer = (members: Member[]) => ({
  workflowId: WORKFLOW,
  name: "Verzend pakket",
  ready: true,
  blockers: [],
  members,
  totalCount: members.length,
  changedCount: members.filter((m) => m.state === "changed").length,
  schedules: [],
  computedAt: "2026-12-29T12:00:00Z",
});

// T2a: step 'Bereken pakket' still passes pakketgewicht = 2, which the
// subflow version going along in the release does not declare, and step
// 'Noteer zending' gives kleur = blauw to the unchanged published tool,
// whose closed input schema knows only the optional field tekst.
const t2a = () => [
  member("workflow", WORKFLOW, "Verzend pakket", [SUBPROCESS_ORPHANED]),
  member("workflow", SUBFLOW, "Bereken verzending", [TOOL_FIELD_UNKNOWN]),
  member("tool", TOOL, "Schrijf notitie", [], "unchanged"),
];

// T2b: gewichtKg = 2 instead of pakketgewicht = 2 binds correctly, so only
// the tool warning remains.
const t2b = () => [
  member("workflow", WORKFLOW, "Verzend pakket"),
  member("workflow", SUBFLOW, "Bereken verzending", [TOOL_FIELD_UNKNOWN]),
  member("tool", TOOL, "Schrijf notitie", [], "unchanged"),
];

// T2c: gewichtKg = 2 and no kleur = blauw: no warning at all.
const t2c = () => [
  member("workflow", WORKFLOW, "Verzend pakket"),
  member("workflow", SUBFLOW, "Bereken verzending"),
  member("tool", TOOL, "Schrijf notitie", [], "unchanged"),
];

interface Seen {
  method: string;
  path: string;
  workflowId?: string | null;
  body?: unknown;
}

let flow: Server | undefined;
afterEach(async () => {
  await new Promise((done) => (flow ? flow.close(done) : done(undefined)));
  flow = undefined;
});

async function connect(answer: unknown) {
  const seen: Seen[] = [];
  flow = createServer((req: IncomingMessage, res) => {
    const url = new URL(req.url ?? "/", "http://flow.test");
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (req.method === "GET" && url.pathname === RELEASE_READINESS) {
      seen.push({ method: "GET", path: url.pathname, workflowId: url.searchParams.get("workflowId") });
      return send(200, answer);
    }
    if (req.method === "POST" && url.pathname === RELEASE) {
      let raw = "";
      req.on("data", (chunk) => (raw += chunk));
      req.on("end", () => {
        seen.push({ method: "POST", path: url.pathname, body: raw ? JSON.parse(raw) : undefined });
        send(200, { id: "release-1", status: "pending" });
      });
      return;
    }
    seen.push({ method: req.method!, path: url.pathname });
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

type Result = { isError?: boolean; content: { type: string; text?: string }[] };

const call = async (client: Client, name: string): Promise<Result> =>
  (await client.callTool({ name, arguments: { workflowId: WORKFLOW } })) as Result;

const body = (result: Result) => JSON.parse(result.content[0]!.text!);
/** The writing calls: everything that is not a read. */
const writes = (seen: Seen[]) => seen.filter((r) => r.method !== "GET");
const readinessReads = (seen: Seen[]) =>
  seen.filter((r) => r.method === "GET" && r.path === RELEASE_READINESS);

describe("228-AC2 T2: the pre-check shows the refusal the request would give", () => {
  it("228-AC2 T2a two warned members: the pre-check names the same refusal as the request, and neither writes", async () => {
    const members = t2a();
    const answer = flowAnswer(members);
    const { client, seen } = await connect(answer);

    const checked = await call(client, "check_release_readiness");
    const writesAfterPrecheck = writes(seen).length;
    const asked = await call(client, "request_publish_release");
    const refusal = asked.content[0]?.text ?? "";

    // What holds today and must keep holding after the build.
    expect(checked.isError).toBeUndefined();
    expect(body(checked).ready).toBe(answer.ready);
    expect(asked.isError).toBe(true);
    // The request's refusal names both warned members with their code, step,
    // input and reason (the message carries the step, the input and the
    // reason), and not the member without a warning.
    for (const warned of members.filter((m) => m.warnings.length > 0)) {
      expect(refusal).toContain(warned.entityId);
      expect(refusal).toContain(warned.name);
      for (const w of warned.warnings) {
        expect(refusal).toContain(w.code);
        expect(refusal).toContain(w.message);
      }
    }
    expect(refusal).not.toContain("Schrijf notitie");
    // Both tools read the same route for the same workflow, so the comparison
    // below is about one and the same Flow answer.
    expect(readinessReads(seen).map((r) => r.workflowId)).toEqual([WORKFLOW, WORKFLOW]);
    // Neither the pre-check nor the refused request writes: count the writes.
    expect(writesAfterPrecheck).toBe(0);
    expect(writes(seen)).toHaveLength(0);

    // AC2: the pre-check shows the same refusal the request gives, compared
    // with each other, not each against a fixed text.
    expect(body(checked)[REFUSAL_FIELD]).toBe(refusal);
  });

  it("228-AC2 T2b only the tool warning remains: the same refusal in both, and neither writes", async () => {
    const members = t2b();
    const answer = flowAnswer(members);
    const { client, seen } = await connect(answer);

    const checked = await call(client, "check_release_readiness");
    const writesAfterPrecheck = writes(seen).length;
    const asked = await call(client, "request_publish_release");
    const refusal = asked.content[0]?.text ?? "";

    expect(checked.isError).toBeUndefined();
    expect(body(checked).ready).toBe(answer.ready);
    expect(asked.isError).toBe(true);
    // Only the tool warning remains: the subprocess warning is gone.
    expect(refusal).toContain(SUBFLOW);
    expect(refusal).toContain("Bereken verzending");
    expect(refusal).toContain(TOOL_FIELD_UNKNOWN.code);
    expect(refusal).toContain(TOOL_FIELD_UNKNOWN.message);
    expect(refusal).not.toContain(SUBPROCESS_ORPHANED.code);
    expect(readinessReads(seen).map((r) => r.workflowId)).toEqual([WORKFLOW, WORKFLOW]);
    expect(writesAfterPrecheck).toBe(0);
    expect(writes(seen)).toHaveLength(0);

    expect(body(checked)[REFUSAL_FIELD]).toBe(refusal);
  });

  it("228-AC2 T2c no warning: the pre-check shows no refusal and the request goes to Flow exactly once", async () => {
    const members = t2c();
    const answer = flowAnswer(members);
    const { client, seen } = await connect(answer);

    const checked = await call(client, "check_release_readiness");
    const writesAfterPrecheck = writes(seen).length;
    const asked = await call(client, "request_publish_release");

    expect(checked.isError).toBeUndefined();
    expect(body(checked).ready).toBe(answer.ready);
    // No warning, so no refusal is shown: the field is null or absent.
    expect(body(checked)[REFUSAL_FIELD] ?? null).toBeNull();
    expect(writesAfterPrecheck).toBe(0);
    // The request goes to Flow exactly once, with the workflow it was asked
    // for, and Flow's answer comes back.
    expect(asked.isError).toBeUndefined();
    const sent = writes(seen);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ method: "POST", path: RELEASE, body: { workflowId: WORKFLOW } });
    expect(body(asked)).toMatchObject({ id: "release-1", status: "pending" });
    expect(readinessReads(seen).map((r) => r.workflowId)).toEqual([WORKFLOW, WORKFLOW]);
  });
});
