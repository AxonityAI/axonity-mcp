/**
 * #173 (M4): a lifecycle refusal names the state and the next step, and
 * cancelling a run that is already finished says so.
 *
 * These drive the REAL tools through the REAL client with a stubbed `fetch`, so
 * the method, the path and the body shape are the backend's, not the mock's:
 *   - archive: `POST <basePath>/{id}/archive`; the backend answers 409 with the
 *     envelope `{error, code, retryable, message}`, code `conflict` for a
 *     published item (`archive_ops.published_item_refusal`) and
 *     `reference_conflict` with `affectedEntities: [{id, name}]` for one in use.
 *   - the published state: `GET /workflows/{id}/published` (`entity` family) or
 *     `GET <basePath>/{id}/versions/published` (the others).
 *   - cancel: `POST /api/v1/runs/{id}/cancel`; a finished run is 422
 *     (`RunAlreadyTerminalError`, a `ValidationError`), a missing right is 403;
 *     the run is `GET /api/v1/runs/{id}` with `status`.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it, vi } from "vitest";

import { AxonityClient } from "../src/client.js";
import { ENTITIES, registerAll } from "../src/index.js";

const snapshot = JSON.parse(
  readFileSync(fileURLToPath(new URL("./fixtures/openapi.snapshot.json", import.meta.url)), "utf8"),
) as { paths: Record<string, Record<string, unknown>> };

type Result = { isError?: boolean; content: { text: string }[] };
type Handler = (args: Record<string, unknown>) => Promise<Result>;

const WF = "11111111-1111-4111-8111-111111111111";
const SKILL = "22222222-2222-4222-8222-222222222222";
const RUN = "33333333-3333-4333-8333-333333333333";

interface Reply {
  status: number;
  body?: unknown;
}

/** A backend that answers by `METHOD /path`; any other call is a failure of the test. */
function backend(routes: Record<string, Reply>) {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: { method?: string }) => {
      const key = `${init?.method ?? "GET"} ${new URL(url).pathname}`;
      calls.push(key);
      const reply = routes[key];
      if (!reply) throw new Error(`unexpected call: ${key}`);
      return {
        ok: reply.status < 400,
        status: reply.status,
        text: async () => (reply.body === undefined ? "" : JSON.stringify(reply.body)),
      } as unknown as Response;
    }),
  );
  return calls;
}

