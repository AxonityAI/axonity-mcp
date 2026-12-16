import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { AxonityClient } from "../src/client.js";
import { registerAll } from "../src/index.js";
import { CONVENTIONS } from "../src/tools/conventions.js";
import { forbids } from "./denyList.js";

/**
 * axonity-mcp#393 (item 393 f, h, d): the tools for what reached Flow main
 * after the 06/12 refresh — the signed upload URL for a big file or a PDF, the
 * request to switch a module on, and the persona's placement findings.
 */

type Result = { isError?: boolean; content: { text: string }[] };
type Handler = (args: Record<string, unknown>) => Promise<Result>;

const snapshot = JSON.parse(
  readFileSync(fileURLToPath(new URL("./fixtures/openapi.snapshot.json", import.meta.url)), "utf8"),
) as {
  paths: Record<string, Record<string, unknown>>;
  components: { schemas: Record<string, { properties?: Record<string, unknown>; required?: string[] }> };
};

function setup(answers: Partial<Record<"get" | "post" | "put" | "patch", unknown>> = {}) {
  const tools = new Map<string, { description: string; shape: z.ZodRawShape; handler: Handler }>();
  const real = new AxonityClient({ apiUrl: "https://flow.test", token: "axp_t", log: () => {} } as never);
  const client = {
    appUrl: (p: string) => real.appUrl(p),
    get: vi.fn(async () => answers.get ?? {}),
    post: vi.fn(async () => answers.post ?? {}),
    put: vi.fn(async () => answers.put ?? {}),
    patch: vi.fn(async () => answers.patch ?? {}),
    del: vi.fn(async () => ({})),
  };
  registerAll(
    {
      tool: (name: string, description: string, shape: z.ZodRawShape, handler: Handler) =>
        tools.set(name, { description, shape, handler }),
    } as never,
    client as unknown as AxonityClient,
  );
  const call = (name: string, args: Record<string, unknown>) => {
    const t = tools.get(name);
    expect(t, `tool ${name} is registered`).toBeDefined();
    return t!.handler(z.object(t!.shape).parse(args));
  };
  return { tools, client, call };
}
const json = (r: Result) => JSON.parse(r.content[0].text);

const SHA = "ab".repeat(32);
const INTENT = {
  uploadId: "7f0c2a1e-0000-4000-8000-000000000001",
  uploadUrl: "https://flow.example.com/api/v1/run-input-files/uploads/signed.token",
  expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
  headers: { "Content-Type": "application/pdf", "Content-Length": "20480" },
  method: "PUT",
};
const REF = {
  fileId: "6f1c1c3e-2a51-4a35-9a43-0c7d0b1d2e3f",
  filename: "tender.pdf",
  contentType: "application/pdf",
  sizeBytes: 20480,
  sha256: SHA,
};

