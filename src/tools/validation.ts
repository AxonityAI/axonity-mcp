/**
 * Validation and inspection verbs — check work before requesting publish.
 *
 * None of the four saves anything: they return a verdict and leave stored
 * state as it is. That makes them safe to call as often as the agent likes,
 * and they are the cheapest way to close the authoring loop (draft → validate
 * → fix → request_publish). validate_workflow reads the tenant's catalog to
 * judge a workflow; see its description for which token each route takes.
 */

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import type { AxonityClient } from "../client.js";
import { guard, jsonResult } from "./result.js";
import {
  READ_THE_STATUS_BULK,
  READ_THE_STATUS_RELEASE,
  refuseWhileObjectsWarn,
  refuseWhileReleaseMembersWarn,
  refuseWhileWorkflowWarns,
} from "./warningGate.js";
import { pathId, seg } from "../ids.js";
import { NOTICES_NOTE, namesOfBulk, namesOfRelease, withTestNameNotices } from "./testNames.js";

export function registerValidationTools(
  server: McpServer,
  client: AxonityClient,
): void {
  server.tool(
    "validate_workflow",
    "Check a workflow for problems. Returns `launchable`, `catalogChecked`, and an " +
      "`issues` list (each with code, message, severity, stepIds, edgeIds). " +
      "\n\nPass EXACTLY ONE of workflowId or document — they answer different " +
      "questions:" +
      "\n- workflowId → validates the workflow as SAVED against this tenant's " +
      "catalog, including the checks about this workflow's own wiring (its " +
      "triggers and the knowledge attached to it). This is the real 'can this " +
      "run?'." +
      "\n- document → validates the document you pass, as it stands, against " +
      "the SAME catalog: whether the agents and tools its steps reference exist " +
      "and are published, and whether the methods exist (a method that is only a draft passes: " +
      "the runtime reads only the published version, so publish it before the workflow runs). It saves nothing. " +
      "Without the workflow's id the checks about one workflow's own " +
      "wiring — its triggers and the knowledge attached to it — are skipped, so " +
      "for a workflow that exists, validate it by workflowId once it is saved. " +
      "Use it for a draft you have not saved, or for fast feedback while editing." +
      "\n\nBoth answer `catalogChecked`. `catalogChecked: false` means the " +
      "catalog could not be built on this deploy and only the structure was " +
      "judged: `launchable` then means 'structurally sound', NOT 'this will " +
      "run'. A green verdict is what a reader remembers, so check `catalogChecked` " +
      "before telling anyone a workflow is ready. Call this after " +
      "apply_workflow_mutations and before request_publish_workflow.",
    {
      workflowId: pathId
        .optional()
        .describe(
          "Validate this STORED workflow against the tenant catalog. Omit if you " +
            "are passing a document.",
        ),
      document: z
        .record(z.unknown())
        .optional()
        .describe(
          "Validate this document as it stands (as returned by read_workflow), " +
            "against the tenant catalog; nothing is saved. " +
            "Omit if you are passing a workflowId.",
        ),
    },
    async ({ workflowId, document }) =>
      guard(async () => {
        // Refuse the ambiguous call rather than silently preferring one: the two
        // routes answer different questions, and guessing would hand back a
        // verdict for something the caller did not ask about.
        if ((workflowId === undefined) === (document === undefined)) {
          throw new Error(
            "Pass exactly one of workflowId or document. workflowId validates the " +
              "saved workflow against the tenant catalog (the 'can this run?' " +
              "answer); document validates the document you pass against the same " +
              "catalog, without the checks about that workflow's own wiring.",
          );
        }

        return jsonResult(
          workflowId === undefined
            ? await client.post("/api/v1/workflows/validate", { document })
            : await client.post(`/api/v1/workflows/${seg(workflowId)}/validate`),
        );
      }),
  );

  server.tool(
    "analyze_workflow_reachable_outputs",
    "List the outputs a given step can read — i.e. what upstream steps make " +
      "available to it. Use it to bind a step's inputs to real upstream outputs " +
      "instead of guessing field names. Stateless.",
    {
      document: z.record(z.unknown()).describe("The workflow document."),
      stepId: pathId.describe("The step whose reachable inputs you want."),
    },
    async ({ document, stepId }) =>
      guard(async () =>
        jsonResult(
          await client.post("/api/v1/workflows/reachable-outputs", { document, stepId }),
        ),
      ),
  );

  server.tool(
    "validate_tool_code",
    "Check Python tool code for syntax errors and banned patterns before " +
      "saving it on a tool. Returns `valid` plus `errors` (line, column, " +
      "message, severity, functionName). Stateless.",
    {
      imports: z
        .string()
        .optional()
        .describe("The import block, as one string. Defaults to empty."),
      functions: z
        .array(
          z.object({
            name: z.string().describe("Function name."),
            code: z.string().describe("Full function source."),
          }),
        )
        .describe("The functions to check (max 20)."),
      classes: z
        .array(
          z.object({
            name: z.string().describe("Class name."),
            code: z.string().describe("Full class source."),
          }),
        )
        .optional()
        .describe("Optional classes to check (max 20)."),
    },
    async ({ imports, functions, classes }) =>
      guard(async () =>
        jsonResult(
          await client.post("/api/v1/tools/validate-code", {
            imports: imports ?? "",
            functions,
            ...(classes ? { classes } : {}),
          }),
        ),
      ),
  );

  server.tool(
    "format_tool_code",
    "Format Python tool code with Black and return the formatted source. " +
      "Stateless — it does not save anything.",
    { code: z.string().describe("The Python source to format.") },
    async ({ code }) =>
      guard(async () =>
        jsonResult(await client.post("/api/v1/tools/format-code", { code })),
      ),
  );
}

