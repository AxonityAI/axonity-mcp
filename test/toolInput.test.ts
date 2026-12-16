import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { pathId } from "../src/ids.js";
import { type Lookup, readInput } from "../src/toolInput.js";

/**
 * #172 — the input layer, on its own: one call's arguments in, the arguments
 * the tool takes out (or a refusal that says what to send). No server and no
 * backend: `lookup` is what finds the objects behind a short id.
 */

const FULL = "5b0f6f0e-3a43-4d1e-9a7e-0c6a1f6a9c11";
const OTHER = "5b0f6f0e-9999-4d1e-9a7e-0c6a1f6a9c22";
const RUN = "0e2c9a4f-1b6d-4c3e-8f50-7a9b1c2d3e4f";
const DIGEST = "0f1e2d3c4b5a69788796a5b4c3d2e1f0";

const PATHS = new Map([
  ["workflow", "/api/v1/workflows"],
  ["agent", "/api/v1/agents"],
]);

/** What a lookup answers: these rows, read to the end unless said otherwise. */
const finds =
  (matches: { id: string; name?: string }[], more: { truncated?: boolean; ownOnly?: boolean } = {}): Lookup =>
  async () => ({ matches, truncated: false, ownOnly: false, ...more });

const none: Lookup = vi.fn(async () => {
  throw new Error("lookup must not be called");
});

const approval = { approvalId: pathId.describe("The approval's id.") };
const run = { runId: pathId, digest: pathId };
const table = { tableId: pathId, limit: z.number().int().optional() };
const published = { id: pathId };

const read = (tool: string, shape: z.ZodRawShape, args: unknown, lookup: Lookup = none) =>
  readInput(tool, shape, args, { entityPaths: PATHS, lookup });

describe("172-AC1 a short id that names exactly one object is read as that object", () => {
  it("172-AC1 replaces the 8 characters by the full id and says so", async () => {
    const lookup: Lookup = vi.fn(finds([{ id: FULL, name: "Release April" }]));
    const out = await read("get_publish_approval", approval, { approvalId: "5b0f6f0e" }, lookup);
    expect(out.data).toEqual({ approvalId: FULL });
    expect(out.notes.join("\n")).toContain(FULL);
    expect(lookup).toHaveBeenCalledWith(
      expect.objectContaining({ label: "publish approval", path: "/api/v1/publish-approvals" }),
      "5b0f6f0e",
    );
  });

  it("172-AC1 reads the entity of a read_*_published tool from its own list", async () => {
    const lookup: Lookup = vi.fn(finds([{ id: FULL, name: "Intake" }]));
    const out = await read("read_workflow_published", published, { id: "5B0F6F0E" }, lookup);
    expect(out.data).toEqual({ id: FULL });
    expect(lookup).toHaveBeenCalledWith(
      expect.objectContaining({ label: "workflow", path: "/api/v1/workflows" }),
      "5B0F6F0E",
    );
  });

  it("172-AC1 leaves a full id alone and asks the backend nothing", async () => {
    const out = await read("get_publish_approval", approval, { approvalId: FULL });
    expect(out.data).toEqual({ approvalId: FULL });
    expect(out.notes).toEqual([]);
  });
});

describe("172-AC1 the argument alone does not say which sort an id is: the tool does too", () => {
  it("172-AC1 get_action_approval is looked up in the action approvals, not the publish approvals", async () => {
    const lookup: Lookup = vi.fn(finds([{ id: FULL, name: "Change the role of Ann" }]));
    const out = await read("get_action_approval", approval, { approvalId: "5b0f6f0e" }, lookup);
    expect(out.data).toEqual({ approvalId: FULL });
    expect(lookup).toHaveBeenCalledWith(
      expect.objectContaining({ label: "action approval", path: "/api/v1/action-approvals", names: ["targetLabel"] }),
      "5b0f6f0e",
    );
    expect(lookup).not.toHaveBeenCalledWith(expect.objectContaining({ path: "/api/v1/publish-approvals" }), expect.anything());
  });

  it("172-AC1 a publish approval is read from the key Flow answers it under", async () => {
    const lookup: Lookup = vi.fn(finds([]));
    await read("get_publish_approval", approval, { approvalId: "5b0f6f0e" }, lookup).catch(() => undefined);
    expect(lookup).toHaveBeenCalledWith(
      expect.objectContaining({ path: "/api/v1/publish-approvals", rows: "approvals", names: ["entityName"] }),
      "5b0f6f0e",
    );
  });

  const wf = { id: pathId, expectedVersion: z.number().int(), fields: z.record(z.unknown()) };
  const cases: [string, z.ZodRawShape, Record<string, unknown>, string][] = [
    ["update_workflow", wf, { id: "5b0f6f0e", expectedVersion: 1, fields: {} }, "workflow"],
    ["list_agent_versions", { id: pathId }, { id: "5b0f6f0e" }, "agent"],
    ["start_workflow_run", { workflowId: pathId }, { workflowId: "5b0f6f0e" }, "workflow"],
    ["read_agent_persona", { agentId: pathId }, { agentId: "5b0f6f0e" }, "agent"],
  ];
  for (const [tool, shape, args, label] of cases) {
    it(`172-AC1 ${tool} reads a short id from the list of ${label}s`, async () => {
      const lookup: Lookup = vi.fn(finds([{ id: FULL, name: "Intake" }]));
      const out = await read(tool, shape, args, lookup);
      expect(Object.values(out.data as object)).toContain(FULL);
      expect(lookup).toHaveBeenCalledWith(expect.objectContaining({ label }), "5b0f6f0e");
    });
  }

  it("172-AC1 update_data_table_row is not an entity: its id is left alone", async () => {
    const out = await read("update_data_table_row", { id: pathId }, { id: "row-7" });
    expect(out.data).toEqual({ id: "row-7" });
  });

  it("172-AC1 a run is still refused with the pointer, for workflowId and agentId nothing changes", async () => {
    await expect(read("read_run", { runId: pathId }, { runId: "0e2c9a4f" })).rejects.toThrow(/list_runs/);
  });
});