function tools() {
  const handlers = new Map<string, Handler>();
  registerAll(
    {
      tool: (name: string, _d: string, _s: unknown, h: Handler) => {
        handlers.set(name, h);
      },
    } as never,
    new AxonityClient({ apiUrl: "https://api.test", token: "axs_secret" }),
  );
  return (name: string) => handlers.get(name)!;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

const PUBLISHED_REFUSAL = {
  error: "conflict",
  code: "conflict",
  retryable: false,
  message: "Workflow 'Intake' is published. Unpublish it first: only a draft can be archived.",
};
const IN_USE_REFUSAL = {
  error: "reference_conflict",
  code: "reference_conflict",
  retryable: false,
  message: 'Cannot archive: agent is directly referenced by published workflow(s): "Intake"',
  affectedEntities: [
    { id: WF, name: "Intake" },
    { id: "44444444-4444-4444-8444-444444444444", name: "Follow-up" },
  ],
};
const PUBLISHED_INFO = { majorVersion: 3, publishedAt: "2026-12-01T10:00:00Z", document: {} };

describe("173-AC2 archiving a published object is refused with its own code and next step", () => {
  it("173-AC2 a published workflow: archive_refused_published, names unpublish_workflow", async () => {
    const calls = backend({
      [`POST /api/v1/workflows/${WF}/archive`]: { status: 409, body: PUBLISHED_REFUSAL },
      [`GET /api/v1/workflows/${WF}/published`]: { status: 200, body: PUBLISHED_INFO },
    });
    const r = await tools()("archive_workflow")({ id: WF });
    expect(r.isError).toBe(true);
    const text = r.content[0].text;
    expect(text).toContain("archive_refused_published");
    expect(text).toContain("published");
    expect(text).toContain("unpublish_workflow");
    expect(text).not.toMatch(/version conflict|read it again/i);
    // The state was read before the code was chosen.
    expect(calls).toEqual([
      `POST /api/v1/workflows/${WF}/archive`,
      `GET /api/v1/workflows/${WF}/published`,
    ]);
  });

  it("173-AC2 a published skill: the code, and a person unpublishes it (no tool does)", async () => {
    backend({
      [`POST /api/v1/skills/${SKILL}/archive`]: { status: 409, body: PUBLISHED_REFUSAL },
      [`GET /api/v1/skills/${SKILL}/versions/published`]: { status: 200, body: PUBLISHED_INFO },
    });
    const r = await tools()("archive_skill")({ id: SKILL });
    const text = r.content[0].text;
    expect(text).toContain("archive_refused_published");
    expect(text).toMatch(/person/i);
    expect(text).not.toContain("unpublish_workflow");
  });

  it("173-AC2 a 409 `conflict` on an item that is NOT published is no 'unpublish' advice", async () => {
    backend({
      [`POST /api/v1/skills/${SKILL}/archive`]: {
        status: 409,
        body: { ...PUBLISHED_REFUSAL, message: "Skill is locked." },
      },
      [`GET /api/v1/skills/${SKILL}/versions/published`]: { status: 404, body: { code: "not_found" } },
    });
    const r = await tools()("archive_skill")({ id: SKILL });
    const text = r.content[0].text;
    expect(text).not.toContain("archive_refused_published");
    expect(text).toContain("Skill is locked.");
    expect(text).not.toMatch(/read it again/i);
  });

  it("173-AC2 an unpublished workflow answers null on the published route: not 'published'", async () => {
    backend({
      [`POST /api/v1/workflows/${WF}/archive`]: { status: 409, body: PUBLISHED_REFUSAL },
      [`GET /api/v1/workflows/${WF}/published`]: { status: 200, body: undefined },
    });
    const r = await tools()("archive_workflow")({ id: WF });
    expect(r.content[0].text).not.toContain("archive_refused_published");
  });

  it("173-AC2 every archivable kind that can be published reads a published route the backend mounts", async () => {
    const kinds = ENTITIES.filter(
      (e) => e.archivable && e.publishable !== false && `${e.basePath}/{entity_id}/archive` in snapshot.paths,
    );
    expect(kinds.length).toBe(15);
    for (const e of kinds) {
      const read: string[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string, init?: { method?: string }) => {
          const path = new URL(url).pathname;
          if (init?.method === "POST") {
            return { ok: false, status: 409, text: async () => JSON.stringify(PUBLISHED_REFUSAL) };
          }
          read.push(path);
          return { ok: true, status: 200, text: async () => JSON.stringify(PUBLISHED_INFO) };
        }),
      );
      const r = await tools()(`archive_${e.singular}`)({ id: "id-1" });
      expect(r.content[0].text, e.singular).toContain("archive_refused_published");
      // The path read, with the id as the schema writes it, is a GET the backend mounts.
      const template = (p: string) =>
        new RegExp(`^${p.replace(/\{[^}]+\}/g, "[^/]+")}$`);
      const mounted = Object.keys(snapshot.paths).filter(
        (p) => "get" in snapshot.paths[p] && template(p).test(read[0]),
      );
      expect(mounted, `${e.singular}: ${read[0]}`).not.toEqual([]);
    }
  });
});

describe("173-AC3 archiving an object that is in use names what uses it", () => {
  it("173-AC3 archive_refused_in_use names the objects, not [object Object]", async () => {
    backend({
      "POST /api/v1/agents/55555555-5555-4555-8555-555555555555/archive": {
        status: 409,
        body: IN_USE_REFUSAL,
      },
    });
    const r = await tools()("archive_agent")({ id: "55555555-5555-4555-8555-555555555555" });
    expect(r.isError).toBe(true);
    const text = r.content[0].text;
    expect(text).toContain("archive_refused_in_use");
    expect(text).toContain("Intake");
    expect(text).toContain("Follow-up");
    expect(text).not.toContain("[object Object]");
    expect(text).not.toMatch(/version conflict/i);
    expect(text).not.toContain("archive_refused_published");
  });
});

