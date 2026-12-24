/**
 * `review_agent_architecture` — a read-only architecture check of one agent
 * (axonity-mcp#175, part 175a).
 *
 * Jonathan corrected a rule in the wrong layer, or too much code, again and
 * again, and only saw it in a screen. This tool puts what can be established
 * next to what needs a judgement:
 *
 * - **Findings** are facts, each from a field of Flow: a table that Flow names
 *   no reading place for (`GET /data-tables/{id}/reaches`, field `reads`),
 *   knowledge that hangs on the whole workspace
 *   (`GET /workspace/knowledge-choices`), a part whose name has the word "test"
 *   (the word-boundary rule of #174, `testNameNotices`, not copied here).
 * - **Material for the model's judgement**: the elements with their text and
 *   place ("one topic, one place") and every code element with its fixed fields,
 *   next to the rule of `CODE_RULE`. Whether two elements hold the same topic,
 *   and whether something needs interpretation, is itself interpretation: a word
 *   list or pattern that "recognised" it would be the very code the rule warns
 *   against. So the tool recognises nothing and decides nothing.
 * - **Flow placement**: the live size and name findings, verbatim from Flow.
 *   A missing or unreadable route is unavailable; no rule is copied here.
 *
 * Every call below is a GET; nothing is ever written.
 */

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

import type { AxonityClient } from "../client.js";
import { guard, jsonResult } from "./result.js";
import { pathId, seg } from "../ids.js";
import { CODE_RULE } from "./conventions.js";
import { KNOWLEDGE, NOT_SEEN, asRows, readAgentTools, reason, tableOfTool, text } from "./knowledgeMap.js";
import { testNameNotices } from "./testNames.js";

type Json = Record<string, unknown>;
type FlowPlacement = Json & { findings: Json[]; checked: Json[] };

/** What a check says when this deploy cannot give its facts. */
const UNAVAILABLE = "niet beschikbaar op deze deploy";

/** Live size and name findings from Flow (#190), optional on older deploys. */
export const AGENT_PLACEMENT_PATH = "/api/v1/authoring/agents/{agent_id}/placement";

/** The knowledge connected to the whole workspace, optional on older deploys. */
export const KNOWLEDGE_CHOICES_PATH = "/api/v1/workspace/knowledge-choices";

/** The tool types whose work is code. A table, query or connector tool is not read for its code. */
const CODE_TOOL_TYPES = new Set(["function", "validator", "evaluator"]);

interface StepRef {
  stepId: string;
  stepName: string;
}

interface Part {
  kind: string;
  id: string;
  name?: string;
}

const refOf = (step: Json): StepRef => ({ stepId: String(step.id), stepName: text(step.name) ?? "" });

/** The steps of a workflow document, and who each step goes to. */
function stepsOf(workflow: Json | undefined): { steps: Json[]; edges: Json[] } {
  const steps = ((workflow?.document as Json | undefined)?.steps ?? {}) as Json;
  return { steps: asRows(steps.all), edges: asRows(steps.edges) };
}

/** The agent's own steps: the ones that name it as owner. */
function ownedBy(agentId: string, steps: Json[]): Json[] {
  return steps.filter((step) =>
    asRows((step.contract as Json | undefined)?.owners).some((o) => o.type === "agent" && o.id === agentId),
  );
}

/** The tool ids a step names: in its tools, in its plan, or as the evaluator of a decision. */
function toolsNamedBy(step: Json): string[] {
  const contract = (step.contract ?? {}) as Json;
  const fromTools = Array.isArray((contract.tools as Json | undefined)?.toolIds)
    ? ((contract.tools as Json).toolIds as unknown[]).map(String)
    : [];
  const fromPlan = asRows(contract.activities).flatMap((a) => (typeof a.toolId === "string" ? [a.toolId] : []));
  const evaluator = text(((step.config ?? {}) as Json).toolId);
  return [...fromTools, ...fromPlan, ...(evaluator ? [evaluator] : [])];
}