/**
 * What a request says about itself, and whose requests a list shows (agent-first
 * R4, axonity-flow `af-r4-navigatie`). Shared fields use one text; version
 * freshness follows the read: release lists use the saved verdict.
 *
 * Every sentence is held to the backend. Sources, in axonity-flow `backend/src`:
 *  - `mine` / `all`, the 403, a service token's own: `domain/approval_visibility.py`
 *    (`own_requests`, `visible_requests`, `ALL_IS_FOR_ADMINISTRATORS`) and the
 *    route's `view` description (`routes/publish_approvals.py`, `_VIEW`);
 *    a service token is `role="member"` (`auth/dependencies.py`,
 *    `_resolve_service_token`); the platform is changing that so a token follows
 *    the role of its creator (feat/token-follows-creator-role);
 *  - `origin`: `domain/approval_visibility.py:origin_of`;
 *  - `requestedByName`: `services/publish_approval_service.py:_requester_names`
 *    (a person's name, an agent's name; a service token and a deleted agent
 *    have none);
 *  - `canDecide`: `_why_not_approve` -> `domain/approval_authority.py:may_decide`
 *    (a token never decides, an administrator's included);
 *  - `canReject`: `domain/approval_authority.py:may_decide`; approval-only
 *    clearance and credential-routing checks do not prevent rejection;
 *  - `status`: both services require pending status for a new decision;
 *  - `version`: `services/entity_publish_gateway.py:describe` (`publishes_version`,
 *    with `get_max_major_version` fallback for named-major publishing kinds),
 *    `services/publish_approval_service.py:_version_named` and, for a release,
 *    `domain/approval_version.py:release_version`;
 *    `ReleaseApprovalService._to_summary` uses the saved verdict dated by
 *    `readinessAsOf`, while `_to_item` recomputes a pending release.
 * `test/approvalsSeenPerPerson.test.ts` holds the names and enum values to the
 * pinned OpenAPI snapshot.
 */
const WHOSE_REQUESTS =
  "\n\nWHOSE REQUESTS YOU SEE: `view` is `mine` unless you ask for `all`. `mine` " +
  "is the requests you sent yourself, so every row of `mine` " +
  "has `origin: mcp`. `all` is every request of the workspace, whatever it came through.";

const WHAT_A_REQUEST_SAYS =
  "\n\nEACH REQUEST SAYS WHERE IT CAME FROM AND WHAT CAN BE DONE WITH IT: " +
  "`origin` is `mcp` (sent by a connector), `agent` (proposed by an internal " +
  "agent) or `screen` (requested at a screen). `requestedByName` is the person " +
  "who asked, or the agent's name when `origin` is `agent`; it is null when no " +
  "person asked and for an agent that has since been deleted. `canDecide` is " +
  "true when this request can be approved here; `canReject` is true when it " +
  "can be rejected here. These are separate: approval can be blocked by clearance or credential-routing " +
  "checks while rejection remains allowed. To make a new decision, `status` must be `pending`; " +
  "neither flag is a pending-status check or a guarantee of publication. " +
  "Approving and rejecting happen in Axonity. ";

