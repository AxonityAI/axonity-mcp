import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it, vi } from "vitest";

import type { AxonityClient } from "../src/client.js";
import { buildServer } from "../src/index.js";
import { buildAuthoringGuide } from "../src/resources/authoringGuide.js";
import { PLACEMENT_ROUTE, TESTING_SECTION } from "../src/tools/conventions.js";
import { testNameNotices, withTestNameNotices } from "../src/tools/testNames.js";
import { PLACEMENT_RESPONSE } from "./placementStub.js";
import { RIGHTS_WORDS } from "./rightsWords.js";

/**
 * Story 174: test on the real workflow, never on a copy. The build guide says
 * so (AC1); a name with the word "test" earns a notice in a field of its own
 * (AC2), none for a name without it (AC3), and the notice never holds a
 * publication back nor sits in `validation` or `readiness` (AC4).
 */

const ID = "5b0f6f0e-3a43-4d1e-9a7e-0c6a1f6a9c11";
const OTHER = "5b0f6f0e-9999-4d1e-9a7e-0c6a1f6a9c22";
const READINESS = "/api/v1/publish-approvals/readiness";
const RELEASE_READINESS = "/api/v1/publish-approvals/release/readiness";

describe("174-AC1 the build guide says how to test a change", () => {
  const guide = async () =>
    buildAuthoringGuide({
      get: async (path: string) => {
        if (path === PLACEMENT_ROUTE) return PLACEMENT_RESPONSE;
        throw new Error(`no route ${path}`);
      },
    } as unknown as AxonityClient);

  it("174-AC1 has a section on testing with the four rules", async () => {
    const text = await guide();
    expect(TESTING_SECTION).not.toBe("");
    expect(text).toContain(TESTING_SECTION);
    expect(TESTING_SECTION).toMatch(/new version of the (real|live) workflow/i);
    expect(TESTING_SECTION).toMatch(/staging/i);
    expect(TESTING_SECTION).toMatch(/no test copy|never (on|in) a (test )?copy|do not (build|make) a (test )?copy/i);
    expect(TESTING_SECTION).toMatch(/whole workspace/i);
    expect(TESTING_SECTION).toMatch(/clean up|remove/i);
  });

  it("174-AC1 only sends an agent to what the MCP can do", () => {
    // an agent requests publication and a person approves; there is no tool that deletes a version
    expect(TESTING_SECTION).not.toMatch(/\bpublish it\b/i);
    expect(TESTING_SECTION).not.toMatch(/versions/i);
    expect(TESTING_SECTION).toMatch(/request(s)? (its )?publication/i);
  });

  it("174-AC1 says nothing about who may call or what a token may do", () => {
    expect(RIGHTS_WORDS.test(TESTING_SECTION)).toBe(false);
  });
});

describe("174-AC2/AC3 the word 'test' on a word boundary", () => {
  it.each(["test", "Test", "mail test A", "Proef approval (test)", "testversie r2 v4", "test_run", "Intake-test", "TESTVERSIE"])(
    "174-AC2 %s earns one notice that names it",
    (name) => {
      const found = testNameNotices([name]);
      expect(found).toHaveLength(1);
      expect(found[0]).toMatchObject({ code: "test_name", name });
      expect(found[0].message).toMatch(/renam/i);
      expect(found[0].message).toMatch(/clean up|remove/i);
    },
  );

  it("174-AC2 an answer that already has a `notices` field keeps it", () => {
    const own = withTestNameNotices({ id: 1, notices: [{ own: "backend" }] }, ["test x"]) as Record<string, unknown>;
    expect(own.notices).toEqual([{ own: "backend" }, expect.objectContaining({ code: "test_name", name: "test x" })]);
    const odd = withTestNameNotices({ id: 1, notices: "keep me" }, ["test x"]) as Record<string, unknown>;
    expect(odd.notices).toBe("keep me");
    expect(odd.testNameNotices).toEqual([expect.objectContaining({ code: "test_name" })]);
  });

  it.each(["Intake", "latest", "contest", "protest", "attestation", "Testing", "", "   "])(
    "174-AC3 %j earns no notice",
    (name) => {
      expect(testNameNotices([name])).toEqual([]);
    },
  );

  it("174-AC3 ignores what is not a name, and names a repeated name once", () => {
    expect(testNameNotices([undefined, null, 5, {}])).toEqual([]);
    expect(testNameNotices(["test", "test"])).toHaveLength(1);
  });
});

