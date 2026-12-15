import { describe, expect, it, vi } from "vitest";

import type { AxonityClient } from "../src/client.js";
import { errorForStatus } from "../src/errors.js";
import { registerAttachTools, registerCatalogTools } from "../src/tools/extras.js";
import { registerRunTools } from "../src/tools/runs.js";
import { registerTriggerTools } from "../src/tools/triggers.js";

function fakeServer() {
  const handlers = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const server = {
    tool: (name: string, _d: string, _s: unknown, handler: (a: never) => Promise<unknown>) => {
      handlers.set(name, handler as (args: Record<string, unknown>) => Promise<unknown>);
    },
  };
  return { server, handlers };
}

function fakeClient() {
  return {
    get: vi.fn(async () => ({ ok: true })),
    post: vi.fn(async () => ({ ok: true })),
    put: vi.fn(async () => ({ ok: true })),
    patch: vi.fn(async () => ({ ok: true })),
    del: vi.fn(async () => undefined),
  };
}

function setup(register: (s: never, c: never) => void) {
  const { server, handlers } = fakeServer();
  const client = fakeClient();
  register(server as never, client as never);
  return { handlers, client };
}

describe("webhook triggers", () => {
  it("creates workflow-scoped, not at a flat /webhook-triggers path", async () => {
    // The epic named the flat path; only rotate/delete are flat.
    const { handlers, client } = setup(registerTriggerTools);
    await handlers.get("create_webhook_trigger")!({ workflowId: "w-1", triggerId: "t-1" });
    expect(client.post).toHaveBeenCalledWith("/api/v1/workflows/w-1/webhook-triggers", {
      triggerId: "t-1",
    });
  });

  it("includes expectedInputSchema only when given", async () => {
    const { handlers, client } = setup(registerTriggerTools);
    await handlers.get("create_webhook_trigger")!({
      workflowId: "w-1",
      triggerId: "t-1",
      expectedInputSchema: { type: "object" },
    });
    expect(client.post).toHaveBeenCalledWith("/api/v1/workflows/w-1/webhook-triggers", {
      triggerId: "t-1",
      expectedInputSchema: { type: "object" },
    });
  });

  it("rotates and deletes at the flat trigger path", async () => {
    const { handlers, client } = setup(registerTriggerTools);
    await handlers.get("rotate_webhook_trigger")!({ webhookId: "h-1", confirm: true });
    expect(client.post).toHaveBeenCalledWith("/api/v1/webhook-triggers/h-1/rotate");

    await handlers.get("delete_webhook_trigger")!({ webhookId: "h-1", confirm: true });
    expect(client.del).toHaveBeenCalledWith("/api/v1/webhook-triggers/h-1");
  });
});

describe("list_environment_webhook_triggers", () => {
  const ROW = {
    id: "h-1",
    workflowId: "w-1",
    name: "Order in",
    maskedAddress: "https://app.example/api/v1/triggers/••••",
    addressRecoverable: true,
    isNew: false,
    enabled: true,
    createdAt: "2026-12-01T10:00:00+00:00",
  };

  function setupWith(get: () => Promise<unknown>) {
    const { server, handlers } = fakeServer();
    const client = { ...fakeClient(), get: vi.fn(get) };
    registerTriggerTools(server as never, client as never);
    return { handlers, client };
  }

  it("reads the workspace-wide list, takes no argument, and changes nothing", async () => {
    const { handlers, client } = setupWith(async () => ({ webhooks: [ROW], lastDeployAt: null }));
    const result = (await handlers.get("list_environment_webhook_triggers")!({})) as {
      content: { text: string }[];
    };
    expect(client.get).toHaveBeenCalledWith("/api/v1/webhook-triggers/environment");
    expect(client.post).not.toHaveBeenCalled();
    expect(client.put).not.toHaveBeenCalled();
    expect(client.patch).not.toHaveBeenCalled();
    expect(client.del).not.toHaveBeenCalled();
    expect(JSON.parse(result.content[0].text)).toEqual({ webhooks: [ROW], lastDeployAt: null });
  });

  it("never shows a secret, even if the platform were to send one", async () => {
    const { handlers } = setupWith(async () => ({
      webhooks: [{ ...ROW, token: "whk_live_secret", plaintextToken: "whk_live_secret", address: "https://app.example/api/v1/triggers/whk_live_secret" }],
      lastDeployAt: "2026-12-10T08:00:00+00:00",
      secret: "whk_live_secret",
    }));
    const result = (await handlers.get("list_environment_webhook_triggers")!({})) as {
      content: { text: string }[];
    };
    const text = result.content[0].text;
    expect(text).not.toContain("whk_live_secret");
    expect(JSON.parse(text)).toEqual({ webhooks: [ROW], lastDeployAt: "2026-12-10T08:00:00+00:00" });
  });

  it("a member's token gets the 403 back plainly: administrator only, do not retry", async () => {
    const { handlers } = setupWith(async () => {
      throw errorForStatus(403, {
        error: "Only administrators can perform this action",
        code: "forbidden",
        retryable: false,
        message: "Only administrators can perform this action",
      });
    });
    const result = (await handlers.get("list_environment_webhook_triggers")!({})) as {
      isError?: boolean;
      content: { text: string }[];
    };
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/ADMINISTRATOR ONLY/);
    expect(result.content[0].text).not.toMatch(/read-only token/);
  });

  it("says what it returns (no secret), not who may call it", () => {
    const descriptions = new Map<string, string>();
    registerTriggerTools(
      { tool: (name: string, d: string) => descriptions.set(name, d) } as never,
      fakeClient() as never,
    );
    const d = descriptions.get("list_environment_webhook_triggers")!;
    expect(d).not.toMatch(/ADMINISTRATOR ONLY|created by an administrator/);
    expect(d).toMatch(/No secret/);
    expect(d).toMatch(/Read-only/);
  });
});