describe("request_run_input_upload / confirm_run_input_upload (393 f)", () => {
  it("asks with the four things the backend requires, and hands on the platform's URL as given", async () => {
    const { client, call } = setup({ post: INTENT });
    const answer = json(
      await call("request_run_input_upload", {
        filename: "tender.pdf",
        contentType: "application/pdf",
        sizeBytes: 20480,
        sha256: SHA.toUpperCase(),
      }),
    );
    expect(client.post).toHaveBeenCalledWith("/api/v1/run-input-files/uploads", {
      filename: "tender.pdf",
      contentType: "application/pdf",
      sizeBytes: 20480,
      sha256: SHA,
    });
    expect(answer.uploadUrl).toBe(INTENT.uploadUrl);
    expect(answer.uploadId).toBe(INTENT.uploadId);
    expect(answer.method).toBe("PUT");
    expect(answer.headers).toEqual(INTENT.headers);
    expect(answer.expiresAt).toBe(INTENT.expiresAt);
    expect(answer.validForSeconds).toBeGreaterThan(14 * 60);
    expect(answer.validForSeconds).toBeLessThanOrEqual(15 * 60);
  });

  it("sends exactly the keys of the backend's RunInputUploadRequest", async () => {
    const schema = snapshot.components.schemas.RunInputUploadRequest!;
    const { client, call } = setup({ post: INTENT });
    await call("request_run_input_upload", {
      filename: "a.pdf", contentType: "application/pdf", sizeBytes: 3, sha256: SHA,
    });
    const body = (client.post.mock.calls[0] as unknown as [string, object])[1];
    expect(Object.keys(body).sort()).toEqual(Object.keys(schema.properties!).sort());
    expect([...schema.required!].sort()).toEqual(Object.keys(body).sort());
    expect(snapshot.paths["/api/v1/run-input-files/uploads"]).toHaveProperty("post");
  });

  it("lets an empty file ask for an upload (sizeBytes 0, the SHA-256 of nothing) and still refuses a negative size", async () => {
    const EMPTY_SHA = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
    const { client, call } = setup({ post: INTENT });
    const ok = await call("request_run_input_upload", {
      filename: "empty.txt", contentType: "text/plain", sizeBytes: 0, sha256: EMPTY_SHA,
    });
    expect(ok.isError).toBeFalsy();
    expect(client.post).toHaveBeenCalledWith("/api/v1/run-input-files/uploads", {
      filename: "empty.txt", contentType: "text/plain", sizeBytes: 0, sha256: EMPTY_SHA,
    });
    expect(() =>
      call("request_run_input_upload", {
        filename: "a.txt", contentType: "text/plain", sizeBytes: -1, sha256: EMPTY_SHA,
      }),
    ).toThrow();
  });

  it("the pinned backend answers `uploadUrl`, the field this tool hands on", () => {
    const props = snapshot.components.schemas.RunInputUploadIntentResponse!.properties!;
    expect(props).toHaveProperty("uploadUrl");
  });

  it("refuses a hash that is not a SHA-256 and a type that is not a media type, before any call", async () => {
    const { client, call } = setup({ post: INTENT });
    const badHash = await call("request_run_input_upload", {
      filename: "a.pdf", contentType: "application/pdf", sizeBytes: 3, sha256: "nope",
    });
    expect(badHash.isError).toBe(true);
    expect(badHash.content[0]!.text).toMatch(/64\s+hexadecimal/);
    const badType = await call("request_run_input_upload", {
      filename: "a.pdf", contentType: "pdf", sizeBytes: 3, sha256: SHA,
    });
    expect(badType.isError).toBe(true);
    expect(client.post).not.toHaveBeenCalled();
  });

  it("the description says what to PUT, with which headers, once, and then to confirm", () => {
    const { tools } = setup();
    const d = tools.get("request_run_input_upload")!.description;
    expect(d).toMatch(/PUT/);
    expect(d).toMatch(/PDF/);
    expect(d).toMatch(/no Authorization/i);
    expect(d).toMatch(/ONCE/);
    expect(d).toContain("confirm_run_input_upload");
    expect(d).toContain("expiresAt");
  });

  it("confirm reads the upload and forwards the reference unchanged", async () => {
    const { client, call } = setup({ get: REF });
    const answer = json(await call("confirm_run_input_upload", { uploadId: INTENT.uploadId }));
    expect(client.get).toHaveBeenCalledWith(`/api/v1/run-input-files/uploads/${INTENT.uploadId}`);
    expect(answer).toEqual(REF);
    expect(Object.keys(answer).sort()).toEqual(
      [...snapshot.components.schemas.RunInputFileResponse!.required!].sort(),
    );
  });

  it("upload_run_input_file sends a PDF and everything big to the new route", () => {
    const { tools } = setup();
    const d = tools.get("upload_run_input_file")!.description;
    expect(d).toContain("request_run_input_upload");
    expect(d).toContain("confirm_run_input_upload");
    expect(d).toMatch(/PDF/);
  });
});

