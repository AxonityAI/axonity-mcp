/**
 * Which knowledge an agent REACHES, and through what (axonity-mcp#188).
 *
 * Nobody could see this in one place, so the same questions came back: what is
 * "workspace knowledge", why does a table exist that nobody reads, is this
 * table live or configuration. Flow already holds every fact. This tool puts
 * them next to each other and computes nothing of its own:
 *
 * - `list_workflow_components` says what a workflow is made of, with per row
 *   `sources` (the step or part that brings it in), `publicationState` and
 *   `reach`;
 * - `list_agent_skills`, `list_agent_policies` and `list_agent_reference_docs`
 *   say through which link each piece reaches the agent (`linkSource`);
 * - a table says `versioning` (`config` or `live`) and its row count comes from
 *   `GET /data-tables/{id}/rows/count`.
 *
 * "Read by nobody" is only what is structurally true: a piece no link and no
 * step or tool leads to. The connector does not read function-tool code looking
 * for table names; that would be guessing, and every guess becomes an
 * exception. The answer says so itself (`notSeen`).
 *
 * Read-only: every call below is a GET.
 */

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import type { AxonityClient } from "../client.js";
import { guard, jsonResult } from "./result.js";
import { pathId, seg } from "../ids.js";

type Json = Record<string, unknown>;

const NOT_SEEN =
  "A function tool can read a table in its code; this reading does not see that. " +
  "Whether a skill is actually loaded in a run is the model's behaviour and shows in the runs, not in the links.";

const KNOWLEDGE = [
  { kind: "skill", path: "skills-v2", rowsKey: "skills" },
  { kind: "policy", path: "policies", rowsKey: "policies" },
  { kind: "reference_doc", path: "reference-docs", rowsKey: "references" },
] as const;

const asRows = (value: unknown): Json[] =>
  Array.isArray(value) ? value.filter((r): r is Json => typeof r === "object" && r !== null) : [];

const text = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);

const reason = (err: unknown): string => (err instanceof Error ? err.message : String(err));

interface KnowledgeRow {
  kind: string;
  id: string;
  name?: string;
  reachedVia: { agentId: string; linkSource: string | undefined }[];
  sources: string[];
  publicationState?: string;
  reach?: number;
}

interface TableRow {
  id: string;
  name?: string;
  viaTools: string[];
  sources: string[];
  publicationState?: string;
  reach?: number;
}