// ---- through the real server -------------------------------------------------

const names = new Map<string, string>();

async function connected(opts: { workflowName?: string; failingIds?: string[] } = {}) {
  const get = vi.fn(async (path: string, query?: Record<string, unknown>) => {
    if (path === READINESS) {
      return {
        entityType: query?.entityType,
        entityId: query?.entityId,
        name: names.get(String(query?.entityId)) ?? "Thing",
        ready: true,
        blockers: [],
        warnings: [],
      };
    }
    if (path === RELEASE_READINESS) return { workflowId: ID, name: "Intake", ready: true, blockers: [], members: [] };
    if (path.startsWith("/api/v1/workflows/")) return { name: names.get(path.split("/").pop() ?? "") ?? "W", document: {} };
    // One approval read: Flow's PublishApprovalItem, with the name of what it asks to publish.
    if (path.startsWith("/api/v1/publish-approvals/approval-for-")) {
      const entityId = path.split("approval-for-")[1];
      return { id: path.split("/").pop(), entityId, entityName: names.get(entityId) ?? "Thing", status: "pending" };
    }
    return {};
  });
  const post = vi.fn(async (path: string, body?: Record<string, unknown>) => {
    if (path.endsWith("/validate")) return { catalogChecked: true, launchable: true, issues: [] };
    if (path === "/api/v1/publish-approvals") {
      const id = String(body?.entityId);
      return { id: "approval-1", status: "pending", entityId: id, entityName: names.get(id) ?? "Thing" };
    }
    if (path === "/api/v1/publish-approvals/bulk") {
      const requests = (body?.requests ?? []) as { entityId?: string }[];
      // Flow's BulkResultItem: a success carries the id of the APPROVAL it made
      // (publish_approval_service.py: `BulkResultItem(id=item.id, ...)`); only a
      // failure carries the entity id. The names are not in it.
      const failing = new Set(opts.failingIds ?? []);
      const results = requests.map((r) =>
        failing.has(String(r.entityId))
          ? { id: r.entityId, success: false, status: null, error: "unknown id" }
          : { id: `approval-for-${r.entityId}`, success: true, status: "pending", error: null },
      );
      return {
        results,
        succeededCount: results.filter((r) => r.success).length,
        failedCount: results.filter((r) => !r.success).length,
      };
    }
    if (path === "/api/v1/publish-approvals/release") {
      return {
        id: "release-1",
        status: "pending",
        workflowId: ID,
        workflowName: opts.workflowName ?? "Intake",
        members: [
          { entityType: "agent", entityId: OTHER, name: "mail test A", state: "changed" },
          { entityType: "tool", entityId: ID, name: "latest tool", state: "changed" },
          { entityType: "skill", entityId: ID, name: "test rider", state: "unchanged" },
        ],
      };
    }
    // A create answers with the entity as stored: the name it was sent.
    return { id: ID, version: 1, ...(body?.name ? { name: body.name } : {}) };
  });
  const write = vi.fn(async (_path: string, body?: Record<string, unknown>) => ({
    id: ID,
    version: 2,
    ...(body?.name ? { name: body.name } : {}),
  }));
  const backend = { get, post, put: write, patch: write, del: vi.fn(async () => ({})) };
  const server = buildServer(backend as unknown as AxonityClient);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: "probe", version: "0.0.0" });
  await client.connect(clientSide);
  return { client, get, post, put: write };
}

async function call(client: Client, name: string, args: Record<string, unknown>) {
  const result = (await client.callTool({ name, arguments: args })) as {
    isError?: boolean;
    content: { text?: string }[];
  };
  return { result, answer: JSON.parse(result.content[0]?.text ?? "{}") as Record<string, any> };
}