describe("cron schedules", () => {
  it("sends cronExpr — not `cron` or `expression`", async () => {
    const { handlers, client } = setup(registerTriggerTools);
    await handlers.get("create_cron_schedule")!({
      workflowId: "w-1",
      triggerId: "t-1",
      cronExpr: "0 9 * * 1-5",
      timezone: "Europe/Brussels",
    });
    expect(client.post).toHaveBeenCalledWith("/api/v1/workflows/w-1/cron-schedules", {
      triggerId: "t-1",
      cronExpr: "0 9 * * 1-5",
      timezone: "Europe/Brussels",
    });
  });

  it("omits optional fields rather than sending undefined", async () => {
    const { handlers, client } = setup(registerTriggerTools);
    await handlers.get("create_cron_schedule")!({
      workflowId: "w-1",
      triggerId: "t-1",
      cronExpr: "* * * * *",
    });
    expect(client.post).toHaveBeenCalledWith("/api/v1/workflows/w-1/cron-schedules", {
      triggerId: "t-1",
      cronExpr: "* * * * *",
    });
  });

  it("deletes at the flat schedule path", async () => {
    const { handlers, client } = setup(registerTriggerTools);
    await handlers.get("delete_cron_schedule")!({ scheduleId: "c-1", confirm: true });
    expect(client.del).toHaveBeenCalledWith("/api/v1/cron-schedules/c-1");
  });
});

describe("conditional triggers", () => {
  it("creates workflow-scoped with the full body", async () => {
    const { handlers, client } = setup(registerTriggerTools);
    await handlers.get("create_conditional_trigger")!({
      workflowId: "w-1",
      triggerId: "t-1",
      agentId: "a-1",
      conditionText: "a new CV arrives",
      repeatIntervalMinutes: 15,
    });
    expect(client.post).toHaveBeenCalledWith(
      "/api/v1/workflows/w-1/conditional-triggers",
      {
        workflowId: "w-1",
        triggerId: "t-1",
        agentId: "a-1",
        conditionText: "a new CV arrives",
        repeatIntervalMinutes: 15,
      },
    );
  });

  it("patches only the fields supplied", async () => {
    const { handlers, client } = setup(registerTriggerTools);
    await handlers.get("update_conditional_trigger")!({
      triggerId: "ct-1",
      enabled: false,
    });
    expect(client.patch).toHaveBeenCalledWith("/api/v1/conditional-triggers/ct-1", {
      enabled: false,
    });
  });
});

describe("run observability", () => {
  it("maps camelCase args to the route's snake_case query params", async () => {
    const { handlers, client } = setup(registerRunTools);
    await handlers.get("list_runs")!({
      status: "running,failed",
      includeArchived: true,
      limit: 10,
    });
    expect(client.get).toHaveBeenCalledWith("/api/v1/runs", {
      status: "running,failed",
      created_after: undefined,
      created_before: undefined,
      include_archived: true,
      limit: 10,
      offset: undefined,
    });
  });

  it("uses archived_only on the workflow-scoped route, not include_archived", async () => {
    // The two routes genuinely differ; this is the one that trips people up.
    const { handlers, client } = setup(registerRunTools);
    await handlers.get("list_workflow_runs")!({ workflowId: "w-1", archivedOnly: true });
    expect(client.get).toHaveBeenCalledWith("/api/v1/workflows/w-1/runs", {
      status: undefined,
      archived_only: true,
    });
  });

  it("reads detail, trace and cost at their own paths", async () => {
    const { handlers, client } = setup(registerRunTools);
    await handlers.get("read_run")!({ runId: "r-1" });
    await handlers.get("read_run_trace")!({ runId: "r-1" });
    await handlers.get("read_run_cost")!({ runId: "r-1" });
    // read_run overrides the backend's own default: the workflow snapshot is
    // 81% of a real response and never the answer to a question about the run.
    expect(client.get).toHaveBeenNthCalledWith(1, "/api/v1/runs/r-1", {
      includeSnapshot: false,
    });
    expect(client.get).toHaveBeenNthCalledWith(2, "/api/v1/runs/r-1/trace");
    expect(client.get).toHaveBeenNthCalledWith(3, "/api/v1/runs/r-1/cost");
  });

  it("asks the trace for its tool-calls view when told to (#2996)", async () => {
    const { handlers, client } = setup(registerRunTools);
    await handlers.get("read_run_trace")!({ runId: "r-1", view: "toolCalls" });
    expect(client.get).toHaveBeenCalledWith("/api/v1/runs/r-1/trace", {
      view: "toolCalls",
    });
  });

  it("archives and unarchives", async () => {
    const { handlers, client } = setup(registerRunTools);
    await handlers.get("archive_run")!({ runId: "r-1" });
    expect(client.post).toHaveBeenCalledWith("/api/v1/runs/r-1/archive");
    await handlers.get("unarchive_run")!({ runId: "r-1" });
    expect(client.post).toHaveBeenCalledWith("/api/v1/runs/r-1/unarchive");
  });

  it("sends runIds for bulk operations", async () => {
    const { handlers, client } = setup(registerRunTools);
    await handlers.get("bulk_archive_runs")!({ runIds: ["r-1", "r-2"] });
    expect(client.post).toHaveBeenCalledWith("/api/v1/runs/bulk/archive", {
      runIds: ["r-1", "r-2"],
    });
    await handlers.get("bulk_delete_runs")!({ runIds: ["r-1"], confirm: true });
    expect(client.post).toHaveBeenCalledWith("/api/v1/runs/bulk/delete", {
      runIds: ["r-1"],
    });
  });
});