const CURRENT_REQUEST_VERSION =
  "`version` is, for a request still pending, the version approving it " +
  "publishes as of now. For a single-entity request whose kind publishes a " +
  "named major version (such as a skill), a missing working draft falls back to " +
  "the newest named major version. It is null when no publish-target version " +
  "is named, as for a method (its approval names none). For a decided request, " +
  "it is the version it recorded (a workflow, agent or tool records none). " +
  "On a release it is the version of the " +
  "release's own workflow, and only when approving the release publishes that " +
  "workflow.";

const SAVED_RELEASE_VERSION =
  "`version` comes from the saved verdict as of `readinessAsOf`, not from the " +
  "current draft. It is the release's own workflow version recorded there, " +
  "or null when that verdict names none. Read get_publish_release for the " +
  "current version of a pending release.";

const ONLY_YOUR_OWN_OR_ADMIN =
  "\n\nSomeone else's request is a 404, as is an id that does not exist.";

/**
 * `view` of the two approval lists. The values are the route's; there is no
 * default here on purpose: the backend defaults to `mine`, once, and a second
 * default in this file would be a copy that can part from it.
 */
const VIEW = z
  .enum(["mine", "all"])
  .optional()
  .describe(
    "`mine` (the backend's default): the requests you sent yourself. " +
      "`all`: every request of the workspace.",
  );

/**
 * The filters of the publish queue (axonity-flow #2608, `routes/publish_approvals.py`
 * `list_approvals` and `summarize_approvals`; `domain/approval_filter.py`). The
 * list and its summary take the same four, so both tools share one shape. The
 * enum values are the route's: `origin` is `ApprovalOrigin`, `entityType` is
 * `ApprovalEntityType` (`schemas/publish_approval.py`);
 * `test/approvalsPaging.test.ts` holds them to the pinned OpenAPI snapshot.
 */
const QUEUE_FILTERS = {
  status: z
    .enum(["pending", "approved", "rejected"])
    .optional()
    .describe("Filter by status. Omit for all."),
  origin: z
    .enum(["mcp", "agent", "screen"])
    .optional()
    .describe(
      "Where the requests came from: `mcp` (a connector), `agent` (an internal " +
        "agent) or `screen`. Omit for all.",
    ),
  entityType: z
    .enum([
      "method",
      "workflow",
      "agent",
      "tool",
      "skill",
      "policy",
      "reference_doc",
      "prompt_snippet",
      "output_schema",
      "data_table",
      "application",
      "table_database",
      "toolbox",
      "measure",
      "query",
      "data_source",
      "company",
    ])
    .optional()
    .describe("Only requests that would publish this kind of thing. Omit for all."),
  agentId: z
    .string()
    .uuid()
    .optional()
    .describe("Only what this internal agent proposed (its id). Omit for all."),
};

