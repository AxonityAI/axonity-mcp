/**
 * Secondary MCP tools: an agent's persona, connectors (a tool subtype),
 * attaching memory to a target, and a few standalone one-offs.
 *
 * These use routes with shapes that don't fit the generic entity registrar:
 * the persona is a field of its agent, connectors are a tool with
 * `type: "connector"` and MUST NOT carry real credentials, and attach/detach
 * is a path-only link.
 */

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import type { AxonityClient } from "../client.js";
import { assertPlaceholderCredentials } from "./credentials.js";
import { defineTool } from "./aliases.js";
import { detachResult, guard, jsonResult } from "./result.js";
import { pathId, seg } from "../ids.js";
import { PERSONA_RULE, PLACEMENT_WARNINGS_NOTE } from "./personaRule.js";
import { READINESS_NOTE, withReadinessVerdict } from "./readiness.js";

/**
 * The persona is the agent's `persona` field (axonity-flow#2176): the
 * character text every prompt of the agent opens with, published with the
 * agent. The persona entity, its own id, versions, drafts and approvals are
 * gone, and so are the persona routes the tools called (21 persona operations
 * left the API; 19 of them had a tool here).
 *
 * These two tools stay as the migration path: an agent that knows them lands
 * on the field instead of on a 404 it would read as "no such id". Everything
 * else about a persona is the agent's: its history is the agent's versions,
 * it goes live with `request_publish_agent`.
 */
export function registerPersonaTools(
  server: McpServer,
  client: AxonityClient,
): void {
  server.tool(
    "read_agent_persona",
    "Read an agent's persona: the character text every prompt of this agent " +
      "opens with. It is the agent's `persona` field (also in `read_agent`), " +
      "returned here with the agent's `version`, which `create_agent_persona` " +
      "and `update_agent` take as `expectedVersion`. `persona` is null or `\"\"` " +
      "when the agent has none (null: never set; `\"\"`: removed). Replaces " +
      "`read_persona`, `read_persona_published`, `read_persona_version`, " +
      "`list_persona_versions`, `list_deleted_persona_versions`, " +
      "`list_personas` and `list_deleted_personas`: a persona has no id, " +
      "versions or list of its own any more.",
    { agentId: pathId.describe("The agent's id.") },
    async ({ agentId }) =>
      guard(async () => {
        const agent = (await client.get(`/api/v1/agents/${seg(agentId)}`)) as {
          persona?: string | null;
          version?: number;
        };
        return jsonResult({
          agentId,
          persona: agent.persona ?? null,
          version: agent.version,
        });
      }),
  );

  server.tool(
    "create_agent_persona",
    "Set an agent's persona: who the agent is, in its own words — the " +
      "character text every prompt of this agent opens with. It writes the " +
      "agent's `persona` field on its draft (the same as `update_agent` with " +
      "`{ persona }`) and goes live with the agent (`request_publish_agent`). " +
      "Setting it again replaces it. Read the agent first (`read_agent` or " +
      "`read_agent_persona`) for `expectedVersion`; on a 409, re-read and retry. " +
      "There is no separate name or status: a persona is only its text. " +
      PERSONA_RULE + " " + PLACEMENT_WARNINGS_NOTE + " To " +
      "remove it, send `\"\"`; on update_agent `null` changes nothing. Replaces " +
      "`update_persona`, `delete_persona`, `restore_persona`, " +
      "`discard_persona_draft`, `create_persona_major_version`, " +
      "`ensure_persona_major_version`, `name_persona_major_version`, " +
      "`delete_persona_version`, `restore_persona_version`, " +
      "`restore_deleted_persona_version` and `request_publish_persona`: the " +
      "persona's history is the agent's versions, and it goes live with " +
      "`request_publish_agent`." +
      READINESS_NOTE,
    {
      agentId: pathId.describe("The agent's id."),
      expectedVersion: z
        .number()
        .int()
        .describe("The agent's current `version`, from read_agent or read_agent_persona."),
      persona: z.string().describe("The character text, as the agent should read it."),
    },
    async ({ agentId, expectedVersion, persona }) =>
      guard(async () =>
        jsonResult(
          await withReadinessVerdict(
            client,
            "agent",
            agentId,
            await client.put(`/api/v1/agents/${seg(agentId)}`, { expectedVersion, persona }),
          ),
        ),
      ),
  );
}

