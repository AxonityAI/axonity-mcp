import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it, vi } from "vitest";

import type { AxonityClient } from "../src/client.js";
import { PROBE_ARGS as ARGS } from "../src/contract.js";
import { registerAll } from "../src/index.js";
import { WRITE_METHODS, forbids } from "./denyList.js";

/**
 * Security guard: no registered tool may target a deny-listed route family.
 *
 * The connector must never publish directly, decide an approval, write secrets,
 * mint tokens, or reach the deploy/config surface — those are human-gated or
 * out of scope by design. This drives the REAL registration (`registerAll`) with
 * a recording client, invokes every handler with permissive args, and asserts
 * none of the calls that reach the client match a forbidden pattern. A new tool
 * that crosses the line fails the build.
 *
 * Most entries are method-blind: a path this connector must not touch, it must
 * not touch with any verb. Secrets are the exception, and the reason the guard
 * records a METHOD at all — reading the catalogue is safe by construction (no
 * secrets route returns a value) and is how an agent finds the id a connector's
 * `authConfig.secretId` points at, while writing secret material stays a human
 * act. Blocking the reads too was over-broad, not safe: it is what left an agent
 * asking a human to copy an id out of the UI.
 */

interface Recorded {
  method: string;
  path: string;
}

function recordingClient(calls: Recorded[]) {
  const rec = (method: string) =>
    vi.fn(async (path: string) => {
      calls.push({ method, path });
      return { ok: true };
    });
  return { get: rec("GET"), post: rec("POST"), put: rec("PUT"), patch: rec("PATCH"), del: rec("DELETE") };
}