describe("173-AC3 the in-use promise is made only where the platform answers reference_conflict", () => {
  // Pinned per kind against the platform (axonity-flow, services): a kind in this
  // set answers 409 `reference_conflict` with `affectedEntities` ({id, name, type});
  // the two others do not (table_database: 409 `conflict`, table_database_service
  // `_guard_no_tables`; measure: 422, measure_service `_refuse_while_named`).
  const REFERENCE_CONFLICT = [
    "workflow",
    "agent",
    "tool",
    "toolbox",
    "output_schema",
    "method",
    "data_table",
    "data_source",
  ];
  const OTHER = ["table_database", "measure"];

  function descriptions() {
    const out = new Map<string, string>();
    registerAll(
      { tool: (name: string, d: string) => void out.set(name, d) } as never,
      new AxonityClient({ apiUrl: "https://api.test", token: "axs_secret" }),
    );
    return out;
  }

  it("173-AC3 the description names archive_refused_in_use exactly for those kinds", () => {
    const d = descriptions();
    const inUse = ENTITIES.filter((e) => e.archivable && e.archiveGuard === "in_use").map(
      (e) => e.singular,
    );
    expect([...inUse].sort()).toEqual([...REFERENCE_CONFLICT, ...OTHER].sort());
    for (const k of REFERENCE_CONFLICT) expect(d.get(`archive_${k}`), k).toContain("archive_refused_in_use");
    for (const k of OTHER) expect(d.get(`archive_${k}`), k).not.toContain("archive_refused_in_use");
  });

  it("173-AC3 a database still holding tables: the platform's 409 conflict, not the in-use code", async () => {
    const DB = "66666666-6666-4666-8666-666666666666";
    const calls = backend({
      [`POST /api/v1/table-databases/${DB}/archive`]: {
        status: 409,
        body: {
          error: "conflict",
          code: "conflict",
          retryable: false,
          message: "This database still holds 2 tables. Move the tables to another database first; the tables stay.",
        },
      },
      [`GET /api/v1/table-databases/${DB}/versions/published`]: { status: 200 },
    });
    const r = await tools()("archive_table_database")({ id: DB });
    const text = r.content[0].text;
    expect(r.isError).toBe(true);
    expect(text).toContain("This database still holds 2 tables");
    expect(text).not.toContain("archive_refused_in_use");
    expect(text).not.toContain("archive_refused_published");
    expect(calls).toHaveLength(2);
  });

  it("173-AC3 a measure that is on a dashboard: the platform's 422, not the in-use code", async () => {
    const M = "77777777-7777-4777-8777-777777777777";
    backend({
      [`POST /api/v1/measures/${M}/archive`]: {
        status: 422,
        body: {
          error: "validation_error",
          code: "validation_error",
          retryable: false,
          message: "`Revenue` cannot be archived: it is on 1 dashboard — Sales. Change the tiles first, or they would show nothing.",
        },
      },
    });
    const r = await tools()("archive_measure")({ id: M });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toContain("it is on 1 dashboard");
    expect(r.content[0].text).not.toContain("archive_refused_in_use");
  });
});

describe("173-AC4 a real version conflict stays as it is; a refusal is never one", () => {
  it("173-AC4 a 409 with code version_conflict on an archive keeps the re-read advice", async () => {
    backend({
      [`POST /api/v1/workflows/${WF}/archive`]: {
        status: 409,
        body: {
          error: "version_conflict",
          code: "version_conflict",
          retryable: true,
          message: "Version mismatch",
          currentVersion: 4,
          expectedVersion: 3,
        },
      },
    });
    const r = await tools()("archive_workflow")({ id: WF });
    expect(r.content[0].text).toMatch(/Version conflict/);
    expect(r.content[0].text).toMatch(/Read it again/);
    expect(r.content[0].text).not.toContain("archive_refused");
  });

  it("173-AC4 a refusal is never reported as a version conflict", async () => {
    for (const [body, published] of [
      [PUBLISHED_REFUSAL, PUBLISHED_INFO],
      [PUBLISHED_REFUSAL, undefined],
      [IN_USE_REFUSAL, undefined],
    ] as const) {
      backend({
        [`POST /api/v1/workflows/${WF}/archive`]: { status: 409, body },
        [`GET /api/v1/workflows/${WF}/published`]: { status: 200, body: published },
      });
      const r = await tools()("archive_workflow")({ id: WF });
      expect(r.content[0].text).not.toMatch(/Version conflict|Read it again/);
    }
  });
});