/**
 * An agent's team (axonity-flow agteam01): one capability of its workspace's
 * company model, on the agent's record and not in its versions. The strict
 * agent update refuses `capabilityId`, so a team change has its own route and
 * its own tool; `create_agent` takes it in its body. Every sentence of the
 * description is the backend's behaviour: `agent_service.set_agent_team` and
 * `_require_capability`, `ENTITY-LIFECYCLE-CONTRACT.md` §4.8.
 */
export function registerAgentTeamTools(
  server: McpServer,
  client: AxonityClient,
): void {
  server.tool(
    "set_agent_team",
    "Put an agent in a team, or take it out with `null`. A team is one " +
      "capability of this workspace's company model: pass its id, a key of " +
      "`document.capabilities` in `read_company`. An id that is not there is " +
      "refused (422). The change holds at once: the team is on the agent's " +
      "record, not in a version, so there is no `expectedVersion`, no draft " +
      "and nothing to publish, and it is recorded in the audit trail. A " +
      "platform agent gets a team the same way. `update_agent` does not take " +
      "`capabilityId`; `create_agent` does. `read_agent` and `list_agents` " +
      "show it as `capabilityId`. When the capability is removed with " +
      "`apply_company_mutation` or a company version restore, its agents lose " +
      "their team; `update_company` and `discard_company_draft` leave the id, " +
      "which then reads as no team. A copy of an agent lands in its " +
      "original's team.",
    {
      agentId: pathId.describe("The agent's id."),
      capabilityId: pathId
        .max(255)
        .nullable()
        .describe(
          "The capability id, from `read_company` (`document.capabilities`), or null for no team.",
        ),
    },
    async ({ agentId, capabilityId }) =>
      guard(async () =>
        jsonResult(await client.put(`/api/v1/agents/${seg(agentId)}/team`, { capabilityId })),
      ),
  );
}

/**
 * The shape `implementation` must have for a connector to run.
 *
 * An author wrote `headers` as an object instead of a list of entries; it saved
 * and then crashed at execution with an error that pointed at the network (#78).
 * The platform is getting a save-time check for it, but the description is
 * where an agent learns the shape BEFORE its first attempt, so it says it.
 */
const CONNECTOR_SHAPE =
  "\n\nSHAPE OF `implementation` — `headers` and `queryParams` are LISTS of " +
  '`{ "key": "…", "value": "…", "enabled": true }`, never an object like ' +
  '`{ "Accept": "application/json" }`. `body` is ' +
  '`{ "type": "json" | "form" | "none", "content": "<the raw payload as a ' +
  'string>" }`. Use `{{name}}` in a value to fill it from the tool\'s input. ' +
  "Any other shape cannot run: the connector saves and then fails when " +
  "called, with an error that does not point here.";

/**
 * Two rules the platform enforces on a connector that the shape above does not
 * say (axonity-mcp#95).
 *
 * `implementation.effect` (axonity-flow#1997): a draft saves without it, and
 * the publish approval then refuses it ("Cannot publish connector: Set the
 * connector's side effects …", `version_service.publish_tool`). An agent that
 * builds a connector from this description used to make one that failed at the
 * human's approval, not at its own save.
 *
 * `responseMapping.type: "file"` (axonity-flow#2079): the answer is kept as a
 * file of the run, not parsed. Without this sentence the only mappings an agent
 * knew were the parsing ones.
 *
 * `sha256` in the reference (axonity-flow#2299): the hash stored with the
 * bytes, settled from storage where a reference enters a run, so a workflow
 * can recognise a file it already processed. Which value counts is said here
 * because a caller-written hash would silently skip a new document.
 *
 * Kept short on purpose: the platform's live contract
 * (`get_entity_authoring_contract`, axonity-flow#2103) is the authority, and
 * this is guidance until every deploy serves it.
 */