export function registerKnowledgeMapTools(server: McpServer, client: AxonityClient): void {
  server.tool(
    "read_agent_knowledge_map",
    "Which knowledge an agent or a workflow reaches — skills, policies, " +
      "reference docs and tables — and through what. Read-only. " +
      "\n\nPer skill, policy and reference doc: `reachedVia` is the link that " +
      "brings it to the agent (`linkSource`: the agent itself, the workflow, or " +
      "the whole workspace), and with a workflow `sources` names the step or " +
      "part that brings it in, with its `publicationState` and `reach`. " +
      "Per table: `versioning` (`config` or `live`), `rowCount`, and the tools " +
      "(`viaTools`) or steps (`sources`) that lead to it. A row count that " +
      "could not be read is `null` with `rowCountNote`; the rest of the " +
      "answer stays. " +
      "\n\n`unread` lists only what is structurally unlinked: a piece that no " +
      "link and no step or tool leads to, with the reason. `notSeen` states " +
      "what this reading cannot see — a function tool can read a table in its " +
      "code. " +
      "\n\nPass agentId for one agent on its own, workflowId for every agent " +
      "in that workflow, or both for that agent inside that workflow. An " +
      "unknown agent or workflow is an error.",
    {
      agentId: pathId.optional().describe("The agent's id."),
      workflowId: pathId
        .optional()
        .describe(
          "The workflow's id. With agentId: that agent as composed inside the " +
            "workflow. Without: every agent the workflow runs.",
        ),
    },
    async ({ agentId, workflowId }: { agentId?: string; workflowId?: string }) =>
      guard(async () => {
        if (!agentId && !workflowId) {
          throw new Error("Pass agentId, workflowId, or both: there is nothing to read the knowledge of.");
        }

        // An unknown agent or workflow is a 404 here, before anything is built.
        const agent = agentId ? await client.get<Json>(`/api/v1/agents/${seg(agentId)}`) : undefined;
        const components = workflowId
          ? asRows((await client.get<Json>(`/api/v1/workflows/${seg(workflowId)}/components`)).items)
          : [];

        const agentIds = agentId
          ? [agentId]
          : components.filter((c) => c.kind === "agent").map((c) => String(c.entityId));

        const knowledge = new Map<string, KnowledgeRow>();
        const tables = new Map<string, TableRow>();

        const knowledgeRow = (kind: string, id: string, name?: string): KnowledgeRow => {
          const key = `${kind}:${id}`;
          if (!knowledge.has(key)) knowledge.set(key, { kind, id, name, reachedVia: [], sources: [] });
          return knowledge.get(key)!;
        };
        const tableRow = (id: string, name?: string): TableRow => {
          if (!tables.has(id)) tables.set(id, { id, name, viaTools: [], sources: [] });
          return tables.get(id)!;
        };

        for (const c of components) {
          const id = String(c.entityId);
          const target =
            c.kind === "data_table"
              ? tableRow(id, text(c.name))
              : KNOWLEDGE.some((k) => k.kind === c.kind)
                ? knowledgeRow(String(c.kind), id, text(c.name))
                : undefined;
          if (!target) continue;
          target.sources = Array.isArray(c.sources) ? c.sources.map(String) : [];
          target.publicationState = text(c.publicationState);
          target.reach = typeof c.reach === "number" ? c.reach : undefined;
        }

        // What reaches each agent, through which link. With a workflow the
        // lists are the runtime view of that workflow.
        const lists = await Promise.all(
          agentIds.flatMap((id) =>
            KNOWLEDGE.map(async (k) => {
              const path = `/api/v1/agents/${seg(id)}/${k.path}`;
              const response = workflowId
                ? await client.get<Json>(path, { workflow_id: workflowId })
                : await client.get<Json>(path);
              return { agentId: id, k, rows: asRows(response[k.rowsKey]) };
            }),
          ),
        );
        for (const { agentId: owner, k, rows } of lists) {
          for (const row of rows) {
            const entry = knowledgeRow(k.kind, String(row.id), text(row.name));
            entry.reachedVia.push({ agentId: owner, linkSource: text(row.linkSource) });
          }
        }

        // The tables behind an agent's table tools: the tool names its table.
        if (agent) {
          const toolIds = Array.isArray(agent.toolIds) ? agent.toolIds.map(String) : [];
          const found = await Promise.all(
            toolIds.map(async (toolId) => {
              const tool = await client.get<Json>(`/api/v1/tools/${seg(toolId)}`);
              const impl = tool.implementation as Json | null | undefined;
              return { toolId, tableId: text(impl?.tableId) };
            }),
          );
          for (const { toolId, tableId } of found) {
            if (tableId) tableRow(tableId).viaTools.push(toolId);
          }
        }

        // One table's facts: a failing read leaves that field empty with a
        // note, never the whole answer.
        const tableFacts = await Promise.all(
          [...tables.values()].map(async (t) => {
            const notes: Json = {};
            let versioning: unknown = null;
            let name = t.name;
            try {
              const table = await client.get<Json>(`/api/v1/data-tables/${seg(t.id)}`);
              versioning = table.versioning ?? null;
              name = name ?? text(table.name);
            } catch (err) {
              notes.versioningNote = `Versioning not available: ${reason(err)}`;
            }
            let rowCount: unknown = null;
            try {
              rowCount = (await client.get<Json>(`/api/v1/data-tables/${seg(t.id)}/rows/count`)).count ?? null;
            } catch (err) {
              notes.rowCountNote = `Row count not available: ${reason(err)}`;
            }
            return { ...t, name, versioning, rowCount, ...notes };
          }),
        );

        const knowledgeRows = [...knowledge.values()];
        const unread = [
          ...knowledgeRows
            .filter((r) => r.reachedVia.length === 0 && r.sources.length === 0)
            .map((r) => ({ kind: r.kind, id: r.id, name: r.name, publicationState: r.publicationState })),
          ...tableFacts
            .filter((t) => t.viaTools.length === 0 && t.sources.length === 0)
            .map((t) => ({ kind: "data_table", id: t.id, name: t.name, publicationState: t.publicationState })),
        ].map((u) => ({
          ...u,
          why:
            "No link, step or tool leads to it" +
            (u.publicationState ? ` (publicationState: ${u.publicationState})` : "") +
            ".",
        }));

        return jsonResult({
          agentIds,
          workflowId: workflowId ?? null,
          knowledge: knowledgeRows,
          tables: tableFacts,
          unread,
          notSeen: NOT_SEEN,
        });
      }),
  );
}
