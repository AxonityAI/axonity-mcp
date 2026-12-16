import { describe, expect, it, vi } from "vitest";

import type { AxonityClient } from "../src/client.js";
import { registerComponentTools } from "../src/tools/components.js";
import { registerEntityTools } from "../src/tools/register.js";
import { registerTriggerTools } from "../src/tools/triggers.js";
import { registerVersionTools } from "../src/tools/versions.js";
import { MAX_VALIDATION_ISSUES, registerWorkflowMutations } from "../src/tools/workflowMutations.js";

/**
 * axonity-mcp#167, round 1: every workflow write answers with the platform's
 * catalog-checked verdict, verbatim, in the shape apply_workflow_mutations
 * already gives.
 */

const DECISION_ERROR = {
  code: "decision_missing_conditions",
  severity: "error",
  message: "Decision has branches without conditions",
  stepIds: ["decision"],
  edgeIds: ["branch"],
};
const WIRING_WARNING = {
  code: "trigger_not_wired",
  severity: "warning",
  message: "Webhook trigger has no row",
  stepIds: ["trigger-1"],
  edgeIds: [],
};
const VERDICT = {
  launchable: false,
  catalogChecked: true,
  issues: [DECISION_ERROR, WIRING_WARNING],
};

function fakeServer() {
  const handlers = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const server = {
    tool: (name: string, _d: string, _s: unknown, handler: (a: never) => Promise<unknown>) => {
      handlers.set(name, handler as (args: Record<string, unknown>) => Promise<unknown>);
    },
  };
  return { server, handlers };
}

/** `answers` maps a path suffix to what the write route answers; /validate is VERDICT. */
function setup(answers: Record<string, unknown> = {}) {
  const descriptions = new Map<string, string>();
  const { server, handlers } = fakeServer();
  const recording = {
    tool: (name: string, d: string, s: unknown, h: never) => {
      descriptions.set(name, d);
      server.tool(name, d, s, h);
    },
  };
  const answer = (path: string) => {
    if (path.endsWith("/validate")) return VERDICT;
    const hit = Object.keys(answers).find((k) => path.endsWith(k));
    return hit ? answers[hit] : { ok: true };
  };
  const client = {
    get: vi.fn(async (path: string) =>
      path.endsWith("/environment")
        ? { webhooks: [{ id: "h-1", workflowId: "w-1" }] }
        : { ok: true },
    ),
    post: vi.fn(async (path: string) => answer(path)),
    put: vi.fn(async (path: string) => answer(path)),
    patch: vi.fn(async (path: string) => answer(path)),
    del: vi.fn(async () => undefined),
  };
  const c = client as unknown as AxonityClient;
  registerEntityTools(recording as never, c, {
    singular: "workflow",
    basePath: "/api/v1/workflows",
    updateMethod: "PATCH",
    label: "workflows",
  });
  registerVersionTools(recording as never, c, {
    singular: "workflow",
    basePath: "/api/v1/workflows",
    publishedPath: "entity",
  });
  registerComponentTools(recording as never, c);
  registerTriggerTools(recording as never, c);
  registerWorkflowMutations(recording as never, c);
  return { handlers, descriptions, client };
}

function validationOf(result: unknown): Record<string, unknown> {
  const text = (result as { content: { text: string }[] }).content[0].text;
  return (JSON.parse(text) as { validation: Record<string, unknown> }).validation;
}

const CALLS: [string, Record<string, unknown>, Record<string, unknown>][] = [
  ["create_workflow", { fields: { name: "W" } }, { "/workflows": { id: "w-1", version: 1 } }],
  ["update_workflow", { id: "w-1", expectedVersion: 1, fields: { name: "W" } }, {}],
  [
    "restore_workflow_version",
    { id: "w-1", versionId: "v-1", expectedVersion: 1 },
    {},
  ],
  ["duplicate_workflow_component", { workflowId: "w-1", kind: "agent", entityId: "a-1" }, {}],
  ["create_webhook_trigger", { workflowId: "w-1", triggerId: "t-1" }, {}],
  ["delete_webhook_trigger", { webhookId: "h-1", confirm: true }, {}],
  ["replace_workflow_document", { id: "w-1", expectedVersion: 1, document: {} }, {}],
  [
    "apply_workflow_mutations",
    {
      id: "w-1",
      expectedVersion: 1,
      mutations: [
        { type: "update_edge", payload: { edgeId: "branch", condition: "" } },
      ],
    },
    {},
  ],
];