const CONNECTOR_EFFECT_AND_FILE =
  "\n\nDECLARE WHAT IT DOES — `implementation.effect`: `\"reads\"` (fetches, " +
  "looks something up) or `\"acts\"` (sends, writes, starts something). A " +
  "draft saves without it, but a connector WITHOUT `effect` CANNOT BE " +
  "PUBLISHED: the approval is refused with \"Set the connector's side " +
  "effects … before publishing\". Set it when you create the connector." +
  "\n\nAN ANSWER THAT IS A FILE — `implementation.responseMapping: " +
  '{ "type": "file", "filename": "{{filename}}" }`. The bytes are kept as a ' +
  "file of the run and the connector returns its reference, `{ fileId, " +
  "filename, contentType, sizeBytes, sha256 }` — the shape an upload has, so " +
  "Digitize documents reads it and a sub-workflow's file parameter takes it. " +
  "`sha256` is the hex SHA-256 of the bytes, computed once when the file was " +
  "stored; the same bytes have the same value under any name, so compare it " +
  "to recognise a file that was already processed. Only a reference in a " +
  "declared file parameter (`file`, or a list of `file`) is checked against " +
  "storage: where one enters a run (a manual, API or MCP start, a " +
  "sub-workflow call) its fields are settled from storage. A reference to a " +
  "file the run may not read keeps what the caller wrote and carries no " +
  "`sha256` — at a webhook, cron or conditional start, each of them. A " +
  "reference anywhere else (an `object` field, an undeclared key) is not " +
  "checked and keeps any `sha256` the caller wrote. Digitize documents " +
  "always answers the stored `sha256` per file it read. So compare only the " +
  "value on a declared file parameter or on Digitize's entry. " +
  "`filename` is optional and may use the inputs (`{{name}}`); without it the " +
  "far end's `Content-Disposition` name is used, else `document`. A file " +
  "answer takes no `responseTransform`. Outside a run (e.g. " +
  "`execute_stored_connector`) nothing is stored and you see only the name " +
  "and size. The other mappings (`jmespath` with an `expression`, or `full`) " +
  "parse the answer as data." +
  "\n\nThe platform's own create contract, when this deploy serves it, is " +
  "`get_entity_authoring_contract` — it wins over this description.";

export function registerConnectorTools(
  server: McpServer,
  client: AxonityClient,
): void {
  server.tool(
    "create_connector",
    "Create a connector draft (a tool of type 'connector'). Do NOT put real " +
      "credentials in authConfig — use placeholders; a human fills secrets in Axonity." +
      CONNECTOR_SHAPE +
      CONNECTOR_EFFECT_AND_FILE +
      READINESS_NOTE,
    {
      fields: z
        .record(z.unknown())
        .describe("Connector fields (name, description, implementation, authConfig)."),
    },
    async ({ fields }) =>
      guard(async () => {
        assertPlaceholderCredentials(fields);
        // `fields` first, so a `type` inside it cannot turn this into
        // another kind of tool.
        const created = await client.post("/api/v1/tools", { ...fields, type: "connector" });
        return jsonResult(
          await withReadinessVerdict(client, "tool", (created as { id?: unknown } | null)?.id, created),
        );
      }),
  );

  server.tool(
    "update_connector",
    "Update a connector draft (a tool of type 'connector'). Read it first for its " +
      "version; keep authConfig as placeholders only." +
      CONNECTOR_SHAPE +
      CONNECTOR_EFFECT_AND_FILE +
      READINESS_NOTE,
    {
      id: pathId.describe("The connector (tool) id."),
      expectedVersion: z.number().int().describe("Version last read — 409 if stale."),
      fields: z.record(z.unknown()).describe("Fields to change (camelCase)."),
    },
    async ({ id, expectedVersion, fields }) =>
      guard(async () => {
        assertPlaceholderCredentials(fields);
        const updated = await client.put(`/api/v1/tools/${seg(id)}`, {
          ...fields,
          expectedVersion,
          type: "connector",
        });
        return jsonResult(await withReadinessVerdict(client, "tool", id, updated));
      }),
  );
}