export function registerApprovalTools(
  server: McpServer,
  client: AxonityClient,
): void {
  server.tool(
    "list_publish_approvals",
    "List the publish approvals you may see, with their status — how you find out " +
      "whether a request_publish_* was approved or rejected. Approving and rejecting " +
      "happen in Axonity." +
      "\n\nTHE QUEUE CAN HOLD THOUSANDS OF REQUESTS, SO READ IT A PAGE AT A TIME " +
      "AND NOT ALL AT ONCE. One call answers one page (`limit`, 50 by default) " +
      "with `total` (how many match the whole filter), `hasMore` and " +
      "`nextCursor`: send `nextCursor` back as `cursor` for the next page, and " +
      "stop when it is null. Do not walk every page to answer a count or to find " +
      "one request: narrow first with `status`, `origin`, `entityType` or " +
      "`agentId` (each narrows the query and its `total`), and ask " +
      "publish_approvals_summary for the numbers per status, source, kind and " +
      "agent — it counts without reading a row. `offset` still pages the older " +
      "way, read only when no `cursor` is sent." +
      WHOSE_REQUESTS +
      WHAT_A_REQUEST_SAYS +
      CURRENT_REQUEST_VERSION +
      "\n\nTHE LIST CARRIES NO READINESS. On a row `readiness` and " +
      "`readinessChanged` are null: the queue does not compute them per row. " +
      "Before you judge or act on a request, open it with get_publish_approval — " +
      "that read recomputes its readiness as the entity stands now. Approving " +
      "computes it fresh again, so what decides is never the list.",
    {
      ...QUEUE_FILTERS,
      view: VIEW,
      limit: z.number().int().min(1).max(200).optional().describe("Default 50."),
      cursor: z
        .string()
        .optional()
        .describe(
          "`nextCursor` from the previous page, as it came. Omit for the first page.",
        ),
      offset: z
        .number()
        .int()
        .min(0)
        .optional()
        .describe("The older way to page; read only without a `cursor`. Default 0."),
    },
    async ({ status, origin, entityType, agentId, view, limit, cursor, offset }) =>
      guard(async () =>
        jsonResult(
          await client.get("/api/v1/publish-approvals", {
            status,
            origin,
            entityType,
            agentId,
            view,
            limit,
            cursor,
            offset,
          }),
        ),
      ),
  );

  server.tool(
    "publish_approvals_summary",
    "Count the publish approvals you may see, without reading them: `total`, " +
      "`byStatus` (pending, approved, rejected), `byOrigin` (mcp, agent, screen), " +
      "`byKind` (per `entityType`) and `byAgent` (per internal agent, with its " +
      "name; null for one since deleted). Read this before list_publish_approvals " +
      "when the question is how many, or to choose the filter that finds what you " +
      "want. It takes the list's filters, and each count keeps every filter but " +
      "its own: `byStatus` ignores `status`, `byOrigin` ignores `origin`, and so " +
      "on, so a number is what choosing it would list; `total` is the count under " +
      "every filter but `status`." +
      WHOSE_REQUESTS,
    { ...QUEUE_FILTERS, view: VIEW },
    async ({ status, origin, entityType, agentId, view }) =>
      guard(async () =>
        jsonResult(
          await client.get("/api/v1/publish-approvals/summary", {
            status,
            origin,
            entityType,
            agentId,
            view,
          }),
        ),
      ),
  );

  server.tool(
    "get_publish_approval",
    "Read one publish approval by id — lets you poll a specific request rather " +
      "than re-fetching the whole list. Its `readiness` is recomputed on this " +
      "read, so it reflects the entity as it stands NOW; `readinessAtRequest` " +
      "keeps what the requester saw and `readinessChanged` flags a difference. " +
      "This is how you check whether a blocker (for a tool, typically " +
      "`dry_run_required`) has since been cleared." +
      ONLY_YOUR_OWN_OR_ADMIN +
      WHAT_A_REQUEST_SAYS +
      CURRENT_REQUEST_VERSION,
    { approvalId: pathId.describe("The approval's id, from request_publish_* or list_publish_approvals.") },
    async ({ approvalId }) =>
      guard(async () =>
        jsonResult(await client.get(`/api/v1/publish-approvals/${seg(approvalId)}`)),
      ),
  );

  server.tool(
    "request_publish_bulk",
    "Request publication of MANY entities in one call — the same human approval " +
      "queue as request_publish_*, one entry per entity, up to 200. Taking a " +
      "whole tenant live means hundreds of individual requests otherwise, which " +
      "turns the human review it exists for into clicking through. This does NOT " +
      "publish and does NOT approve: a human still decides, in Axonity. " +
      "\n\n" + READ_THE_STATUS_BULK + " (A new agent and the workflow that " +
      "uses it: one bulk.)" +
      "\n\nNOT TRANSACTIONAL for failures Flow finds once the request is sent " +
      "(an unknown id, an unsupported kind): those are per entry and do not undo the " +
      "others. The response is " +
      "`{ results: [{ id, success, status, error }], succeededCount, " +
      "failedCount }`. Read the per-entry results — retrying the whole list " +
      "because failedCount is non-zero double-requests everything that worked." +
      "\n\nA SEMANTIC LAYER GOES LIVE HERE TOO: measures, data tables and " +
      "queries are among the kinds below, so pointing forty measures at their " +
      "concept is one call with forty entries, not forty requests. Concepts " +
      "and their links are rows of a table — publish them as that " +
      "`data_table`. A DASHBOARD IS NOT HERE because it has nothing to " +
      "publish: it has no draft, and saving it is what everyone it is shared " +
      "with sees. Its numbers come from measures, which are." +
      NOTICES_NOTE,
    {
      requests: z
        .array(
          z.object({
            entityType: z
              .enum([
                "workflow",
                "agent",
                "tool",
                "toolbox",
                "skill",
                "policy",
                "reference_doc",
                "output_schema",
                "prompt_snippet",
                "method",
                "flow",
                "data_source",
                "data_table",
                "application",
                "table_database",
                "measure",
                "query",
                "company",
              ])
              .describe(
                "What kind of entity this entry publishes. The same kinds the " +
                  "platform's approval queue takes — an application among them, " +
                  "so its act/observe tools are rebuilt when it is approved. " +
                  "`flow` is the old word for `method` and is sent as it.",
              ),
            entityId: pathId
              .optional()
              .describe(
                "The entity's id. Omit ONLY for company, which is a singleton " +
                  "the server resolves from your tenant.",
              ),
            changeSummary: z
              .string()
              .optional()
              .describe("A short note for the approver on what changed and why."),
          }),
        )
        .min(1)
        .max(200)
        .describe("One entry per entity to propose for publishing."),
    },
    async ({ requests }) =>
      guard(async () => {
        const workflowsInBulk = new Set(
          requests.flatMap((r) => (r.entityType === "workflow" && r.entityId ? [r.entityId] : [])),
        );
        for (const id of workflowsInBulk) await refuseWhileWorkflowWarns(client, id, { inBulk: workflowsInBulk });
        // `flow` is the old word for `method`; the readiness route has the new one.
        await refuseWhileObjectsWarn(
          client,
          requests
            .filter((r) => r.entityType !== "workflow")
            .map((r) => ({ entityType: r.entityType === "flow" ? "method" : r.entityType, entityId: r.entityId })),
        );
        // `flow` is what a method was called: the platform's kinds have `method`.
        const current = requests.map((r) =>
          r.entityType === "flow" ? { ...r, entityType: "method" as const } : r,
        );
        const answer = await client.post("/api/v1/publish-approvals/bulk", { requests: current });
        return jsonResult(withTestNameNotices(answer, await namesOfBulk(client, answer)));
      }),
  );

  server.tool(
    "request_publish_release",
    "Request that a WORKFLOW AND EVERYTHING IT NEEDS go live as one release — " +
      "the agents it runs (each with its persona), their tools, the methods it pins, and the " +
      "memory scoped to those agents. Prefer this over a request per entity: " +
      "taking a tenant live entity-by-entity means a hundred-odd separate " +
      "approvals, none of which means anything on its own, and a human asked " +
      "that many times is not reviewing. " +
      "\n\nThis does NOT publish and does NOT approve — it creates ONE pending " +
      "approval a human decides in Axonity. Approving it publishes every member " +
      "in dependency order, all-or-nothing: unlike request_publish_bulk, a " +
      "failure on any member leaves NOTHING published, so a workflow can never " +
      "go live calling a tool that did not. " +
      "\n\n" + READ_THE_STATUS_RELEASE +
      "\n\nThe response is the bundle's verdict: `ready` for the whole release, " +
      "`changedCount` of `totalCount` (only members that actually differ from " +
      "what is live get published — the rest are already live and ride along), " +
      "`members` with what each one's state is and why it is in the release, and " +
      "`blockers` that NAME the member in the way. If it is not ready, fix the " +
      "member the blocker names and request again — nothing was recorded as " +
      "approved. " +
      "\n\nThe answer is read with your clearance: a member above it is " +
      "left out, with the blockers that name it, and a blocker that names " +
      "something you may not read shows only its code. `ready` and the counts " +
      "stay the whole release's — so `ready: false` with no blocker you can see " +
      "means the part in the way is one you may not read. " +
      "\n\nA tenant-wide policy or reference doc is deliberately NOT in a " +
      "release: it applies to every agent regardless of this workflow, so it is " +
      "part of the environment and is published on its own. " +
      "\n\nAN APPLICATION IS NOT IN A RELEASE YET: the tools an agent uses to " +
      "operate a program (its act/observe tools) ride along, but the " +
      "application they are rebuilt from does not. If its draft differs from " +
      "what is live, request_publish_application next to this release — or " +
      "the workflow goes live on the tools of the older version." +
      NOTICES_NOTE,
    {
      workflowId: pathId
        .describe("The workflow to release. Its closure is computed by the server."),
      changeSummary: z
        .string()
        .optional()
        .describe("A short note for the approver on what changed and why."),
    },
    async ({ workflowId, changeSummary }) =>
      guard(async () => {
        await refuseWhileReleaseMembersWarn(client, workflowId);
        const release = await client.post("/api/v1/publish-approvals/release", {
          workflowId,
          ...(changeSummary ? { changeSummary } : {}),
        });
        return jsonResult(withTestNameNotices(release, namesOfRelease(release)));
      }),
  );

  server.tool(
    "list_publish_releases",
    "List the RELEASE approvals you may see — the read-back for " +
      "request_publish_release, which had none: the connector could propose a " +
      "release and then had no way to see what became of it. Newest first, " +
      "optionally filtered by status. Approving and rejecting a release " +
      "happen in Axonity. " +
      WHOSE_REQUESTS +
      WHAT_A_REQUEST_SAYS +
      SAVED_RELEASE_VERSION +
      "\n\nTHE RESPONSE IS ONE PAGE: { items, nextCursor, pageSize, hasMore }. " +
      "Follow nextCursor until it is null. " +
      "\n\nRows carry COUNTS (\"6 changed of 162\"), not the closure, and the " +
      "verdict each shows is the one recorded when it was requested — see " +
      "`readinessAsOf`. Open one with get_publish_release for its members and a " +
      "verdict recomputed as of now.",
    {
      status: z
        .enum(["pending", "approved", "rejected"])
        .optional()
        .describe("Filter by status. Omit for all."),
      limit: z.number().int().optional().describe("Page size. Default 20, max 200."),
      view: VIEW,
      cursor: z
        .string()
        .optional()
        .describe(
          "Opaque continuation cursor from the previous response's nextCursor. " +
            "Omit for the first page. Do not parse or construct one.",
        ),
    },
    async ({ status, view, limit, cursor }) =>
      guard(async () =>
        jsonResult(
          await client.get("/api/v1/publish-approvals/release", {
            status,
            view,
            limit,
            cursor,
          }),
        ),
      ),
  );

  server.tool(
    "get_publish_release",
    "Read ONE release approval: its members, why each is in the release, and " +
      "its readiness RECOMPUTED as you read — so a blocker you saw when you " +
      "requested it may already be gone. This is how you follow up on a " +
      "request_publish_release rather than re-listing the queue. " +
      "\n\nRead with your clearance: a member above it is left out, with " +
      "the blockers that name it, and so is a skill, policy or reference doc " +
      "joining or leaving an agent. `ready` and the counts stay the whole " +
      "release's. " +
      "\n\nApproving, which happens in Axonity, publishes every member in " +
      "dependency order, all-or-nothing." +
      ONLY_YOUR_OWN_OR_ADMIN +
      WHAT_A_REQUEST_SAYS +
      CURRENT_REQUEST_VERSION,
    {
      releaseId: pathId
        .describe("The release's id, from request_publish_release or list_publish_releases."),
    },
    async ({ releaseId }) =>
      guard(async () =>
        jsonResult(await client.get(`/api/v1/publish-approvals/release/${seg(releaseId)}`)),
      ),
  );

  // Deliberately absent: bulk approve and bulk reject, and the release
  // approve/reject that came with them (axonity-flow#799). Those routes exist on
  // the backend for the human review UI. Deciding an approval is a human action
  // in Axonity and no tool of this connector may take it — the same boundary
  // list_publish_approvals states, and test/exclusions.test.ts enforces. Reading
  // a release back is not deciding it, which is why the two tools above are here.
}