describe("registered surface stays inside its authority boundary", () => {
  it("records every non-MCP route brought in with the A5 contract refresh", () => {
    const excluded = [
      "GET /api/v1/apps",
      "GET /api/v1/app-surface/conversations",
      "POST /api/v1/app-surface/conversations",
      "GET /api/v1/app-surface/conversations/c1",
      "POST /api/v1/app-surface/conversations/c1/end",
      "POST /api/v1/app-surface/conversations/c1/messages",
      "POST /api/v1/app-surface/module-operations/measures.query",
      "GET /api/v1/app-surface/runs/r1",
      "POST /api/v1/app-surface/runs/r1/steps/s1/answer",
      "GET /api/v1/app-surface/settings",
      "GET /api/v1/app-surface/tables/orders/rows",
      "POST /api/v1/app-surface/tables/orders/rows",
      "PATCH /api/v1/app-surface/tables/orders/rows/r1",
      "DELETE /api/v1/app-surface/tables/orders/rows/r1",
      "GET /api/v1/app-surface/workflows/intake/runs",
      "POST /api/v1/app-surface/workflows/intake/runs",
      "POST /api/v1/app-surface/workflows/intake/files",
      "GET /api/v1/mail/routes",
      "GET /api/v1/table-databases/d1/schema",
      "POST /api/v1/table-relationships/r1/verify",
      "GET /api/v1/data-tables/d1/rows/export",
      "POST /api/v1/data-tables/d1/rows/import/preview",
      "POST /api/v1/data-tables/d1/rows/import",
    ];
    for (const operation of excluded) {
      const [method, path] = operation.split(" ");
      expect(forbids(method, path), operation).toBe(true);
    }
    // B153's token-safe routes remain deliberately reachable.
    expect(forbids("GET", "/api/v1/apps/status")).toBe(false);
    expect(forbids("POST", "/api/v1/apps/manifest/validate")).toBe(false);
  });

  it("records the module operations that require a person at a screen", () => {
    // Switching a module ON is asked for with `request_module_enable`; Flow
    // answers a token with a request a person approves.
    expect(forbids("PUT", "/api/v1/modules/m-1/enabled")).toBe(false);
    for (const operation of [
      "POST /api/v1/modules/m-1/deletion",
      "GET /api/v1/modules/m-1/deletion-preflight",
      "GET /api/v1/modules/m-1/versions",
    ]) {
      const [method, path] = operation.split(" ");
      expect(forbids(method, path), operation).toBe(true);
    }

    // Workspace module settings are token-safe authoring data, not the
    // human-operated lifecycle screen the remaining routes above belong to.
    expect(forbids("GET", "/api/v1/modules/m-1/settings")).toBe(false);
  });

  it("records the Insights source inspection and live-read routes outside the MCP surface", () => {
    for (const operation of [
      "GET /api/v1/data-sources/source-1/catalogue",
      "GET /api/v1/data-tables/table-1/live-rows",
    ]) {
      const [method, path] = operation.split(" ");
      expect(forbids(method, path), operation).toBe(true);
    }
  });

  it("no tool targets a deny-listed route family", async () => {
    const calls: Recorded[] = [];
    const client = recordingClient(calls);
    const handlers = new Map<string, (a: Record<string, unknown>) => Promise<unknown>>();
    const server = {
      tool: (name: string, _d: string, _s: unknown, h: (a: never) => Promise<unknown>) =>
        handlers.set(name, h as (a: Record<string, unknown>) => Promise<unknown>),
    };

    registerAll(server as never, client as unknown as AxonityClient);
    expect(handlers.size).toBeGreaterThan(100); // the full surface registered

    for (const handler of handlers.values()) {
      try {
        await handler(ARGS);
      } catch {
        /* arg-shape mismatch is fine — we only care about paths that DID fire */
      }
    }

    const violations = calls.filter((c) => forbids(c.method, c.path));
    expect(violations, JSON.stringify(violations, null, 2)).toHaveLength(0);
  });

  it("the guard actually catches a forbidden path (poison check)", () => {
    expect(forbids("POST", "/api/v1/tools/execute-connector")).toBe(true);
    // A stored connector's own execute route — allowed.
    expect(forbids("POST", "/api/v1/tools/abc/execute-connector")).toBe(false);
    // request_publish_* creates an approval — allowed.
    expect(forbids("POST", "/api/v1/publish-approvals")).toBe(false);

    // A release: proposing one is ours, deciding it is not. Both spellings are
    // planted here because the single-segment rule above silently misses the
    // release paths, and a boundary rule nobody has seen bite is not a rule.
    expect(forbids("POST", "/api/v1/publish-approvals/release")).toBe(false);
    expect(forbids("GET", "/api/v1/publish-approvals/release/r-1")).toBe(false);
    expect(forbids("POST", "/api/v1/publish-approvals/release/r-1/approve")).toBe(true);
    expect(forbids("POST", "/api/v1/publish-approvals/release/r-1/reject")).toBe(true);
  });

  it("a run can be answered but not decided or restarted (poison check)", () => {
    // Unparking a run by giving it the input it asked for is ours.
    expect(forbids("POST", "/api/v1/runs/r-1/steps/s-1/answer")).toBe(false);
    expect(forbids("POST", "/api/v1/runs/r-1/message")).toBe(false);
    // Deciding a plan a human was asked to review is not.
    expect(forbids("POST", "/api/v1/runs/r-1/steps/s-1/plan-approval")).toBe(true);
    // Neither is re-dispatching a run — `require_admin`, and a service token is
    // always role="member".
    expect(forbids("POST", "/api/v1/runs/r-1/restart")).toBe(true);
    // The restart rule must not swallow the RESTORE routes it looks like.
    expect(forbids("POST", "/api/v1/workflows/w-1/restore")).toBe(false);
    expect(forbids("POST", "/api/v1/skills/s-1/versions/v-1/restore-deleted")).toBe(
      false,
    );
  });

  /**
   * Four run routes that need no judgement — only writing down. Each was an
   * omission until now, which reads identically to "we have not got to it yet"
   * and sends the next reader to rediscover a 403 or an empty list.
   */
  it("the run routes that CANNOT be ours are recorded, not merely absent", () => {
    // Admin-gated on the backend; a service token is always role="member".
    expect(forbids("POST", "/api/v1/runs/bulk/stop")).toBe(true);
    expect(forbids("GET", "/api/v1/runs/storage")).toBe(true);
    // The member path to stopping a run is not missing — it is cancel_run.
    expect(forbids("POST", "/api/v1/runs/r-1/cancel")).toBe(false);

    // Authenticated by an email/WhatsApp adapter's own credential plus the
    // reply secret from the outbound message — not a service-token caller.
    expect(forbids("POST", "/api/v1/runs/r-1/channel-reply")).toBe(true);
    // Supplying a turn from HERE is a different act, and stays ours.
    expect(forbids("POST", "/api/v1/runs/r-1/message")).toBe(false);

    // A retired placeholder that always answers `[]`.
    expect(forbids("GET", "/api/v1/runs/r-1/workflow-memory")).toBe(true);
    // Session memory is real and readable — the rule must not swallow it.
    expect(forbids("GET", "/api/v1/runs/r-1/session-memory")).toBe(false);
    expect(forbids("GET", "/api/v1/runs/r-1/session-memory/f-1")).toBe(false);
  });

  /**
   * The #59 rules, each with the near-miss it must NOT swallow. Three of these
   * split a family by METHOD rather than by path, which is the shape most
   * likely to go quietly wrong: a rule that widens from "writes" to "the whole
   * family" takes working tools with it and nothing else would notice, because
   * the operation stays *decided* either way.
   */
  it("the #59 boundaries cut where they are meant to (poison check)", () => {
    // Templates: readable, not creatable (create is admin-only).
    expect(forbids("GET", "/api/v1/templates")).toBe(false);
    expect(forbids("GET", "/api/v1/templates/t-1")).toBe(false);
    expect(forbids("GET", "/api/v1/workflow-templates")).toBe(false);
    expect(forbids("POST", "/api/v1/templates")).toBe(true);
    // Instantiating a COMPANY from a template is a company write, not a
    // template write — it must stay on the allowed side.
    expect(forbids("POST", "/api/v1/company/from-template")).toBe(false);

    // Tenant settings: read the effective values, never write them.
    expect(forbids("GET", "/api/v1/tenant-settings/model-tier-map")).toBe(false);
    expect(forbids("GET", "/api/v1/tenant-settings/concurrency-status")).toBe(false);
    expect(forbids("PATCH", "/api/v1/tenant-settings/model-tier-map")).toBe(true);
    // And the whole-tenant bundle stays shut in both directions.
    expect(forbids("GET", "/api/v1/tenant/export")).toBe(true);
    expect(forbids("POST", "/api/v1/tenant/import")).toBe(true);

    // The task queue is readable and unactionable.
    expect(forbids("GET", "/api/v1/task-queue")).toBe(false);
    expect(forbids("GET", "/api/v1/task-queue/t-1")).toBe(false);
    expect(forbids("GET", "/api/v1/task-queue/export")).toBe(false);
    expect(forbids("POST", "/api/v1/task-queue/purge")).toBe(true);
    expect(forbids("POST", "/api/v1/task-queue/t-1/replay")).toBe(true);
    // The queues screen's own reads are a different family and stay open.
    expect(forbids("GET", "/api/v1/queues/overview")).toBe(false);
    expect(forbids("GET", "/api/v1/queues/runs")).toBe(false);

    // Someone's notifications are theirs, in both directions.
    expect(forbids("GET", "/api/v1/notifications")).toBe(true);
    expect(forbids("POST", "/api/v1/notifications/n-1/read")).toBe(true);

    // Firing a webhook by its token is out; the trigger ROWS stay ours, and the
    // rule is anchored so the three trigger families are not caught by it.
    expect(forbids("POST", "/api/v1/triggers/tok-1")).toBe(true);
    // The header form of the same door (axonity-flow#2379, `POST /triggers`):
    // the secret travels in `X-Axonity-Webhook-Token`, so it is excluded for the
    // same reason, and the table says "no authentication of its own".
    expect(forbids("POST", "/api/v1/triggers")).toBe(true);
    expect(forbids("GET", "/api/v1/workflows/w-1/webhook-triggers")).toBe(false);
    expect(forbids("POST", "/api/v1/webhook-triggers/wh-1/rotate")).toBe(false);
    expect(forbids("PATCH", "/api/v1/conditional-triggers/ct-1")).toBe(false);
    expect(forbids("POST", "/api/v1/cron-schedules/cs-1/run-now")).toBe(false);

    // The Builder chat surface, and the run tools that must survive beside it.
    // The conversation list and start are open: they serve the Dashboard
    // Analyst's chats (list_conversations, start_conversation). The Builder
    // chat's files and attachments stay closed.
    expect(forbids("GET", "/api/v1/conversations")).toBe(false);
    expect(forbids("POST", "/api/v1/conversations")).toBe(false);
    expect(forbids("GET", "/api/v1/conversation-attachments")).toBe(true);
    expect(forbids("POST", "/api/v1/conversation-attachments")).toBe(true);
    expect(forbids("GET", "/api/v1/folders/f-1/files")).toBe(true);
    expect(forbids("POST", "/api/v1/runs/r-1/end-conversation")).toBe(true);
    expect(forbids("POST", "/api/v1/runs/r-1/message")).toBe(false);
    expect(forbids("GET", "/api/v1/runs/r-1/session-memory/f-1")).toBe(false);

    // Scheduler plumbing is closed; reading why a run is parked is not.
    expect(forbids("POST", "/api/v1/admin/wake-tasks")).toBe(true);
    expect(forbids("GET", "/api/v1/runs/r-1/waiting-on")).toBe(false);
  });

  it("secrets are readable and unwritable, by method", () => {
    expect(forbids("GET", "/api/v1/secrets")).toBe(false);
    expect(forbids("GET", "/api/v1/secrets/abc")).toBe(false);

    for (const method of WRITE_METHODS) {
      expect(forbids(method, "/api/v1/secrets"), method).toBe(true);
      expect(forbids(method, "/api/v1/secrets/abc"), method).toBe(true);
    }

    // The deploy-time secret surface stays closed to reads as well.
    expect(forbids("GET", "/api/v1/config/secrets")).toBe(true);
  });
  it("every write named publish, release or go-live in the snapshot is forbidden, however spelled (poison check)", () => {
    // `/publish` and `/unpublish` were the only spellings once. axonity-flow#2382
    // added `POST /agents/{id}/publish-release`, which publishes an agent with
    // its parts at once and no approval row, and the single rule above did not
    // see it. Derived from the pinned snapshot, so a new spelling of publish,
    // release or go-live (case, `-`, `_`, run together) turns the build red
    // here. A synonym (`deploy`, `make-live`) is NOT caught by this check: the
    // deny list's own rules have to hold those.
    const snapshot = pinnedSnapshot();
    expect(publishingWrites(snapshot)).toContain("POST /api/v1/agents/{agent_id}/publish-release");
    expect(uncoveredPublishing(snapshot), "a publish route the deny list does not cover").toEqual([]);
    // Reading what a publish WOULD do is not publishing.
    expect(forbids("GET", "/api/v1/agents/a-1/publish-overview")).toBe(false);
  });

  it.each([
    "publish_release",
    "publishrelease",
    "PublishRelease",
    "force-publish",
    "go-live",
    "release",
  ])("a write route spelled %s, planted in a copy of the snapshot, is caught", (spelling) => {
    const copy = pinnedSnapshot();
    const path = `/api/v1/agents/{agent_id}/${spelling}`;
    copy.paths[path] = { post: { operationId: "planted_operation" } };
    expect(uncoveredPublishing(copy)).toEqual([`POST ${path}`]);
  });

  it.each(["{agent_id}:publish", "{agent_id}publish"])(
    "a segment that carries a parameter, %s, is read past the parameter",
    (segment) => {
      const copy = pinnedSnapshot();
      const path = `/api/v1/agents/${segment}`;
      copy.paths[path] = { post: { operationId: "planted_operation" } };
      expect(uncoveredPublishing(copy)).toEqual([`POST ${path}`]);
    },
  );

  it("a write whose operationId says it goes live, under any path, is caught", () => {
    const copy = pinnedSnapshot();
    copy.paths["/api/v1/agents/{agent_id}/ship"] = { post: { operationId: "goLive_agent" } };
    expect(uncoveredPublishing(copy)).toEqual(["POST /api/v1/agents/{agent_id}/ship"]);
  });

  it("every route said not to publish is caught, allowed, and still in the snapshot", () => {
    // Exact both ways: an entry may only hold a route the check catches and
    // the deny list allows, or it would hide a decision already made.
    const caught = new Set(publishingWrites(pinnedSnapshot()));
    const stale = Object.keys(NOT_PUBLISHING).filter(
      (op) => !caught.has(op) || forbidsOperation(op),
    );
    expect(stale, "take these off NOT_PUBLISHING").toEqual([]);
  });
});