/**
 * The identity fields of a linked entity — enough to audit a tenant's wiring,
 * without the bodies.
 *
 * Verifying that every link is where it belongs should cost what the LINKS
 * cost, not what the documents behind them cost. The backend answers these
 * read-backs with the whole entity, `bodyMd` included; a playbook runs 3-15 KB,
 * so one agent costs ~20 KB and a fourteen-agent tenant exceeds the budget for
 * the audit itself. That is not a tidiness problem: it is why a real check got
 * downgraded to a sample of five agents, and the sixth had no skill attached at
 * all (#33).
 *
 * Names differ per entity — a reference doc has `title` where a skill has
 * `name`, a policy has `summary` where a skill has `description` — so both
 * spellings are carried when present rather than renamed into a shape the
 * backend does not use.
 */
export const IDENTITY_FIELDS = [
  "id",
  "name",
  "title",
  "description",
  "summary",
  "source",
  "linkSource",
  "scope",
] as const;

/** Keep the envelope, project the rows down to identity. */
export function projectLinkRows(
  response: Record<string, unknown>,
  rowsKey: string,
): Record<string, unknown> {
  const rows = response[rowsKey];
  if (!Array.isArray(rows)) return response;

  return {
    ...response,
    [rowsKey]: rows.map((row) => {
      if (typeof row !== "object" || row === null) return row;
      const source = row as Record<string, unknown>;
      const kept: Record<string, unknown> = {};
      for (const field of IDENTITY_FIELDS) {
        if (source[field] !== undefined) kept[field] = source[field];
      }
      return kept;
    }),
    // Say what was dropped and how to get it — an omission the reader cannot
    // see is the same trap as the cost this fixes.
    bodiesOmitted:
      'Identity only. Pass verbosity: "full" for the complete rows, or read a ' +
      "single entity by id when you actually need its body.",
  };
}