describe("167-AC2 workflow writes answer with the platform's validation, verbatim", () => {
  it.each(CALLS)("%s", async (tool, args, answers) => {
    const { handlers } = setup(answers);
    const v = validationOf(await handlers.get(tool)!(args));
    expect(v.catalogChecked).toBe(true);
    expect(v.launchable).toBe(false);
    expect(v.issueCount).toBe(2);
    // code, severity, stepIds, edgeIds — exactly what the platform said.
    expect(v.issues).toEqual([DECISION_ERROR, WIRING_WARNING]);
    expect(Object.keys(v).sort()).toEqual(
      ["catalogChecked", "issueCount", "issues", "launchable", "source"].sort(),
    );
  });

  it("keeps the write's own answer next to `validation`", async () => {
    const { handlers } = setup({ "/workflows": { id: "w-1", version: 1 } });
    const result = (await handlers.get("create_workflow")!({ fields: { name: "W" } })) as {
      content: { text: string }[];
    };
    expect(JSON.parse(result.content[0].text)).toMatchObject({ id: "w-1", version: 1 });
  });

  it("validates the workflow the write named", async () => {
    const { handlers, client } = setup({ "/workflows": { id: "w-9", version: 1 } });
    await handlers.get("create_workflow")!({ fields: { name: "W" } });
    expect(client.post).toHaveBeenCalledWith("/api/v1/workflows/w-9/validate");
  });

  it("looks up the webhook's workflow before it deletes the row", async () => {
    const { handlers, client } = setup();
    await handlers.get("delete_webhook_trigger")!({ webhookId: "h-1", confirm: true });
    expect(client.post).toHaveBeenCalledWith("/api/v1/workflows/w-1/validate");
    expect(client.del).toHaveBeenCalledWith("/api/v1/webhook-triggers/h-1");
  });

  it("caps the issues like apply_workflow_mutations and says how many were cut", async () => {
    const many = Array.from({ length: MAX_VALIDATION_ISSUES + 5 }, (_, i) => ({
      ...DECISION_ERROR,
      edgeIds: [`e${i}`],
    }));
    const { handlers, client } = setup();
    client.post.mockImplementation(async (path: string) =>
      path.endsWith("/validate") ? { catalogChecked: true, launchable: false, issues: many } : {},
    );
    const v = validationOf(
      await handlers.get("update_workflow")!({ id: "w-1", expectedVersion: 1, fields: {} }),
    );
    expect((v.issues as unknown[]).length).toBe(MAX_VALIDATION_ISSUES);
    expect(v.issueCount).toBe(MAX_VALIDATION_ISSUES + 5);
    expect(v.issuesTruncated).toBe(5);
  });

  it.each(CALLS.slice(0, 6))("a failed validation does not fail the write: %s", async (tool, args, answers) => {
    const { handlers, client } = setup(answers);
    const answer = client.post.getMockImplementation()!;
    client.post.mockImplementation(async (path: string) => {
      if (path.endsWith("/validate")) throw new Error("validate is down");
      return answer(path);
    });
    const result = (await handlers.get(tool)!(args)) as { isError?: boolean };
    expect(result.isError).toBeUndefined();
    const v = validationOf(result);
    expect(v.catalogChecked).toBe(false);
    expect(String(v.unavailable)).toContain("validate is down");
  });

  it("delete_webhook_trigger: a webhook the environment does not list is still deleted, and says so", async () => {
    const { handlers, client } = setup();
    client.get.mockImplementation(async () => ({ webhooks: [] }));
    const result = await handlers.get("delete_webhook_trigger")!({ webhookId: "h-1", confirm: true });
    const text = (result as { content: { text: string }[] }).content[0].text;
    const answer = JSON.parse(text) as { deleted: boolean; validation: Record<string, unknown> };
    expect(answer.deleted).toBe(true);
    expect(answer.validation.catalogChecked).toBe(false);
    expect(String(answer.validation.note)).toContain("Do not retry the delete");
    expect(client.del).toHaveBeenCalledWith("/api/v1/webhook-triggers/h-1");
    expect(client.post.mock.calls.map((c) => c[0])).not.toContain("/api/v1/workflows/w-1/validate");
  });

  it("delete_webhook_trigger: a lookup that fails does not stop the delete", async () => {
    const { handlers, client } = setup();
    client.get.mockImplementation(async () => {
      throw new Error("environment is down");
    });
    const result = await handlers.get("delete_webhook_trigger")!({ webhookId: "h-1", confirm: true });
    expect((result as { isError?: boolean }).isError).toBeUndefined();
    expect(client.del).toHaveBeenCalledWith("/api/v1/webhook-triggers/h-1");
    expect(validationOf(result).catalogChecked).toBe(false);
    expect(client.post).not.toHaveBeenCalled();
  });

  it("delete_webhook_trigger: the id is found whatever its letter case", async () => {
    const { handlers, client } = setup();
    client.get.mockImplementation(async () => ({ webhooks: [{ id: "H-1", workflowId: "w-1" }] }));
    await handlers.get("delete_webhook_trigger")!({ webhookId: "h-1", confirm: true });
    expect(client.post).toHaveBeenCalledWith("/api/v1/workflows/w-1/validate");
  });

  it("a tool of another object kind is left alone", async () => {
    const { server, handlers } = fakeServer();
    const client = { post: vi.fn(async () => ({ id: "a-1" })) };
    registerEntityTools(server as never, client as unknown as AxonityClient, {
      singular: "agent",
      basePath: "/api/v1/agents",
      updateMethod: "PUT",
      label: "agents",
    });
    await handlers.get("create_agent")!({ fields: { name: "A" } });
    expect(client.post).toHaveBeenCalledTimes(1);
  });
});