describe("request_module_enable (393 h)", () => {
  it("is the PUT of enabled:true, and nothing else can be asked", async () => {
    const accepted = { status: "pending_approval", approval: { id: "a-1" }, message: "asked" };
    const { client, call, tools } = setup({ put: accepted });
    expect(Object.keys(tools.get("request_module_enable")!.shape)).toEqual(["id"]);
    const asked = await call("request_module_enable", { id: "reader" });
    expect(client.put).toHaveBeenCalledWith("/api/v1/modules/reader/enabled", { enabled: true });
    // A request a person approves is told as NOT DONE YET, with the approval id.
    expect(asked.isError).toBeUndefined();
    expect(asked.content[0]!.text).toMatch(/^NOT DONE YET/);
    expect(asked.content[0]!.text).toContain("a-1");
  });

  it("a request the environment approved at once comes back as it is, `approved`", async () => {
    const done = { status: "approved", approval: { id: "a-2" }, message: "done" };
    const { call } = setup({ put: done });
    expect(json(await call("request_module_enable", { id: "reader" }))).toEqual(done);
  });

  it("the deny list no longer closes the route, and still closes the rest of the lifecycle", () => {
    expect(forbids("PUT", "/api/v1/modules/reader/enabled")).toBe(false);
    expect(forbids("POST", "/api/v1/modules/reader/deletion")).toBe(true);
  });

  it("explains what a pending request is and what `approved` means, not who may decide", () => {
    const { tools } = setup();
    const d = tools.get("request_module_enable")!.description;
    expect(d).toMatch(/pending_approval/);
    expect(d).toMatch(/approved/);
    expect(d).not.toMatch(/administrator|token_self_publish|protected/i);
  });
});

describe("the persona's placementWarnings (393 d)", () => {
  const warning = {
    code: "persona_has_lists",
    blocksPublish: false,
    message: "The persona has a list of steps. Put them in the step's activities.",
    homes: ["step_instructions"],
    excerpt: null,
    line: 3,
  };
  const blocking = { ...warning, code: "persona_too_long", blocksPublish: true, homes: ["policy", "reference_doc"], line: null };

  it("create_agent, update_agent and create_agent_persona hand the warnings on, word for word", async () => {
    const created = { id: "agent-1", version: 1, placementWarnings: [warning, blocking] };
    const { call, client } = setup({ post: created, put: { id: "agent-1", version: 2, placementWarnings: [warning] } });
    // `readiness` rides beside the write's own answer (#167); the rest is word for word.
    const withoutReadiness = (answer: Record<string, unknown>) => {
      const { readiness: _readiness, ...own } = answer;
      return own;
    };
    expect(withoutReadiness(json(await call("create_agent", { fields: { name: "A", persona: "x" } })))).toEqual(created);
    expect(withoutReadiness(json(await call("update_agent", { id: "agent-1", expectedVersion: 1, fields: { persona: "y" } }))))
      .toEqual({ id: "agent-1", version: 2, placementWarnings: [warning] });
    expect(json(await call("create_agent_persona", { agentId: "agent-1", expectedVersion: 2, persona: "z" })).placementWarnings)
      .toEqual([warning]);
    expect(client.put).toHaveBeenCalledTimes(2);
  });

  it("the agent tools say what the warnings are and the rule", () => {
    const { tools } = setup();
    for (const name of ["create_agent", "update_agent", "create_agent_persona", "request_publish_agent"]) {
      expect(tools.get(name)!.description, name).toContain("placementWarnings");
    }
    for (const name of ["create_agent", "update_agent", "create_agent_persona"]) {
      const d = tools.get(name)!.description;
      expect(d, name).toMatch(/1,500 characters/);
      expect(d, name).toContain("attach_policy_to_agent");
      expect(d, name).toContain("attach_reference_to_agent");
      expect(d, name).toContain("attach_skill_to_agent");
    }
  });

  it("the connector keeps nothing: a finding on a write does not stop a later request, Flow decides", async () => {
    const { call, client } = setup({ post: { id: "agent-1", version: 1, placementWarnings: [blocking] } });
    await call("create_agent", { fields: { name: "A", persona: "long" } });
    client.post.mockClear();
    client.post.mockResolvedValue({ status: "pending" });
    const asked = await call("request_publish_agent", { id: "agent-1" });
    expect(asked.isError).toBeUndefined();
    expect(client.post).toHaveBeenCalledWith("/api/v1/publish-approvals", { entityType: "agent", entityId: "agent-1" });
    client.post.mockClear();
    await call("request_publish_bulk", { requests: [{ entityType: "agent", entityId: "agent-1" }] });
    expect(client.post).toHaveBeenCalledWith("/api/v1/publish-approvals/bulk", {
      requests: [{ entityType: "agent", entityId: "agent-1" }],
    });
  });

  it("a refusal shows the blockers Flow returned", async () => {
    const { call, client } = setup();
    const { AxonityApiError } = await import("../src/errors.js");
    client.post.mockRejectedValue(
      new AxonityApiError("publish_not_ready: agent persona_too_long: too long", 422),
    );
    const refused = await call("request_publish_agent", { id: "agent-1" });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("persona_too_long");
  });

  it("the three ways to ask say what Flow does, each in its own words", () => {
    const { tools } = setup();
    const single = tools.get("request_publish_agent")!.description;
    const bulk = tools.get("request_publish_bulk")!.description;
    const release = tools.get("request_publish_release")!.description;
    for (const d of [single, bulk, release]) {
      expect(d).toMatch(/REFUSED/);
      expect(d).toContain("publish_not_ready");
      expect(d).toContain("status");
    }
    expect(single).not.toMatch(/same bulk|same release/);
    expect(bulk).toMatch(/counts as solved when that dependency is in the same bulk/);
    expect(release).toMatch(/counts as solved when that member is in the same release/);
    expect(release).not.toMatch(/RECORDED/);
  });

  it("the authoring contract and the workflow spec carry the persona rule", () => {
    const { tools } = setup();
    for (const name of ["get_entity_authoring_contract", "get_workflow_authoring_spec"]) {
      const d = tools.get(name)!.description;
      expect(d, name).toMatch(/1,500 characters/);
      expect(d, name).toMatch(/POLICY/);
      expect(d, name).toMatch(/REFERENCE DOC/);
      expect(d, name).toContain("attach_skill_to_agent");
    }
  });
});