describe("attach / detach symmetry", () => {
  it("registers a detach for every attach", () => {
    const { handlers } = setup(registerAttachTools);
    const names = [...handlers.keys()];
    const attaches = names.filter((n) => n.startsWith("attach_"));
    // Four until axonity-flow#1061 gave reference docs the workflow-scoped
    // trio; five now. The count is pinned so a pair cannot arrive unnoticed —
    // the loop below is what actually matters.
    expect(attaches).toHaveLength(5);
    for (const a of attaches) {
      expect(names).toContain(a.replace("attach_", "detach_").replace("_to_", "_from_"));
    }
  });

  it("detaches with DELETE on the same path attach POSTs to", async () => {
    const { handlers, client } = setup(registerAttachTools);
    await handlers.get("attach_skill_to_agent")!({ agentId: "a-1", skillId: "s-1" });
    expect(client.post).toHaveBeenCalledWith("/api/v1/agents/a-1/skills-v2/s-1");

    await handlers.get("detach_skill_from_agent")!({ agentId: "a-1", skillId: "s-1" });
    expect(client.del).toHaveBeenCalledWith("/api/v1/agents/a-1/skills-v2/s-1");
  });

  it("detaches a skill from a workflow and a policy from an agent", async () => {
    const { handlers, client } = setup(registerAttachTools);
    await handlers.get("detach_skill_from_workflow")!({ workflowId: "w-1", skillId: "s-1" });
    expect(client.del).toHaveBeenCalledWith("/api/v1/workflows/w-1/skills-v2/s-1");

    await handlers.get("detach_policy_from_agent")!({ agentId: "a-1", policyId: "p-1" });
    expect(client.del).toHaveBeenCalledWith("/api/v1/agents/a-1/policies/p-1");
  });

  /**
   * This test used to assert the OPPOSITE — that there was no reference-doc /
   * workflow pair, because the backend had no such route. axonity-flow#1061
   * added one, mirroring `workflow_skills_router`, and until then the process
   * panel "attached" a doc by rewriting its `scope`, which the runtime ignores:
   * a link nothing read. So the absence this pinned has become a presence, and
   * pinning it the old way would have kept the connector from the fix.
   */
  it("attaches a reference doc to a workflow, and detaches it (axonity-flow#1061)", async () => {
    const { handlers, client } = setup(registerAttachTools);
    const names = [...handlers.keys()];
    expect(names).toContain("attach_reference_to_workflow");
    expect(names).toContain("detach_reference_from_workflow");

    await handlers.get("attach_reference_to_workflow")!({
      workflowId: "w-1",
      refId: "r-1",
    });
    expect(client.post).toHaveBeenCalledWith(
      "/api/v1/workflows/w-1/reference-docs/r-1",
    );

    await handlers.get("detach_reference_from_workflow")!({
      workflowId: "w-1",
      refId: "r-1",
    });
    expect(client.del).toHaveBeenCalledWith(
      "/api/v1/workflows/w-1/reference-docs/r-1",
    );
  });
});

describe("catalog and cloning", () => {
  it("lists the system-tools catalog", async () => {
    const { handlers, client } = setup(registerCatalogTools);
    await handlers.get("list_system_tools")!({});
    expect(client.get).toHaveBeenCalledWith("/api/v1/system-tools");
  });

  it("clones a method, with the body the route requires", async () => {
    const { handlers, client } = setup(registerCatalogTools);
    await handlers.get("clone_method")!({ methodId: "f-1" });
    expect(client.post).toHaveBeenCalledWith("/api/v1/methods/f-1/clone", {});
  });

  it("clones a prompt snippet", async () => {
    const { handlers, client } = setup(registerCatalogTools);
    await handlers.get("clone_prompt_snippet")!({ snippetId: "ps-1" });
    expect(client.post).toHaveBeenCalledWith("/api/v1/prompt-snippets/ps-1/clone");
  });
});