/** The pinned snapshot, parsed afresh: a caller may plant routes in its copy. */
function pinnedSnapshot(): Snapshot {
  return JSON.parse(
    readFileSync(
      fileURLToPath(new URL("./fixtures/openapi.snapshot.json", import.meta.url)),
      "utf8",
    ),
  ) as Snapshot;
}

interface Snapshot {
  paths: Record<string, Record<string, { operationId?: string }>>;
}

/**
 * Spelled any way: lowercase, letters only — the way axonity-flow matches
 * `secretId`. So `publish_release`, `PublishRelease` and `publish-release` are
 * one word, and so are `go-live` and `golive`.
 */
const letters = (name: string) => name.toLowerCase().replace(/[^a-z]/g, "");

/** Does a normalised name say it publishes? */
const saysPublish = (name: string) => name.includes("publish") || name.includes("release");

/**
 * Every write operation of `snapshot` whose name says it publishes: a path
 * segment (with any `{parameter}` cut out) that contains `publish` or `release` or is
 * `golive`, or an operationId that contains any of the three. Wider on
 * purpose: a route caught here that does NOT publish is named in
 * NOT_PUBLISHING with its reason, never filtered out by the pattern.
 */
function publishingWrites(snapshot: Snapshot): string[] {
  return Object.entries(snapshot.paths).flatMap(([path, ops]) =>
    Object.entries(ops)
      .filter(([m]) => WRITE_METHODS.includes(m.toUpperCase()))
      .filter(([, op]) => {
        // A `{parameter}` is cut out, not the segment it sits in: what is left
        // of `{agent_id}:publish` is still a word to read.
        const segments = path
          .split("/")
          .map((seg) => letters(seg.replace(/\{[^}]*\}/g, "")))
          .filter((seg) => seg !== "");
        const operationId = letters(op.operationId ?? "");
        return (
          segments.some((seg) => saysPublish(seg) || seg === "golive") ||
          saysPublish(operationId) ||
          operationId.includes("golive")
        );
      })
      .map(([m]) => `${m.toUpperCase()} ${path}`),
  );
}