/** A decision that branches with an evaluator instead of with the agent. */
function isEvaluatorDecision(step: Json): boolean {
  const config = (step.config ?? {}) as Json;
  return step.type === "decision" && config.evalMethod === "automation" && config.automationType === "evaluator";
}

type ReachVerdict =
  | { kind: "read" }
  | { kind: "not_read"; places: Json[] }
  | { kind: "unavailable"; why: string };

/** Every place Flow names for a table, over all pages, and whether one of them reads its rows. */
async function whoReads(client: AxonityClient, tableId: string): Promise<ReachVerdict> {
  const path = `/api/v1/data-tables/${seg(tableId)}/reaches`;
  const places: Json[] = [];
  let cursor: string | undefined;
  try {
    const seen = new Set<string>();
    while (true) {
      const answer = await client.get<Json>(path, cursor ? { cursor } : undefined);
      if (!Array.isArray(answer.items)) return { kind: "unavailable", why: "the answer has no list of places" };
      places.push(...asRows(answer.items));
      if (answer.nextCursor != null && typeof answer.nextCursor !== "string") {
        return { kind: "unavailable", why: "invalid reaches cursor; reading incomplete" };
      }
      const next = text(answer.nextCursor);
      if (!next) break;
      if (seen.has(next)) return { kind: "unavailable", why: "reaches cursor repeated; reading incomplete" };
      seen.add(next);
      cursor = next;
    }
  } catch (err) {
    return { kind: "unavailable", why: reason(err) };
  }
  // Flow says per place whether it reads (`reads`). A place without that field is an older Flow: the
  // tool does not guess from the tools' names who reads.
  if (places.some((p) => typeof p.reads !== "boolean")) {
    return { kind: "unavailable", why: "Flow does not say per place whether it reads (no `reads` field)" };
  }
  return places.some((p) => p.reads === true) ? { kind: "read" } : { kind: "not_read", places };
}