export function registerAttachTools(
  server: McpServer,
  client: AxonityClient,
): void {
  /**
   * Attach and detach are the same path with POST vs DELETE, so both verbs are
   * generated from one definition — that is what keeps them from drifting apart
   * again (only attach existed before, so nothing could be unwired).
   */
  const link = (
    subject: string,
    target: string,
    path: (a: string, b: string) => string,
    firstArg: string,
    secondArg: string,
    /**
     * The read-back tool for this link. A 200 here does not prove the link
     * resolved, so the description points at the tool that does. Every link
     * has one since axonity-flow#961 S8 gave the workflow-scoped variant its
     * list route; the parameter stays optional for a future link that does not.
     */
    readBack?: string,
  ) => {
    const shape = { [firstArg]: pathId, [secondArg]: pathId };

    server.tool(
      `attach_${subject}_to_${target}`,
      `Scope a ${subject.replace("_", " ")} to a ${target} so the ${target} uses it.` +
        (target === "agent"
          ? ` The link is a change to the agent's DRAFT: it takes effect when the ` +
            `agent is published, so it travels in that publication request. A ` +
            `locked platform agent has no draft and is not linked with a token.`
          : ` The link takes effect at once.`) +
        (readBack
          ? ` Verify it landed with \`${readBack}\` before request_publish_${target} — ` +
            `a link is not a field of the ${target}, so re-reading the ${target} will ` +
            `not show it.`
          : ""),
      shape,
      async (args: Record<string, string>) =>
        guard(async () =>
          jsonResult(await client.post(path(args[firstArg], args[secondArg]))),
        ),
    );

    server.tool(
      `detach_${subject}_from_${target}`,
      `Unscope a ${subject.replace("_", " ")} from a ${target}. This only ` +
        `removes the link — the ${subject.replace("_", " ")} itself is not deleted ` +
        `and stays available to attach elsewhere. The response is the SERVER'S ` +
        `answer, not a success claim by this connector: a detach that had nothing ` +
        `to remove reports that instead of failing, so read the body rather than ` +
        `assuming the link is gone.` +
        (readBack ? ` Confirm what is left with \`${readBack}\`.` : ""),
      shape,
      async (args: Record<string, string>) =>
        guard(async () =>
          detachResult(await client.del(path(args[firstArg], args[secondArg])), {
            readBack,
            request: { [firstArg]: args[firstArg], [secondArg]: args[secondArg] },
          }),
        ),
    );
  };

  link(
    "skill",
    "agent",
    (agentId, skillId) => `/api/v1/agents/${seg(agentId)}/skills-v2/${seg(skillId)}`,
    "agentId",
    "skillId",
    "list_agent_skills",
  );
  // The workflow-scoped variant HAS a read-back now (axonity-flow#961 S8).
  // Attaching and detaching both had a route while reading back did not, so
  // nothing distinguished a link that landed from one that silently did
  // nothing — the shape of axonity-flow#778, where 27 detaches all reported
  // `detached: true` and not one link had ever existed.
  link(
    "skill",
    "workflow",
    (workflowId, skillId) => `/api/v1/workflows/${seg(workflowId)}/skills-v2/${seg(skillId)}`,
    "workflowId",
    "skillId",
    "list_workflow_skills",
  );
  link(
    "policy",
    "agent",
    (agentId, policyId) => `/api/v1/agents/${seg(agentId)}/policies/${seg(policyId)}`,
    "agentId",
    "policyId",
    "list_agent_policies",
  );
  link(
    "reference",
    "agent",
    (agentId, refId) => `/api/v1/agents/${seg(agentId)}/reference-docs/${seg(refId)}`,
    "agentId",
    "refId",
    "list_agent_reference_docs",
  );
  // Reference docs used to attach to agents ONLY, and this file said so. That
  // is no longer true: axonity-flow#1061 gave them the workflow-scoped trio,
  // mirroring `workflow_skills_router` exactly. Until then the process panel
  // "attached" a doc by rewriting its `scope`, which the runtime ignores — a
  // link nothing read, which is the same failure the skill read-back exists to
  // make visible.
  link(
    "reference",
    "workflow",
    (workflowId, refId) =>
      `/api/v1/workflows/${seg(workflowId)}/reference-docs/${seg(refId)}`,
    "workflowId",
    "refId",
    "list_workflow_reference_docs",
  );

  /**
   * The read side of the links above. `attach_*`/`detach_*` write a link but
   * return nothing you can list later, so these are how an agent verifies a
   * link landed — and how it reads a source agent's wiring to reproduce it as
   * new. All three are plain GETs, safe for read-only tokens.
   */
  const listLinks = (
    subject: string,
    plural: string,
    path: (agentId: string) => string,
    /** The key the backend nests the rows under (`skills` / `policies` / `references`). */
    rowsKey: string,
  ) => {
    server.tool(
      `list_agent_${plural}`,
      `List the ${subject} currently scoped to an agent — the read-back for ` +
        `attach_${subject}_to_agent. Use it to confirm a link took, or to read a ` +
        `source agent's wiring before recreating it. Read-only. ` +
        `\n\nReturns IDENTITY by default: id, name, description and ` +
        `linkSource (why it is in scope — an explicit link, or tenant-wide). ` +
        `Bodies are omitted, because auditing a tenant means asking this for ` +
        `every agent and a single playbook can run to 15 KB. Read one body ` +
        `deliberately with read_${subject === "reference_doc" ? "reference_doc" : subject} ` +
        `when you actually intend to read it. Pass verbosity: "full" only when ` +
        `you need every field of every row.` +
        `\n\nPass workflowId to see the agent as it is composed INSIDE that ` +
        `workflow — the runtime view, including anything scoped to the workflow ` +
        `rather than to the agent. Without it you see the agent on its own, ` +
        `which is not what a run of that workflow assembles.`,
      {
        agentId: pathId.describe("The agent's id."),
        workflowId: pathId
          .optional()
          .describe(
            "Compose the runtime view for this workflow. Omit for the agent's " +
              "own scope only.",
          ),
        verbosity: z
          .enum(["identity", "full"])
          .optional()
          .describe(
            'How much of each row to return. "identity" (default) is id, name, ' +
              'description and linkSource. "full" is the entire entity, ' +
              "bodies included — expensive, and rarely what an audit needs.",
          ),
      },
      async ({
        agentId,
        workflowId,
        verbosity,
      }: {
        agentId: string;
        workflowId?: string;
        verbosity?: "identity" | "full";
      }) =>
        guard(async () => {
          const response = workflowId
            ? await client.get<Record<string, unknown>>(path(agentId), {
                workflow_id: workflowId,
              })
            : await client.get<Record<string, unknown>>(path(agentId));
          if (verbosity === "full") return jsonResult(response);
          return jsonResult(projectLinkRows(response, rowsKey));
        }),
    );
  };

  listLinks("skill", "skills", (id) => `/api/v1/agents/${seg(id)}/skills-v2`, "skills");
  listLinks("policy", "policies", (id) => `/api/v1/agents/${seg(id)}/policies`, "policies");
  listLinks(
    "reference_doc",
    "reference_docs",
    (id) => `/api/v1/agents/${seg(id)}/reference-docs`,
    "references",
  );

  /**
   * The workflow-scoped read-backs (axonity-flow#961 S8, #1061).
   *
   * Deliberately without `linkSource`: unlike the agent view there is only one
   * way a skill or a doc reaches a workflow — an explicit link — so a field
   * that always says the same thing would train a reader to skip it. Live
   * links only, for the reason `list_agent_skills` gives: detaching closes the
   * interval rather than deleting the row, and a stale dependency list is
   * worse than none.
   */
  const listWorkflowLinks = (
    subject: string,
    plural: string,
    path: (workflowId: string) => string,
    /** The key the backend nests the rows under (`skills` / `references`). */
    rowsKey: string,
    /** Why "full" is expensive for this subject. */
    fullCost: string,
    /**
     * The noun the attach/detach pair is named with. It is NOT always the
     * subject: the doc link is `attach_reference_to_workflow` while the
     * read-back is `list_workflow_reference_docs`, an asymmetry inherited from
     * the agent-scoped pair and kept so both halves of a family are spelled the
     * same way. Pointing at the wrong name is worse than not pointing at all.
     */
    attachNoun: string,
  ) => {
    server.tool(
      `list_workflow_${plural}`,
      `List the ${plural.replace("_", " ")} currently scoped to a WORKFLOW — ` +
        `the read-back for attach_${attachNoun}_to_workflow. A 200 from an attach ` +
        `does not prove the link resolved, and the link lives outside the ` +
        `workflow document, so read_workflow will never show it: this is the ` +
        `only way to tell an attach that landed from one that silently did ` +
        `nothing. Read-only. ` +
        `\n\nReturns IDENTITY by default; pass verbosity: "full" for whole ` +
        `bodies, which ${fullCost}.`,
      {
        workflowId: pathId.describe("The workflow's id."),
        verbosity: z
          .enum(["identity", "full"])
          .optional()
          .describe(
            'How much of each row to return. "identity" (default) is id, name, ' +
              `description. "full" is the entire ${subject}, body ` +
              "included.",
          ),
      },
      async ({ workflowId, verbosity }) =>
        guard(async () => {
          const response = await client.get<Record<string, unknown>>(
            path(workflowId),
          );
          if (verbosity === "full") return jsonResult(response);
          return jsonResult(projectLinkRows(response, rowsKey));
        }),
    );
  };

  listWorkflowLinks(
    "skill",
    "skills",
    (id) => `/api/v1/workflows/${seg(id)}/skills-v2`,
    "skills",
    "a skill's playbook makes expensive",
    "skill",
  );
  listWorkflowLinks(
    "reference_doc",
    "reference_docs",
    (id) => `/api/v1/workflows/${seg(id)}/reference-docs`,
    "references",
    "a reference doc's content makes expensive",
    "reference",
  );
}