describe("172-AC2 a short id that names none or several is refused, never guessed", () => {
  it("172-AC2 names every candidate with its name when there are several", async () => {
    const lookup = finds([
      { id: FULL, name: "Intake" },
      { id: OTHER, name: "Billing" },
    ]);
    const asked = read("read_workflow_published", published, { id: "5b0f6f0e" }, lookup);
    await expect(asked).rejects.toThrow(/Intake/);
    await expect(asked).rejects.toThrow(new RegExp(OTHER));
    await expect(asked).rejects.toThrow(/Billing/);
  });

  it("172-AC2 says there is none when nothing starts with it", async () => {
    const asked = read("get_publish_release", { releaseId: pathId }, { releaseId: "deadbeef" }, finds([]));
    await expect(asked).rejects.toThrow(/No release approval .* starts with `deadbeef`/);
  });

  it("172-AC2 an answer that was cut short does not say none, nor one", async () => {
    const none = read("get_publish_release", { releaseId: pathId }, { releaseId: "deadbeef" }, finds([], { truncated: true }));
    await expect(none).rejects.toThrow(/only the first 2000 were searched/);
    const one = read("read_workflow_published", published, { id: "5b0f6f0e" }, finds([{ id: FULL }], { truncated: true }));
    await expect(one).rejects.toThrow(/only the first 2000 were searched/);
  });

  it("172-AC2 says whose requests were searched when only the own ones could be", async () => {
    const asked = read("get_publish_approval", approval, { approvalId: "deadbeef" }, finds([], { ownOnly: true }));
    await expect(asked).rejects.toThrow(/among your own requests/);
  });

  it("172-AC2 says that archived ones are left out", async () => {
    const asked = read("read_workflow_published", published, { id: "deadbeef" }, finds([]));
    await expect(asked).rejects.toThrow(/archived ones left out/);
  });

  it("172-AC2 does not search runs: it refuses and points at list_runs", async () => {
    const asked = read("read_run", { runId: pathId }, { runId: "0e2c9a4f" }, none);
    await expect(asked).rejects.toThrow(/list_runs/);
    expect(none).not.toHaveBeenCalled();
  });
});

describe("172-AC3 the names that failed in practice are understood", () => {
  const cases: [string, z.ZodRawShape, Record<string, unknown>, Record<string, unknown>][] = [
    ["get_publish_approval", approval, { id: FULL }, { approvalId: FULL }],
    ["read_run", { runId: pathId }, { id: RUN }, { runId: RUN }],
    ["list_data_table_rows", table, { id: FULL, limit: 5 }, { tableId: FULL, limit: 5 }],
    ["read_run_value", run, { runId: RUN, hash: DIGEST }, { runId: RUN, digest: DIGEST }],
    ["read_workflow_published", published, { workflowId: FULL }, { id: FULL }],
  ];
  for (const [tool, shape, given, expected] of cases) {
    it(`172-AC3 ${tool} ${JSON.stringify(Object.keys(given))}`, async () => {
      const out = await read(tool, shape, given);
      expect(out.data).toEqual(expected);
      const [from] = Object.keys(given).filter((key) => !(key in expected));
      const [to] = Object.keys(expected).filter((key) => !(key in given));
      expect(out.notes.join("\n")).toContain(`\`${from}\` was read as \`${to}\``);
    });
  }

  it("172-AC3 does not rename a name the tool knows itself", async () => {
    const both = { id: pathId, workflowId: pathId.optional() };
    const out = await read("read_workflow_published", both, { id: FULL, workflowId: OTHER });
    expect(out.data).toEqual({ id: FULL, workflowId: OTHER });
    expect(out.notes).toEqual([]);
  });

  it("172-AC3 does not guess between two missing ids", async () => {
    const two = { runId: pathId, batchId: pathId };
    await expect(read("read_run_for_each_progress", two, { id: RUN })).rejects.toThrow(/`runId`.*`batchId`/s);
  });
});