export function registerExecutionTools(
  server: McpServer,
  client: AxonityClient,
): void {
  server.tool(
    "execute_tool",
    "Run tool code directly, WITHOUT saving it — the way to test a tool you are " +
      "authoring, before create_tool/update_tool. Returns stdout/stderr, the " +
      "result, and a typed errorType (timeout/memory/import/runtime/validation) " +
      "on failure. Pass toolId to run against an already-saved tool's context. " +
      "\n\nThis does NOT satisfy the publish gate, however cleanly it runs. It " +
      "executes the functions YOU supply, which need not be the tool's stored " +
      "code, so a pass here proves nothing about what would actually ship. To " +
      "clear the `dry_run_required` blocker on a SAVED tool, use `dry_run_tool` — " +
      "that runs the tool's own stored implementation and is the only run that " +
      "counts.",
    {
      imports: z.string().optional().describe("The import block. Defaults to empty."),
      functions: z
        .array(z.object({ name: z.string(), code: z.string() }))
        .describe("The functions to run (max 20)."),
      classes: z
        .array(z.object({ name: z.string(), code: z.string() }))
        .optional()
        .describe("Optional classes (max 20)."),
      inputParams: z
        .record(z.unknown())
        .optional()
        .describe("Parameters passed into the entry-point function."),
      timeout: z.number().int().min(1).max(120).optional().describe("Seconds. Default 30."),
      toolId: pathId.optional().describe("An existing tool id to run in context of."),
    },
    async ({ imports, functions, classes, inputParams, timeout, toolId }) =>
      guard(async () =>
        jsonResult(
          await client.post("/api/v1/tools/execute", {
            imports: imports ?? "",
            functions,
            ...(classes ? { classes } : {}),
            ...(inputParams ? { inputParams } : {}),
            ...(timeout ? { timeout } : {}),
            ...(toolId ? { toolId } : {}),
          }),
        ),
      ),
  );

  server.tool(
    "dry_run_tool",
    "Prove a SAVED tool by running its OWN stored code in the sandbox. This is " +
      "the run that satisfies the publish gate: a clean pass stamps the tool's " +
      "current version and clears the `dry_run_required` blocker, so " +
      "request_publish_tool can succeed. Nothing about the code is supplied by " +
      "you — only sample input — which is exactly why it counts and why " +
      "execute_tool does not.\n" +
      "Editing the tool afterwards bumps its version and invalidates the proof, " +
      "so dry-run again after your last edit, not before it.\n" +
      "Expect a refusal for tools that have no code to prove: 403 for a " +
      "platform-shipped (locked) tool, 422 for a connector, a builtin-backed " +
      "validator, or a tool with an empty implementation.",
    {
      toolId: pathId.describe("The saved tool's id."),
      inputParams: z
        .record(z.unknown())
        .optional()
        .describe(
          "Sample arguments for the tool's entry-point function. Omit for none — " +
            "but give it realistic input: a run that never reaches the real work " +
            "still stamps the version.",
        ),
    },
    async ({ toolId, inputParams }) =>
      guard(async () =>
        jsonResult(
          await client.post(`/api/v1/tools/${seg(toolId)}/dry-run`, {
            inputParams: inputParams ?? {},
          }),
        ),
      ),
  );

  server.tool(
    "execute_stored_connector",
    "Test-run an ALREADY-SAVED connector by its tool id — the backend loads its " +
      "stored authConfig and decrypts the real secret server-side; nothing " +
      "credential-shaped ever passes through this tool or through you. Takes " +
      "only input parameters, nothing else — there is no way to point this at a " +
      "URL or auth config of your choosing (that admin-only, body-supplied form " +
      "exists on the backend precisely so a client like this one can never reach " +
      "it, since it would otherwise let a caller exfiltrate a decrypted secret).",
    {
      toolId: pathId.describe("The connector's tool id — must already be saved."),
      inputParams: z
        .record(z.unknown())
        .optional()
        .describe("Parameters for the connector call."),
    },
    async ({ toolId, inputParams }) =>
      guard(async () =>
        jsonResult(
          await client.post(`/api/v1/tools/${seg(toolId)}/execute-connector`, {
            ...(inputParams ? { inputParams } : {}),
          }),
        ),
      ),
  );

  server.tool(
    "read_stored_connector",
    "Read data through an ALREADY-SAVED connector by its tool id — the backend loads " +
      "its stored authConfig and decrypts the real secret server-side, and it " +
      "refuses, in words, a connector whose own act writes. Takes only input " +
      "parameters, nothing else — there is no way to point this at a URL or " +
      "auth config of your choosing.",
    {
      toolId: pathId.describe("The connector's tool id — must already be saved."),
      inputParams: z
        .record(z.unknown())
        .optional()
        .describe("Parameters for the connector read."),
    },
    async ({ toolId, inputParams }) =>
      guard(async () =>
        jsonResult(
          await client.post(`/api/v1/tools/${seg(toolId)}/execute-connector-read`, {
            ...(inputParams ? { inputParams } : {}),
          }),
        ),
      ),
  );
}