/**
 * "What breaks if I change this" — the reverse look-up, for both halves of the
 * catalogue (axonity-flow#845 S5 and #961 S8).
 *
 * A shared library item is edited on the assumption that someone knows what
 * uses it. Three items could answer that agent-first; the rest of the catalogue
 * could not answer it at all, and there a broken reference stops a RUN rather
 * than merely thinning a prompt. The only way to find out was to validate every
 * workflow in the tenant and see where it went wrong.
 *
 * It was never queryable because these are not rows in a join table: they are
 * keys inside a JSON document, and per entity in more than one place — an agent
 * can be the workflow owner or an assigned agent on a step; a tool appears in
 * a step contract, in a plan activity, and on an automation step's config. The
 * backend answers through one reader for exactly that reason.
 */
export function registerDependencyTools(
  server: McpServer,
  client: AxonityClient,
): void {
  server.tool(
    "list_workflows_using",
    "Which workflows reference an entity, and IN WHICH STEPS. Ask this BEFORE " +
      "editing or deleting anything shared — it is the answer to \"what breaks " +
      "if I change this\", and the alternative is validating every workflow in " +
      "the tenant. Read-only. " +
      "\n\nEach hit carries the workflow's id and name, the author's own names " +
      "for the steps that name it (somewhere to look, not just a yes), and a " +
      "`state`: `published` is a dependency that is LIVE right now and must not " +
      "break; `draft` is one someone is still building. The same workflow can " +
      "appear twice, once per state, and the difference is the point. " +
      "\n\nThis reads workflow documents. For the agents that depend on a " +
      "skill, policy or reference doc — a prompt-level dependency, not a " +
      "document one — use list_dependent_agents.",
    {
      entityKind: z
        .enum(["tool", "agent", "method", "flow", "output_schema", "workflow"])
        .describe(
          "What kind of thing you are about to change. `workflow` answers " +
            "which workflows call this one with a Run a workflow step. `flow` is " +
            "the old word for `method` and is read as it.",
        ),
      entityId: pathId.describe("That entity's id."),
    },
    async ({ entityKind, entityId }) =>
      guard(async () =>
        jsonResult(
          await client.get(
            `/api/v1/workflows/using/${seg(entityKind === "flow" ? "method" : entityKind)}/${seg(entityId)}`,
          ),
        ),
      ),
  );

  server.tool(
    "list_dependent_agents",
    "Which agents currently depend on a skill, policy or reference doc — the " +
      "reverse of list_agent_skills / list_agent_policies / " +
      "list_agent_reference_docs. Read it before editing or deleting a shared " +
      "library item: changing one silently changes every prompt it is in. " +
      "Read-only. " +
      "\n\nLIVE links only. Detaching closes the link's interval rather than " +
      "deleting the row, so a list that included closed ones would name agents " +
      "that no longer use it — worse than no list at all. " +
      "\n\nFor workflow documents that reference a tool, agent, method, output " +
      "schema or workflow, use list_workflows_using instead.",
    {
      entityKind: z
        .enum(["skill", "policy", "reference_doc"])
        .describe("Which library item you are about to change."),
      entityId: pathId.describe("That item's id."),
    },
    async ({ entityKind, entityId }) =>
      guard(async () => {
        const bases: Record<string, string> = {
          skill: "/api/v1/skills",
          policy: "/api/v1/policies",
          reference_doc: "/api/v1/reference-docs",
        };
        const base = bases[entityKind];
        // A kind outside the enum cannot reach here through a real client — zod
        // rejects it first. It CAN reach here through the route sweeps, which
        // call handlers directly, and an unguarded lookup then built
        // `undefined/{id}/dependent-agents` and reported it as a route this
        // connector calls. A tool must not answer a question it was not asked.
        if (!base) {
          throw new Error(
            `list_dependent_agents has no route for entityKind "${entityKind}". ` +
              `It covers ${Object.keys(bases).join(", ")}; for a tool, agent, ` +
              `flow, output schema or workflow named by a workflow DOCUMENT, ` +
              `use list_workflows_using.`,
          );
        }
        return jsonResult(await client.get(`${base}/${seg(entityId)}/dependent-agents`));
      }),
  );
}

