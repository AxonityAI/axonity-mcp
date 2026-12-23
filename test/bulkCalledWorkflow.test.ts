import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it, vi } from "vitest";

import type { AxonityClient } from "../src/client.js";
import { AxonityApiError } from "../src/errors.js";
import { buildServer } from "../src/index.js";
import { refuseWhileWorkflowWarns } from "../src/tools/warningGate.js";

/**
 * axonity-mcp#185: a parent workflow whose only warning is
 * `catalog_workflow_unpublished` on a subprocess step is not held back when the
 * workflow that step calls (`config.targetWorkflowId`) is in the same
 * request_publish_bulk. Every other warning still refuses the whole bulk.
 */

const PARENT = "5b0f6f0e-0001-4d1e-9a7e-0c6a1f6a9c11";
const CHILD = "5b0f6f0e-0002-4d1e-9a7e-0c6a1f6a9c11";
const OTHER_CHILD = "5b0f6f0e-0003-4d1e-9a7e-0c6a1f6a9c11";
const STEP = "call-parts";
const BULK_ROUTE = "/api/v1/publish-approvals/bulk";

const UNPUBLISHED = {
  code: "catalog_workflow_unpublished",
  message: 'Step "Deelruns uitvoeren": the workflow it calls has never been published',
  severity: "warning",
  stepIds: [STEP],
};
const OTHER_WARNING = {
  code: "agent_has_unpublished_changes",
  message: 'Step "Schrijven": the agent has unpublished changes',
  severity: "warning",
  stepIds: ["write"],
};

const documentCalling = (target: unknown) => ({
  steps: { all: [{ id: STEP, name: "Deelruns uitvoeren", type: "subprocess", config: { targetWorkflowId: target } }] },
});

interface Setup {
  /** What the validation of a workflow answers, by workflow id. */
  issues?: Record<string, unknown[]>;
  /** The stored document of a workflow, by workflow id. */
  documents?: Record<string, unknown>;
}

function backendFor({ issues = {}, documents = {} }: Setup) {
  const get = vi.fn(async (path: string) => {
    // A Flow without `release/readiness`: a release is weighed by the standalone validation.
    if (path === "/api/v1/publish-approvals/release/readiness") throw new AxonityApiError("Not Found", 404);
    const doc = /^\/api\/v1\/workflows\/([^/]+)$/.exec(path);
    if (doc) return { document: documents[doc[1]!] };
    return { entityType: "agent", ready: true, blockers: [], warnings: [] };
  });
  const post = vi.fn(async (path: string) => {
    const validate = /^\/api\/v1\/workflows\/([^/]+)\/validate$/.exec(path);
    if (validate) return { catalogChecked: true, launchable: true, issues: issues[validate[1]!] ?? [] };
    return { results: [], succeededCount: 2, failedCount: 0 };
  });
  return { get, post, put: vi.fn(), patch: vi.fn(), del: vi.fn() };
}

async function connected(setup: Setup) {
  const backend = backendFor(setup);
  const server = buildServer(backend as unknown as AxonityClient);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: "probe", version: "0.0.0" });
  await client.connect(clientSide);
  return { client, backend };
}

async function bulk(client: Client, requests: { entityType: string; entityId: string }[]) {
  const result = (await client.callTool({ name: "request_publish_bulk", arguments: { requests } })) as {
    isError?: boolean;
    content: { text?: string }[];
  };
  return { result, text: result.content[0]?.text ?? "" };
}

const bulkPosts = (backend: ReturnType<typeof backendFor>) =>
  backend.post.mock.calls.filter((c) => c[0] === BULK_ROUTE);

const PARENT_AND_CHILD = [
  { entityType: "workflow", entityId: PARENT },
  { entityType: "workflow", entityId: CHILD },
];

describe("185-AC1 the called workflow is in the same bulk: the warning is solved", () => {
  it("185-AC1 the gate lets the warning pass when the called workflow is in the bulk", async () => {
    const client = backendFor({
      issues: { [PARENT]: [UNPUBLISHED] },
      documents: { [PARENT]: documentCalling(CHILD) },
    });
    await expect(
      refuseWhileWorkflowWarns(client as unknown as AxonityClient, PARENT, { inBulk: new Set([PARENT, CHILD]) }),
    ).resolves.toBeUndefined();
  });

  it("185-AC1 request_publish_bulk posts every item", async () => {
    const { client, backend } = await connected({
      issues: { [PARENT]: [UNPUBLISHED] },
      documents: { [PARENT]: documentCalling(CHILD) },
    });
    const requests = [...PARENT_AND_CHILD, { entityType: "agent", entityId: OTHER_CHILD }];
    const { result } = await bulk(client, requests);
    expect(result.isError).toBeUndefined();
    expect(bulkPosts(backend)).toEqual([[BULK_ROUTE, { requests }]]);
  });

  it("185-AC1 the order in the bulk does not matter", async () => {
    const { client, backend } = await connected({
      issues: { [PARENT]: [UNPUBLISHED] },
      documents: { [PARENT]: documentCalling(CHILD) },
    });
    const requests = [PARENT_AND_CHILD[1]!, PARENT_AND_CHILD[0]!];
    const { result } = await bulk(client, requests);
    expect(result.isError).toBeUndefined();
    expect(bulkPosts(backend)).toHaveLength(1);
  });
});