describe("174-AC2 a write or a publish request with a test name answers with a notice", () => {
  it("174-AC2 create_agent names the notice in `notices`", async () => {
    const { client } = await connected();
    const { result, answer } = await call(client, "create_agent", { fields: { name: "mail test A" } });
    expect(result.isError).toBeUndefined();
    expect(answer.notices).toHaveLength(1);
    expect(answer.notices[0]).toMatchObject({ code: "test_name", name: "mail test A" });
    expect(answer.notices[0].message).toMatch(/renam/i);
  });

  it("174-AC2 update_tool with a test name answers with a notice", async () => {
    const { client } = await connected();
    const { answer } = await call(client, "update_tool", { id: ID, expectedVersion: 1, fields: { name: "testversie r2" } });
    expect(answer.notices?.[0]).toMatchObject({ code: "test_name", name: "testversie r2" });
  });

  it("174-AC2 create_workflow: the notice is beside `validation`, not in it", async () => {
    const { client } = await connected();
    const { answer } = await call(client, "create_workflow", { fields: { name: "Proef approval (test)" } });
    expect(answer.notices?.[0]).toMatchObject({ name: "Proef approval (test)" });
    expect(JSON.stringify(answer.validation)).not.toContain("test_name");
  });

  it("174-AC2 request_publish_agent answers with the notice for the name of the approval", async () => {
    names.set(ID, "testversie r2 v4");
    const { client } = await connected();
    const { result, answer } = await call(client, "request_publish_agent", { id: ID });
    expect(result.isError).toBeUndefined();
    expect(answer).toMatchObject({ id: "approval-1", status: "pending" });
    expect(answer.notices?.[0]).toMatchObject({ code: "test_name", name: "testversie r2 v4" });
    names.clear();
  });

  it("174-AC2 request_publish_bulk names every succeeded entry with a test name (Flow's real answer: approval ids)", async () => {
    names.set(ID, "mail test A");
    names.set(OTHER, "Intake");
    const { client, get } = await connected();
    const { answer } = await call(client, "request_publish_bulk", {
      requests: [
        { entityType: "agent", entityId: ID },
        { entityType: "workflow", entityId: OTHER },
      ],
    });
    expect(answer.succeededCount).toBe(2);
    expect(answer.notices).toHaveLength(1);
    expect(answer.notices[0]).toMatchObject({ code: "test_name", name: "mail test A" });
    // the name comes from the approval, once per success; no whole workflow document for a name
    const reads = get.mock.calls.map((c) => c[0] as string);
    expect(reads.filter((p) => p.startsWith("/api/v1/publish-approvals/approval-for-"))).toHaveLength(2);
    expect(reads.filter((p) => p.startsWith("/api/v1/workflows/"))).toEqual([`/api/v1/workflows/${OTHER}`]);
    names.clear();
  });

  it("174-AC2 request_publish_bulk gives no notice for an entry that failed, and none from a failed read", async () => {
    names.set(ID, "mail test A");
    names.set(OTHER, "test two");
    const { client } = await connected({ failingIds: [ID] });
    const { answer } = await call(client, "request_publish_bulk", {
      requests: [
        { entityType: "agent", entityId: ID },
        { entityType: "agent", entityId: OTHER },
      ],
    });
    expect(answer.failedCount).toBe(1);
    expect(answer.notices.map((n: { name: string }) => n.name)).toEqual(["test two"]);
    names.clear();
  });

  it("174-AC2 create_toolbox and update_toolbox answer with a notice for a test name", async () => {
    const { client } = await connected();
    const made = await call(client, "create_toolbox", { name: "mail test A", description: "Mail tools" });
    expect(made.answer.notices?.[0]).toMatchObject({ code: "test_name", name: "mail test A" });
    const renamed = await call(client, "update_toolbox", { toolboxId: ID, expectedVersion: 1, name: "testversie r2" });
    expect(renamed.answer.notices?.[0]).toMatchObject({ code: "test_name", name: "testversie r2" });
    const fine = await call(client, "create_toolbox", { name: "Mail", description: "Mail tools" });
    expect(fine.answer.notices).toBeUndefined();
  });

  it("174-AC2 replace_workflow_document answers with a notice when the document is renamed to a test name", async () => {
    const { client } = await connected();
    const { answer } = await call(client, "replace_workflow_document", {
      id: ID,
      expectedVersion: 1,
      document: { name: "testversie r2", steps: [] },
    });
    expect(answer.notices?.[0]).toMatchObject({ code: "test_name", name: "testversie r2" });
    expect(JSON.stringify(answer.validation ?? null)).not.toContain("test_name");
    const fine = await call(client, "replace_workflow_document", {
      id: ID,
      expectedVersion: 1,
      document: { name: "Intake", steps: [] },
    });
    expect(fine.answer.notices).toBeUndefined();
    const unnamed = await call(client, "replace_workflow_document", { id: ID, expectedVersion: 1, document: { steps: [] } });
    expect(unnamed.answer.notices).toBeUndefined();
  });

  it("174-AC2 request_publish_release names the workflow and the members that go live", async () => {
    const { client } = await connected({ workflowName: "testversie r2" });
    const { answer } = await call(client, "request_publish_release", { workflowId: ID });
    expect(answer.notices.map((n: { name: string }) => n.name).sort()).toEqual(["mail test A", "testversie r2"]);
  });
});