describe("the guide (393 b, d, f, h, i)", () => {
  it("no longer says linking is closed to a token, or that agent links are outside the draft", () => {
    expect(CONVENTIONS).not.toMatch(/no workflow-scoped reference-doc route/);
    expect(CONVENTIONS).not.toMatch(/lives OUTSIDE the entity body/);
    expect(CONVENTIONS).toMatch(/change to the agent's DRAFT/);
    expect(CONVENTIONS).toContain("attach_reference_to_workflow");
  });

  it("names the owner of a workflow orchestratorAgentId", () => {
    expect(CONVENTIONS).toMatch(/OWNER of a workflow is\s+\\?`orchestratorAgentId/);
  });

  it("has the recipe for giving an agent a PDF, in order", () => {
    const at = (needle: string) => {
      const i = CONVENTIONS.indexOf(needle);
      expect(i, needle).toBeGreaterThan(0);
      return i;
    };
    const start = at("## Giving an agent a PDF");
    const recipe = CONVENTIONS.slice(start, CONVENTIONS.indexOf("\n## ", start + 1));
    const order = [
      "request_module_enable",
      "document_reading",
      '{ "type": "list", "itemType": "file" }',
      '{"files":{"source":"predecessor","stepId":"workflow","outputId":"<the input\'s id>"}}',
      "request_run_input_upload",
      "confirm_run_input_upload",
      "triggerInput",
    ].map((n) => {
      const i = recipe.indexOf(n);
      expect(i, n).toBeGreaterThanOrEqual(0);
      return i;
    });
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it("says how an object output is shaped and what a schema needs", () => {
    expect(CONVENTIONS).toMatch(/kind: "object"\\?`? WITH \\?`expectedOutputSchemaId/);
    expect(CONVENTIONS).toMatch(/has_keys/);
    expect(CONVENTIONS).toMatch(/NO \\?`target/);
    expect(CONVENTIONS).toMatch(/in the schema's\s+\\?`properties/);
    expect(CONVENTIONS).toMatch(/schema WITHOUT validators blocks the publication/);
  });

  it("says a request with blockers is refused, what a bulk counts as solved, and that `approved` went live", () => {
    expect(CONVENTIONS).toMatch(/request with blockers is REFUSED/);
    expect(CONVENTIONS).toMatch(/in the same bulk counts as solved/);
    expect(CONVENTIONS).toMatch(/answers \\?`status: approved\\?`, it was approved and published at\s+once/);
    expect(CONVENTIONS).not.toMatch(/token_self_publish|protected\s+environment/);
  });
});