/**
 * Small standalone tools that don't fit any of the other groupings: the
 * system-tools catalog (read-only — there is no grant/revoke route; enabling
 * one for an agent means writing `systemToolIds` via `update_agent`), and
 * cloning a method/prompt-snippet into a tenant-owned copy.
 */
export function registerCatalogTools(server: McpServer, client: AxonityClient): void {
  server.tool(
    "list_system_tools",
    "List the tenant's system-tool catalog (id, label, description, category). " +
      "There is no grant/revoke tool — enable one for an agent by adding its id " +
      "to `systemToolIds` via update_agent.",
    {},
    async () => guard(async () => jsonResult(await client.get("/api/v1/system-tools"))),
  );

  defineTool(
    server,
    "clone_method",
    "Fork a method into a new, independent, tenant-owned copy — including one the " +
      "platform provides. A method the platform provides is immutable (update and " +
      "delete are refused with 403), so this is how you change one: clone it, then " +
      "edit your copy with update_method. The copy is not published: a workflow " +
      "runs a method only once it is (request_publish_method). `name` names the " +
      "copy; left out, it is called \"<original name> (copy)\".",
    {
      methodId: pathId.describe("The method's id."),
      name: z
        .string()
        .optional()
        .describe("What to call the copy. Left out, it is called \"<original name> (copy)\"."),
    },
    async ({ methodId, name }: { methodId: string; name?: string }) =>
      guard(async () =>
        // The route takes a body even when it is empty (`MethodCloneRequest`),
        // which is why a bare POST was a 422.
        jsonResult(
          await client.post(
            `/api/v1/methods/${seg(methodId)}/clone`,
            name === undefined ? {} : { name },
          ),
        ),
      ),
    {
      name: "clone_flow",
      shape: {
        flowId: pathId.describe("The method's id (this tool's old spelling)."),
        name: z
          .string()
          .optional()
          .describe("What to call the copy. Left out, it is called \"<original name> (copy)\"."),
      },
      adapt: ({ flowId, ...rest }) => ({ ...rest, methodId: flowId }),
    },
  );

  server.tool(
    "clone_prompt_snippet",
    "Duplicate a prompt snippet into a new, independent copy.",
    { snippetId: pathId.describe("The prompt snippet's id.") },
    async ({ snippetId }) =>
      guard(async () =>
        jsonResult(await client.post(`/api/v1/prompt-snippets/${seg(snippetId)}/clone`)),
      ),
  );

  server.tool(
    "list_tool_packages",
    "The Python packages a tool's code may import on THIS deploy, with their " +
      "metadata. This is the allowlist `validate_tool_code` judges against, so " +
      "reading it beats discovering the boundary through a rejected import. " +
      "Read-only.",
    {},
    async () =>
      guard(async () => jsonResult(await client.get("/api/v1/tools/packages"))),
  );

  /**
   * The template catalogues. Four routes, one tool: they are the same question
   * asked about four things, and four near-identical tools on a surface this
   * size is how a reader stops reading tool names.
   */
  server.tool(
    "list_templates",
    "List the starting points this deploy ships: agent, tool and workflow " +
      "templates, or the general template catalogue. A template is a shape to " +
      "author FROM — read one for its fields, then create a fresh entity with " +
      "those values. It is not something you reference by id from a workflow. " +
      "Read-only.",
    {
      kind: z
        .enum(["all", "agent", "tool", "workflow"])
        .optional()
        .describe(
          'Which catalogue. "all" (default) is the general template list; the ' +
            "others are the per-entity catalogues.",
        ),
    },
    async ({ kind }) =>
      guard(async () =>
        jsonResult(
          await client.get(
            {
              all: "/api/v1/templates",
              agent: "/api/v1/agent-templates",
              tool: "/api/v1/tool-templates",
              workflow: "/api/v1/workflow-templates",
            }[kind ?? "all"],
          ),
        ),
      ),
  );

  server.tool(
    "read_template",
    "Read one template from the general catalogue by id — its full definition, " +
      "which is what you author a new entity from. Read-only.",
    { templateId: pathId.describe("The template's id, from list_templates.") },
    async ({ templateId }) =>
      guard(async () =>
        jsonResult(await client.get(`/api/v1/templates/${seg(templateId)}`)),
      ),
  );
}