describe("174-AC3 a name without 'test' earns no notice", () => {
  it.each([
    ["create_agent", { fields: { name: "Intake" } }],
    ["create_skill", { fields: { name: "latest rules" } }],
    ["update_agent", { id: ID, expectedVersion: 1, fields: { name: "contest" } }],
  ])("174-AC3 %s answers with no `notices`", async (tool, args) => {
    const { client } = await connected();
    const { answer } = await call(client, tool, args);
    expect(answer.notices).toBeUndefined();
  });

  it("174-AC3 request_publish_agent of a fine name answers with no `notices`", async () => {
    names.set(ID, "Intake");
    const { client } = await connected();
    const { answer } = await call(client, "request_publish_agent", { id: ID });
    expect(answer.notices).toBeUndefined();
    names.clear();
  });
});

describe("174-AC4 a real name with 'test' in it: repeat the call, the publication goes on", () => {
  it("174-AC4 the same write twice is answered twice, the name untouched", async () => {
    const { client } = await connected();
    const first = await call(client, "create_agent", { fields: { name: "Test drive" } });
    const second = await call(client, "create_agent", { fields: { name: "Test drive" } });
    expect(first.result.isError).toBeUndefined();
    expect(second.result.isError).toBeUndefined();
    expect(second.answer.notices?.[0]).toMatchObject({ name: "Test drive" });
  });

  it("174-AC4 request_publish_agent sends the request, and `readiness` carries no notice", async () => {
    names.set(ID, "Test drive");
    const { client, post } = await connected();
    const written = await call(client, "update_agent", { id: ID, expectedVersion: 1, fields: { name: "Test drive" } });
    expect(JSON.stringify(written.answer.readiness)).not.toContain("test_name");
    const asked = await call(client, "request_publish_agent", { id: ID });
    expect(asked.result.isError).toBeUndefined();
    expect(post).toHaveBeenCalledWith("/api/v1/publish-approvals", { entityType: "agent", entityId: ID });
    expect(asked.answer.notices?.[0]).toMatchObject({ name: "Test drive" });
    // asking again with the same name goes through again
    const again = await call(client, "request_publish_agent", { id: ID });
    expect(again.result.isError).toBeUndefined();
    names.clear();
  });

  it("174-AC4 request_publish_workflow with a test name is not held back and its `validation` is untouched", async () => {
    names.set(ID, "testversie r2");
    const { client, post } = await connected();
    const { result, answer } = await call(client, "request_publish_workflow", { id: ID });
    expect(result.isError).toBeUndefined();
    expect(post).toHaveBeenCalledWith("/api/v1/publish-approvals", { entityType: "workflow", entityId: ID });
    expect(answer.validation).toBeUndefined();
    expect(answer.notices?.[0]).toMatchObject({ code: "test_name" });
    names.clear();
  });

  it("174-AC4 request_publish_release with a test name is requested", async () => {
    const { client, post } = await connected({ workflowName: "testversie r2" });
    const { result, answer } = await call(client, "request_publish_release", { workflowId: ID });
    expect(result.isError).toBeUndefined();
    expect(post).toHaveBeenCalledWith("/api/v1/publish-approvals/release", { workflowId: ID });
    expect(answer).toMatchObject({ id: "release-1", status: "pending" });
    expect(answer.notices?.[0]).toMatchObject({ code: "test_name", name: "testversie r2" });
    expect(answer.validation).toBeUndefined();
  });
});