describe("185-AC2 the called workflow is not in the bulk, or not readable: the gate stays shut", () => {
  it("185-AC2 the gate refuses, with the warning, when the called workflow is not in the bulk", async () => {
    const client = backendFor({
      issues: { [PARENT]: [UNPUBLISHED] },
      documents: { [PARENT]: documentCalling(CHILD) },
    });
    await expect(
      refuseWhileWorkflowWarns(client as unknown as AxonityClient, PARENT, { inBulk: new Set([PARENT]) }),
    ).rejects.toThrow(/catalog_workflow_unpublished/);
  });

  it("185-AC2 request_publish_bulk sends nothing when the called workflow is not in the bulk", async () => {
    const { client, backend } = await connected({
      issues: { [PARENT]: [UNPUBLISHED] },
      documents: { [PARENT]: documentCalling(CHILD) },
    });
    const { result, text } = await bulk(client, [
      { entityType: "workflow", entityId: PARENT },
      { entityType: "workflow", entityId: OTHER_CHILD },
    ]);
    expect(result.isError).toBe(true);
    expect(text).toContain("catalog_workflow_unpublished");
    expect(text).toContain(`Workflow ${PARENT}`);
    expect(bulkPosts(backend)).toEqual([]);
  });

  it("185-AC2 the same id as another kind of entry does not count as the workflow", async () => {
    const { client, backend } = await connected({
      issues: { [PARENT]: [UNPUBLISHED] },
      documents: { [PARENT]: documentCalling(CHILD) },
    });
    const { result } = await bulk(client, [
      { entityType: "workflow", entityId: PARENT },
      { entityType: "agent", entityId: CHILD },
    ]);
    expect(result.isError).toBe(true);
    expect(bulkPosts(backend)).toEqual([]);
  });

  it.each([
    ["has no target", { steps: { all: [{ id: STEP, type: "subprocess", config: {} }] } }],
    ["has a target that is not an id", documentCalling(["x"])],
    ["has no such step", { steps: { all: [{ id: "other", config: { targetWorkflowId: CHILD } }] } }],
    ["has no steps", { name: "no steps here" }],
    ["is not there", undefined],
  ])("185-AC2 request_publish_bulk sends nothing when the document %s", async (_name, document) => {
    const { client, backend } = await connected({
      issues: { [PARENT]: [UNPUBLISHED] },
      documents: { [PARENT]: document },
    });
    const { result, text } = await bulk(client, PARENT_AND_CHILD);
    expect(result.isError).toBe(true);
    expect(text).toContain("catalog_workflow_unpublished");
    expect(bulkPosts(backend)).toEqual([]);
  });

  it("185-AC2 a step with a dynamic target stays a gate, even next to a fixed target in the bulk", async () => {
    const document = {
      steps: { all: [{ id: STEP, type: "subprocess", config: { targetWorkflowId: CHILD, targetWorkflowFrom: "x" } }] },
    };
    const { client, backend } = await connected({
      issues: { [PARENT]: [UNPUBLISHED] },
      documents: { [PARENT]: document },
    });
    const { result } = await bulk(client, PARENT_AND_CHILD);
    expect(result.isError).toBe(true);
    expect(bulkPosts(backend)).toEqual([]);
  });

  it("185-AC2 a warning without a step id stays a gate", async () => {
    const { client, backend } = await connected({
      issues: { [PARENT]: [{ ...UNPUBLISHED, stepIds: undefined }] },
      documents: { [PARENT]: documentCalling(CHILD) },
    });
    const { result } = await bulk(client, PARENT_AND_CHILD);
    expect(result.isError).toBe(true);
    expect(bulkPosts(backend)).toEqual([]);
  });

  it("185-AC2 a warning on two steps is solved only when both call a workflow in the bulk", async () => {
    const document = {
      steps: {
        all: [
          { id: STEP, config: { targetWorkflowId: CHILD } },
          { id: "second", config: { targetWorkflowId: OTHER_CHILD } },
        ],
      },
    };
    const issues = { [PARENT]: [{ ...UNPUBLISHED, stepIds: [STEP, "second"] }] };
    const { client, backend } = await connected({ issues, documents: { [PARENT]: document } });
    const refused = await bulk(client, PARENT_AND_CHILD);
    expect(refused.result.isError).toBe(true);
    expect(bulkPosts(backend)).toEqual([]);

    const both = [...PARENT_AND_CHILD, { entityType: "workflow", entityId: OTHER_CHILD }];
    const accepted = await bulk(client, both);
    expect(accepted.result.isError).toBeUndefined();
    expect(bulkPosts(backend)).toHaveLength(1);
  });
});