describe("172-AC4 an id that cannot be right is refused with the format and an example", () => {
  it("172-AC4 an id that is neither a UUID nor 8 characters", async () => {
    const asked = read("get_publish_approval", approval, { approvalId: "approval-1" });
    await expect(asked).rejects.toThrow(/`approvalId` must be a UUID/);
    await expect(asked).rejects.toThrow(new RegExp(FULL));
  });

  it("172-AC4 a digest of the wrong length", async () => {
    const asked = read("read_run_value", run, { runId: RUN, digest: DIGEST.slice(0, 31) });
    await expect(asked).rejects.toThrow(/`digest` must be 32 lowercase hexadecimal characters/);
    await expect(asked).rejects.toThrow(new RegExp(DIGEST));
  });

  it("172-AC4 8 characters is not a digest", async () => {
    await expect(read("read_run_value", run, { runId: RUN, digest: "0f1e2d3c" })).rejects.toThrow(/32 lowercase/);
  });

  it("172-AC4 an id of another sort (a step id, the outline root) is not touched", async () => {
    const shape = { runId: pathId, stepId: pathId };
    const out = await read("read_run_step", shape, { runId: RUN, stepId: "run" });
    expect(out.data).toEqual({ runId: RUN, stepId: "run" });
  });

  it("172-AC4 the refused value is shown whole", async () => {
    const long = "x".repeat(60);
    await expect(read("get_publish_approval", approval, { approvalId: long })).rejects.toThrow(long);
  });

  it("172-AC4 an id that is not text", async () => {
    await expect(read("get_publish_approval", approval, { approvalId: 12 })).rejects.toThrow(/must be a UUID/);
  });
});

describe("172-AC5 a missing required parameter is named, with its type and an example", () => {
  it("172-AC5 an id", async () => {
    const asked = read("read_run_for_each_progress", { runId: pathId, batchId: pathId }, { runId: RUN });
    await expect(asked).rejects.toThrow(/Missing required parameter `batchId`/);
    await expect(asked).rejects.toThrow(/string/);
    await expect(asked).rejects.toThrow(/"batchId": "5b0f6f0e-3a43-4d1e-9a7e-0c6a1f6a9c11"/);
  });

  it("172-AC5 every missing one at once, each with a type and an example", async () => {
    const shape = {
      name: z.string(),
      count: z.number().int(),
      mode: z.enum(["draft", "live"]),
      note: z.string().optional(),
    };
    const asked = read("some_tool", shape, {});
    await expect(asked).rejects.toThrow(/`name` \(string\)/);
    await expect(asked).rejects.toThrow(/`count` \(integer\)/);
    await expect(asked).rejects.toThrow(/`mode` \(one of "draft", "live"\)/);
    await expect(asked).rejects.toThrow(/"count": 1/);
    await expect(asked).rejects.not.toThrow(/`note`/);
  });

  it("172-AC5 an id argument that is a plain string still gets a UUID as its example", async () => {
    const asked = read("start_workflow_run", { workflowId: pathId }, {});
    await expect(asked).rejects.toThrow(/`workflowId` \(string, a UUID\)/);
    await expect(asked).rejects.toThrow(new RegExp(`"workflowId": "${FULL}"`));
  });

  it("172-AC5 a UUID field of another name is read from its check", async () => {
    const asked = read("some_tool", { thing: z.string().uuid() }, {});
    await expect(asked).rejects.toThrow(/`thing` \(string, a UUID\)/);
  });

  it("172-AC5 a field of a kind it does not read is named without a type or a made-up example", async () => {
    const shape = {
      any: z.any().refine((v) => v !== undefined),
      either: z.discriminatedUnion("kind", [
        z.object({ kind: z.literal("a") }),
        z.object({ kind: z.literal("b") }),
      ]),
      mixed: z.union([z.string(), z.number()]),
    };
    const asked = read("some_tool", shape, {});
    await expect(asked).rejects.toThrow(/Missing required parameters `any`, `either`, `mixed` for `some_tool`\. Send them too\.$/);
  });

  it("172-AC5 an optional parameter that is left out is fine", async () => {
    const out = await read("some_tool", { note: z.string().optional() }, {});
    expect(out.data).toEqual({});
  });
});