/**
 * Writes whose name says publish or release and that do NOT make anything
 * live, each with the reason. Exact both ways (see the test): a route that
 * leaves the snapshot, or that the deny list starts to forbid, must leave too.
 */
const NOT_PUBLISHING: Record<string, string> = {
  "POST /api/v1/publish-approvals":
    "request_publish_* — creates ONE pending approval a human decides; publishes nothing",
  "POST /api/v1/publish-approvals/bulk":
    "request_publish_bulk — asking in bulk is still asking; deciding in bulk is forbidden",
  "POST /api/v1/publish-approvals/release":
    "request_publish_release — proposes a release; approving it is forbidden above",
  "POST /api/v1/workflows/{workflow_id}/unpublish":
    "unpublish_workflow — for a token it creates ONE request a person approves " +
    "(axonity-flow#2626, action_approvals); nothing goes live, and nothing stops until approved",
};

/** The publishing writes the deny list does not forbid. */
function uncoveredPublishing(snapshot: Snapshot): string[] {
  return publishingWrites(snapshot).filter(
    (op) => !forbidsOperation(op) && !(op in NOT_PUBLISHING),
  );
}

function forbidsOperation(op: string): boolean {
  const space = op.indexOf(" ");
  return forbids(op.slice(0, space), op.slice(space + 1));
}