export function registerArchitectureCheckTools(server: McpServer, client: AxonityClient): void {
  server.tool(
    "review_agent_architecture",
    "A read-only architecture check of one agent. Pass agentId, and workflowId to " +
      "include the plan lines (activities) of that workflow's steps the agent owns and its decisions that " +
      "branch with an evaluator. Read-only: it never writes. " +
      "\n\n`findings` are facts: a table the agent's tools lead to for which Flow names no place that " +
      "reads its rows (`GET /data-tables/{id}/reaches`, with the places that exist); knowledge connected to " +
      "the whole workspace (`GET /workspace/knowledge-choices`); a part whose name has the word \"test\" " +
      "(a word of its own, not in \"latest\"). `noFindings` says when there are none, and `checked` names " +
      "the rules that were checked. " +
      "\n\n`material` is for the judgement of whoever reads the answer: `sameTopic` lists the skills, " +
      "policies, reference docs and plan lines with their text and place, and recognises no topic itself; " +
      "`code` lists every tool of type function, validator and evaluator, and every decision with an " +
      "evaluator, with name, type, description, the step that uses it and where its outcome goes, next to the " +
      "rule for the line between code and model, verbatim. Giving a finding per element, with the rule and the " +
      "reason, is for the reader of the answer. " +
      "\n\n`flowPlacement` gives the live Flow size and name check, with its findings and checked rules " +
      "verbatim; its findings also appear in `findings`. An empty result says the Flow check ran and found nothing. " +
      "`unavailable` names checks whose route is missing or unreadable on this deploy, including size and names: " +
      "they say \"" + UNAVAILABLE + "\" and the rest of the answer stays. No local size or name rules are kept. " +
      "An unknown agent or workflow is an error.",
    {
      agentId: pathId.describe("The agent's id."),
      workflowId: pathId
        .optional()
        .describe("The workflow's id. With it: that agent's plan lines and the evaluator decisions of the workflow."),
    },
    async ({ agentId, workflowId }: { agentId: string; workflowId?: string }) =>
      guard(async () => {
        // An unknown agent or workflow is an error here, before anything is built.
        const agent = await client.get<Json>(`/api/v1/agents/${seg(agentId)}`);
        const workflow = workflowId ? await client.get<Json>(`/api/v1/workflows/${seg(workflowId)}`) : undefined;
        const { steps, edges } = stepsOf(workflow);
        const notes: string[] = [];
        const unavailable: Json[] = [];
        let flowPlacement: FlowPlacement | undefined;
        try {
          const answer = await client.get<Json>(AGENT_PLACEMENT_PATH.replace("{agent_id}", seg(agentId)));
          if (!answer || !Array.isArray(answer.findings) || !Array.isArray(answer.checked)) {
            throw new Error("Flow placement answer has no findings or checked rules list");
          }
          flowPlacement = answer as FlowPlacement;
          if (answer.findings.length === 0) notes.push("Flow placement check ran and found no findings.");
        } catch (err) {
          for (const check of ["size_of_activities_skills_reference_docs", "names_in_a_skill_or_activity"]) {
            unavailable.push({ check, status: UNAVAILABLE, reason: reason(err) });
          }
        }

        // What the agent has: its knowledge, its tools, and what is connected to the whole workspace.
        const [lists, held, choices] = await Promise.all([
          Promise.all(
            KNOWLEDGE.map(async (k) => {
              const path = `/api/v1/agents/${seg(agentId)}/${k.path}`;
              try {
                const answer = workflowId
                  ? await client.get<Json>(path, { workflow_id: workflowId })
                  : await client.get<Json>(path);
                return { k, rows: asRows(answer[k.rowsKey]) };
              } catch (err) {
                notes.push(`${k.kind} list of the agent not available: ${reason(err)}`);
                return { k, rows: [] as Json[] };
              }
            }),
          ),
          (async () => {
            const ids = new Set(Array.isArray(agent.toolIds) ? agent.toolIds.map(String) : []);
            for (const boxId of Array.isArray(agent.toolboxIds) ? agent.toolboxIds.map(String) : []) {
              try {
                const published = await client.get<Json | null>(`/api/v1/toolboxes/${seg(boxId)}/versions/published`);
                const document = published?.document as Json | undefined;
                if (!Array.isArray(document?.toolIds)) throw new Error("published toolbox has no document with toolIds");
                document.toolIds.forEach((id) => ids.add(String(id)));
              } catch (err) {
                const why = `toolbox ${boxId} not available: ${reason(err)}`;
                notes.push(why);
                for (const check of ["code_versus_model", "table_not_read", "test_name"]) {
                  unavailable.push({ check, status: UNAVAILABLE, reason: why });
                }
              }
            }
            return readAgentTools(client, { toolIds: [...ids] }, notes);
          })(),
          client.get<Json>(KNOWLEDGE_CHOICES_PATH).then(
            (answer) => ({ answer }),
            (err: unknown) => ({ failure: reason(err) }),
          ),
        ]);

        // The tool of each evaluator decision that the agent does not hold itself.
        const decisions = steps.filter(isEvaluatorDecision);
        const heldIds = new Set(held.map((h) => h.toolId));
        const decisionTools = new Map<string, Json | undefined>();
        await Promise.all(
          decisions.flatMap((step) => {
            const toolId = text(((step.config ?? {}) as Json).toolId);
            if (!toolId || heldIds.has(toolId) || decisionTools.has(toolId)) return [];
            decisionTools.set(toolId, undefined);
            return [
              client.get<Json>(`/api/v1/tools/${seg(toolId)}`).then(
                (tool) => void decisionTools.set(toolId, tool),
                (err: unknown) => void notes.push(`tool ${toolId} not available: ${reason(err)}`),
              ),
            ];
          }),
        );

        const knowledgeRows = lists.flatMap(({ k, rows }) =>
          rows.map((row) => ({
            kind: k.kind as string,
            id: String(row.id),
            // A reference doc calls its name `title`.
            name: text(row.name) ?? text(row.title),
            text: text(row.bodyMd) ?? text(row.summary) ?? "",
            linkSource: text(row.linkSource),
          })),
        );

        // --- Findings: facts, each from a field of Flow. ---
        const findings: Json[] = [...(flowPlacement?.findings ?? [])];

        // A table nobody reads: the tables the agent's tools lead to, each asked of Flow.
        const tables = new Map<string, string[]>();
        for (const { toolId, tool } of held) {
          const tableId = tableOfTool(tool);
          if (tableId) tables.set(tableId, [...(tables.get(tableId) ?? []), toolId]);
        }
        const tableNames = new Map<string, string | undefined>();
        const verdicts = await Promise.all(
          [...tables.keys()].map(async (tableId) => {
            const [verdict, name] = await Promise.all([
              whoReads(client, tableId),
              client.get<Json>(`/api/v1/data-tables/${seg(tableId)}`).then(
                (table) => text(table.name),
                () => undefined,
              ),
            ]);
            tableNames.set(tableId, name);
            return { tableId, verdict };
          }),
        );
        const unreadable = verdicts.filter((v) => v.verdict.kind === "unavailable");
        for (const { tableId, verdict } of verdicts) {
          if (verdict.kind !== "not_read") continue;
          findings.push({
            rule: "table_not_read",
            kind: "table",
            id: tableId,
            name: tableNames.get(tableId),
            viaTools: tables.get(tableId),
            message: "Flow noemt voor deze lezer geen plek die deze tabel leest",
            places: verdict.places.map((p) => ({
              entityType: p.entityType,
              name: p.name,
              how: p.how,
              access: p.access,
              where: p.where,
              namedIn: p.namedIn,
            })),
            notSeen: NOT_SEEN,
          });
        }
        if (unreadable.length > 0) {
          unavailable.push({
            check: "table_not_read",
            status: UNAVAILABLE,
            tables: unreadable.map((v) => v.tableId),
            reason: [...new Set(unreadable.map((v) => (v.verdict as { why: string }).why))].join("; "),
          });
        }

        // Knowledge on the whole workspace: every connection in `choices`.
        if ("failure" in choices) {
          unavailable.push({ check: "workspace_knowledge", status: UNAVAILABLE, reason: choices.failure });
        } else {
          const byKind = ((choices.answer.choices ?? {}) as Json);
          for (const k of KNOWLEDGE) {
            for (const choice of asRows(byKind[k.kind])) {
              const id = String(choice.id);
              findings.push({
                rule: "workspace_knowledge",
                kind: k.kind,
                id,
                name: knowledgeRows.find((r) => r.kind === k.kind && r.id === id)?.name,
                message: "This knowledge is connected to the whole workspace, so it reaches every agent.",
              });
            }
          }
        }

        // A part with the word "test" in its name, by the rule of #174.
        const parts: Part[] = [
          { kind: "agent", id: agentId, name: text(agent.name) },
          ...knowledgeRows.map((r) => ({ kind: r.kind, id: r.id, name: r.name })),
          ...held.map(({ toolId, tool }) => ({ kind: "tool", id: toolId, name: text(tool?.name) })),
          ...[...tables.keys()].map((id) => ({ kind: "table", id, name: tableNames.get(id) })),
          ...(workflow
            ? [
                { kind: "workflow", id: String(workflowId), name: text(workflow.name) },
                ...steps.map((s) => ({ kind: "step", id: String(s.id), name: text(s.name) })),
              ]
            : []),
        ];
        const seen = new Set<string>();
        for (const part of parts) {
          const key = `${part.kind}:${part.id}`;
          if (seen.has(key) || testNameNotices([part.name]).length === 0) continue;
          seen.add(key);
          findings.push({
            rule: "test_name",
            kind: part.kind,
            id: part.id,
            name: part.name,
            message:
              `The name "${part.name}" has the word "test" in it. A real name needs no change; a part made for ` +
              "testing is renamed, or cleaned up when the test is done.",
          });
        }

        // --- Material for the judgement of the model. ---
        const elements: Json[] = knowledgeRows.map((r) => ({
          kind: r.kind,
          id: r.id,
          name: r.name,
          text: r.text,
          place: `${r.kind} linked to the agent (linkSource ${r.linkSource ?? "unknown"})`,
        }));
        for (const step of ownedBy(agentId, steps)) {
          asRows((step.contract as Json | undefined)?.activities).forEach((activity, i) => {
            elements.push({
              kind: "activity",
              id: text(activity.id) ?? `${String(step.id)}#${i + 1}`,
              name: text(activity.label) ?? text(step.name),
              text: text(activity.text) ?? text(activity.label) ?? "",
              place: `activity ${i + 1} of step "${text(step.name) ?? ""}" (${String(step.id)})`,
            });
          });
        }

        const nameOfStep = (id: unknown): StepRef => {
          const step = steps.find((s) => s.id === id);
          return { stepId: String(id), stepName: text(step?.name) ?? "" };
        };
        const outcomeOf = (users: Json[]): StepRef[] => {
          const targets: StepRef[] = [];
          for (const user of users) {
            for (const edge of edges.filter((e) => e.from === user.id)) {
              const target = nameOfStep(edge.to);
              if (!targets.some((t) => t.stepId === target.stepId)) targets.push(target);
            }
          }
          return targets;
        };

        const codeElements: Json[] = [];
        for (const { toolId, tool } of held) {
          if (!tool || !CODE_TOOL_TYPES.has(String(tool.type))) continue;
          const users = steps.filter((s) => {
            const tools = (s.contract as Json | undefined)?.tools as Json | undefined;
            const inherits = ownedBy(agentId, [s]).length > 0 && tools?.mode !== "custom";
            return inherits || toolsNamedBy(s).includes(toolId);
          });
          codeElements.push({
            kind: "tool",
            id: toolId,
            name: text(tool.name),
            type: tool.type,
            description: text(tool.description) ?? null,
            usedBy: users.map(refOf),
            outcomeGoesTo: outcomeOf(users),
          });
        }
        for (const step of decisions) {
          const config = (step.config ?? {}) as Json;
          const toolId = text(config.toolId);
          const tool = toolId ? (heldIds.has(toolId) ? held.find((h) => h.toolId === toolId)?.tool : decisionTools.get(toolId)) : undefined;
          codeElements.push({
            kind: "decision",
            id: String(step.id),
            name: text(step.name),
            type: "evaluator",
            description: text(tool?.description) ?? (text(config.evaluatorBuiltin) ? `built-in evaluator ${String(config.evaluatorBuiltin)}` : null),
            usedBy: [refOf(step)],
            outcomeGoesTo: outcomeOf([step]),
          });
        }

        const checks = [
          { id: "size_of_activities_skills_reference_docs", done: !!flowPlacement },
          { id: "names_in_a_skill_or_activity", done: !!flowPlacement },
          { id: "table_not_read", done: !unavailable.some((u) => u.check === "table_not_read") },
          { id: "workspace_knowledge", done: !unavailable.some((u) => u.check === "workspace_knowledge") },
          { id: "test_name", done: !unavailable.some((u) => u.check === "test_name") },
          { id: "same_topic_in_two_elements", done: true },
          { id: "code_versus_model", done: !unavailable.some((u) => u.check === "code_versus_model") },
        ];

        return jsonResult({
          agentId,
          agentName: text(agent.name) ?? null,
          workflowId: workflowId ?? null,
          findings,
          ...(flowPlacement ? { flowPlacement } : {}),
          noFindings: findings.length === 0,
          checked: checks.filter((c) => c.done).map((c) => c.id),
          unavailable,
          material: {
            sameTopic: {
              rule: "One topic, one place (the placement rules of this deploy, \"One topic, one place\")",
              note:
                "The elements with their text and place. Whether two of them hold the same topic is for the " +
                "model to judge; this list recognises no topic.",
              elements,
            },
            code: {
              rule: CODE_RULE,
              status: unavailable.some((u) => u.check === "code_versus_model") ? UNAVAILABLE : "oordeel van het model nodig",
              elements: codeElements,
              ...(codeElements.length === 0 && !unavailable.some((u) => u.check === "code_versus_model") ? { note: "The agent has no code elements to judge." } : {}),
            },
          },
          notes,
        });
      }),
  );
}