describe("167-AC2 descriptions say `validation` comes and is to be corrected", () => {
  it.each([
    "create_workflow",
    "update_workflow",
    "restore_workflow_version",
    "duplicate_workflow_component",
    "create_webhook_trigger",
    "delete_webhook_trigger",
    "replace_workflow_document",
    "apply_workflow_mutations",
  ])("%s", (tool) => {
    const d = setup().descriptions.get(tool)!;
    expect(d).toContain("`validation`");
    expect(d).toMatch(/[Cc]orrect each/);
  });

  it("a restore of another kind does not claim it", () => {
    const seen = new Map<string, string>();
    registerVersionTools(
      { tool: (n: string, d: string) => seen.set(n, d) } as never,
      {} as AxonityClient,
      { singular: "skill", basePath: "/api/v1/skills", publishedPath: "versions" },
    );
    expect(seen.get("restore_skill_version")).not.toContain("`validation`");
  });

  it("a restore of a skill posts once, the restore, and answers with `readiness`, not `validation`", async () => {
    const { server, handlers } = fakeServer();
    const client = {
      post: vi.fn(async () => ({ id: "s-1", version: 3 })),
      get: vi.fn(async () => ({ ready: true, blockers: [], warnings: [] })),
    };
    registerVersionTools(server as never, client as unknown as AxonityClient, {
      singular: "skill",
      basePath: "/api/v1/skills",
      publishedPath: "versions",
    });
    const result = (await handlers.get("restore_skill_version")!({
      id: "s-1",
      versionId: "v-1",
      expectedVersion: 2,
    })) as { content: { text: string }[] };
    expect(client.post).toHaveBeenCalledTimes(1);
    expect(client.post).toHaveBeenCalledWith("/api/v1/skills/s-1/versions/v-1/restore", { expectedVersion: 2 });
    const answer = JSON.parse(result.content[0].text) as Record<string, unknown>;
    expect(answer).toMatchObject({ id: "s-1", version: 3, readiness: { checked: true, ready: true } });
    expect(answer.validation).toBeUndefined();
    expect(client.get).toHaveBeenCalledWith("/api/v1/publish-approvals/readiness", {
      entityType: "skill",
      entityId: "s-1",
    });
  });
});

describe("167-AC4 a warning still stops the publish request", () => {
  it("request_publish_workflow refuses and posts nothing to /publish-approvals", async () => {
    const { handlers, client } = setup();
    const result = (await handlers.get("request_publish_workflow")!({ id: "w-1" })) as {
      isError?: boolean;
      content: { text: string }[];
    };
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("trigger_not_wired");
    // Not with a body, and not without one either.
    expect(client.post.mock.calls.map((c) => c[0])).not.toContain("/api/v1/publish-approvals");
  });
});