describe("173-AC1 cancelling a run that is already finished says so", () => {
  const FINISHED = { status: 422, body: { error: "validation_error", code: "validation_error", retryable: false, message: "Run is already 'completed', cannot cancel" } };

  for (const status of ["completed", "failed", "cancelled", "expired"]) {
    it(`173-AC1 a run that is ${status}: a normal answer with runId, status and read_run`, async () => {
      const calls = backend({
        [`POST /api/v1/runs/${RUN}/cancel`]: FINISHED,
        [`GET /api/v1/runs/${RUN}`]: { status: 200, body: { id: RUN, status, workflowId: WF } },
      });
      const r = await tools()("cancel_run")({ runId: RUN });
      expect(r.isError).toBeUndefined();
      const answer = JSON.parse(r.content[0].text) as Record<string, unknown>;
      expect(answer).toMatchObject({ runId: RUN, status, alreadyFinished: true, changed: false });
      expect(String(answer.next)).toContain("read_run");
      // Nothing was changed: the only write is the refused cancel itself.
      expect(calls.filter((c) => c.startsWith("POST"))).toEqual([`POST /api/v1/runs/${RUN}/cancel`]);
    });
  }

  it("173-AC1 a cancel the platform accepts is forwarded as it answers", async () => {
    const run = { id: RUN, status: "running", cancelRequestedAt: "2026-12-16T09:00:00Z" };
    backend({ [`POST /api/v1/runs/${RUN}/cancel`]: { status: 200, body: run } });
    const r = await tools()("cancel_run")({ runId: RUN });
    expect(JSON.parse(r.content[0].text)).toEqual(run);
  });
});

describe("173-AC5 a run that still runs, or a caller without the right, is not 'already finished'", () => {
  it("173-AC5 403 from the backend stays the backend's refusal and nothing is read", async () => {
    const calls = backend({
      [`POST /api/v1/runs/${RUN}/cancel`]: {
        status: 403,
        body: { error: "forbidden", code: "forbidden", retryable: false, message: "Only an administrator or the creator may cancel a run" },
      },
    });
    const r = await tools()("cancel_run")({ runId: RUN });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toMatch(/Forbidden \(403\)/);
    expect(r.content[0].text).not.toMatch(/already/i);
    expect(calls).toEqual([`POST /api/v1/runs/${RUN}/cancel`]);
  });

  it("173-AC5 a 422 for a run that has not finished stays the original error", async () => {
    backend({
      [`POST /api/v1/runs/${RUN}/cancel`]: {
        status: 422,
        body: { error: "validation_error", code: "validation_error", retryable: false, message: "Something else is wrong" },
      },
      [`GET /api/v1/runs/${RUN}`]: { status: 200, body: { id: RUN, status: "running" } },
    });
    const r = await tools()("cancel_run")({ runId: RUN });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toContain("Something else is wrong");
    expect(r.content[0].text).not.toMatch(/already finished/i);
  });

  it("173-AC5 when the state cannot be read, the original error stays", async () => {
    backend({
      [`POST /api/v1/runs/${RUN}/cancel`]: {
        status: 422,
        body: { error: "validation_error", code: "validation_error", retryable: false, message: "Run is already 'completed', cannot cancel" },
      },
      [`GET /api/v1/runs/${RUN}`]: { status: 404, body: { code: "not_found", message: "no" } },
    });
    const r = await tools()("cancel_run")({ runId: RUN });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toContain("cannot cancel");
  });
});