describe("185-AC3 any other warning still refuses the whole bulk", () => {
  it("185-AC3 the gate refuses on another warning next to the solved one, and names only that one", async () => {
    const client = backendFor({
      issues: { [PARENT]: [UNPUBLISHED, OTHER_WARNING] },
      documents: { [PARENT]: documentCalling(CHILD) },
    });
    const message = await refuseWhileWorkflowWarns(client as unknown as AxonityClient, PARENT, {
      inBulk: new Set([PARENT, CHILD]),
    }).then(
      () => "",
      (err: Error) => err.message,
    );
    expect(message).toContain("still has 1 warning(s)");
    expect(message).toContain("agent_has_unpublished_changes");
    expect(message).not.toContain("catalog_workflow_unpublished");
  });

  it("185-AC3 request_publish_bulk sends nothing for another warning next to the solved one", async () => {
    const { client, backend } = await connected({
      issues: { [PARENT]: [UNPUBLISHED, OTHER_WARNING] },
      documents: { [PARENT]: documentCalling(CHILD) },
    });
    const { result, text } = await bulk(client, PARENT_AND_CHILD);
    expect(result.isError).toBe(true);
    expect(text).toContain("agent_has_unpublished_changes");
    expect(bulkPosts(backend)).toEqual([]);
  });

  it("185-AC3 request_publish_bulk sends nothing for another warning alone, called workflow in the bulk", async () => {
    const { client, backend } = await connected({
      issues: { [PARENT]: [OTHER_WARNING] },
      documents: { [PARENT]: documentCalling(CHILD) },
    });
    const { result, text } = await bulk(client, PARENT_AND_CHILD);
    expect(result.isError).toBe(true);
    expect(text).toContain("agent_has_unpublished_changes");
    expect(bulkPosts(backend)).toEqual([]);
  });

  it("185-AC3 request_publish_bulk sends nothing when the called workflow itself has a warning", async () => {
    const { client, backend } = await connected({
      issues: { [PARENT]: [UNPUBLISHED], [CHILD]: [OTHER_WARNING] },
      documents: { [PARENT]: documentCalling(CHILD) },
    });
    const { result, text } = await bulk(client, PARENT_AND_CHILD);
    expect(result.isError).toBe(true);
    expect(text).toContain(`Workflow ${CHILD}`);
    expect(bulkPosts(backend)).toEqual([]);
  });

  it("185-AC3 a single workflow request and a release do not take the bulk's exception", async () => {
    const { client, backend } = await connected({
      issues: { [PARENT]: [UNPUBLISHED] },
      documents: { [PARENT]: documentCalling(CHILD) },
    });
    const single = (await client.callTool({ name: "request_publish_workflow", arguments: { id: PARENT } })) as {
      isError?: boolean;
    };
    expect(single.isError).toBe(true);
    const release = (await client.callTool({
      name: "request_publish_release",
      arguments: { workflowId: PARENT },
    })) as { isError?: boolean };
    expect(release.isError).toBe(true);
    expect(backend.post.mock.calls.map((c) => c[0])).toEqual([
      `/api/v1/workflows/${PARENT}/validate`,
      `/api/v1/workflows/${PARENT}/validate`,
    ]);
  });
});

describe("185-AC4 the description says exactly this", () => {
  it("185-AC4 request_publish_bulk says what counts as solved and what refuses", async () => {
    const { client } = await connected({});
    const description = (await client.listTools()).tools.find((t) => t.name === "request_publish_bulk")!.description!;
    expect(description).toMatch(
      /warning `catalog_workflow_unpublished` counts as solved when the workflow its step calls \(`config\.targetWorkflowId`\) is a workflow in the same bulk/,
    );
    expect(description).toMatch(/any other warning refuses the whole bulk/);
  });

  it("185-AC4 the other ways to ask do not claim it", async () => {
    const { client } = await connected({});
    const tools = (await client.listTools()).tools;
    for (const name of ["request_publish_workflow", "request_publish_release"]) {
      expect(tools.find((t) => t.name === name)!.description).not.toContain("catalog_workflow_unpublished");
    }
  });
});
