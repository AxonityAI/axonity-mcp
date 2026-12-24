/**
 * Whether a tool only reads or also writes (#3693), as the MCP protocol's
 * tool annotations: `readOnlyHint` for a tool that changes nothing,
 * `destructiveHint` for every other one. A client groups the two itself
 * (Claude: read-only and write/delete) and asks before a write; the hints are
 * the server's claim, never a permission.
 *
 * The classification is by bewerking, not by guessing from a name:
 *
 * - the generator's list and read bewerkingen (`list_x`, `read_x`,
 *   `read_x_published`, `list_x_versions`, `list_deleted_x`) read — that set
 *   is derived from the entity tables (`index.ts`), the one source, so a new
 *   kind follows its bewerking automatically;
 * - every other bewerking writes, and so does every tool the classifier does
 *   not know: an unclassified write landing in the read group is the one
 *   mistake this exists to prevent, so the default is the write side;
 * - each tool the generator does not make has its own rule in `SPECIAL_RULES`
 *   below — one line per tool, decided by what the tool does, not by its name.
 *
 * A special tool is read only when it changes nothing and every route it
 * calls is a GET (`routesPerTool`), or the one route it shares with the
 * leestool: a read that takes its filter in a body. Those two routes are
 * `POST /api/v1/measures/rows` (`list_measure_rows`) and
 * `POST /api/v1/tools/{tool_id}/execute-connector-read`
 * (`read_stored_connector`; the backend refuses a connector that is not
 * `reads`, axonity-flow#3694). test/toolAnnotations.test.ts holds that line.
 *
 * The annotations travel as the fourth argument of `server.tool(...)`, the
 * SDK's own overload (`tool(name, description, schema, annotations, handler)`,
 * @modelcontextprotocol/sdk 1.32.2 — the variadic `tool()` never sets `_meta`,
 * so nothing else rides along). `withToolAnnotations` adds them where the
 * local server is built; `recordTools` stores them for the hosted connector
 * and `replay` (http.ts) passes them back through the same layers.
 */

import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";

import type { ToolRegistrar } from "./toolInput.js";
// A cycle (index.ts wraps with the layer below), safe because this module
// reads the entity tables only inside `generatedReading`, never while the
// module loads — the same pattern as contract.ts ↔ routeClasses.ts.
import { ENTITIES, VERSIONED } from "./index.js";

/** A tool that changes nothing. Declared on both hints, as the connector checklist asks. */
export const READS: ToolAnnotations = { readOnlyHint: true, destructiveHint: false };

/** Every other tool: it modifies, so a client asks first. */
export const WRITES: ToolAnnotations = { readOnlyHint: false, destructiveHint: true };

/**
 * The rule of each tool the generator does not make, one line per tool.
 * A line may only say READS for a tool that changes nothing and calls only
 * GET routes (or the one body-taking read route of its own); the coverage
 * test fails when a new special tool arrives without a line, so the decision
 * is made then, not silently.
 */
export const SPECIAL_RULES: Record<string, ToolAnnotations> = {
  // — Reads: list, read and get bewerkingen, and the tools beside them that only read —
  axonity_conventions: READS,
  axonity_semantic_conventions: READS,
  check_release_readiness: READS,
  count_data_table_rows: READS,
  export_task_queue: READS,
  find_capability: READS,
  get_action_approval: READS,
  get_entity_authoring_contract: READS,
  get_flow_app_authoring_contract: READS,
  get_flow_app_starter: READS,
  get_measure_formula_spec: READS,
  get_publish_approval: READS,
  get_publish_release: READS,
  get_workflow_authoring_spec: READS,
  list_action_approvals: READS,
  list_agent_policies: READS,
  list_agent_reference_docs: READS,
  list_agent_skills: READS,
  list_all_cron_schedules: READS,
  list_application_knowledge: READS,
  list_application_knowledge_versions: READS,
  list_archived_facts: READS,
  list_audiences: READS,
  list_audit_events: READS,
  list_callable_workflows: READS,
  list_company_versions: READS,
  list_concept_links: READS,
  list_concepts: READS,
  list_conditional_triggers: READS,
  list_conversations: READS,
  list_cron_schedules: READS,
  list_data_source_drivers: READS,
  list_data_table_rows: READS,
  list_data_table_tools: READS,
  list_dependent_agents: READS,
  list_environment_webhook_triggers: READS,
  list_executor_commands: READS,
  list_executors: READS,
  list_flow_app_status: READS,
  list_flow_step_prompts: READS,
  list_in_flight_runs: READS,
  list_knowledge_topics: READS,
  list_knowledge_tree: READS,
  list_measure_influences: READS,
  list_measure_live_versions: READS,
  list_measure_rows: READS,
  list_method_step_prompts: READS,
  list_modules: READS,
  list_publish_approvals: READS,
  list_publish_releases: READS,
  list_query_live_versions: READS,
  list_related_topics: READS,
  list_roles: READS,
  list_run_items: READS,
  list_run_session_memory: READS,
  list_run_tasks: READS,
  list_runs: READS,
  list_secrets: READS,
  list_system_tools: READS,
  list_task_queue: READS,
  list_templates: READS,
  list_tenant_conditional_triggers: READS,
  list_todo_steps: READS,
  list_tool_packages: READS,
  list_toolbox_agents: READS,
  list_toolbox_dependent_tools: READS,
  list_toolboxes: READS,
  list_topic_facts: READS,
  list_trash: READS,
  list_users: READS,
  list_webhook_triggers: READS,
  list_wildcard_prompts: READS,
  list_workflow_components: READS,
  list_workflow_reference_docs: READS,
  list_workflow_runs: READS,
  list_workflow_skills: READS,
  list_workflows_using: READS,
  publish_approvals_summary: READS,
  read_agent_knowledge_map: READS,
  read_agent_persona: READS,
  read_application_executors: READS,
  read_audience: READS,
  read_company: READS,
  read_company_published: READS,
  read_company_version: READS,
  read_concurrency_status: READS,
  read_concurrent_run_cap: READS,
  read_data_source_schema: READS,
  read_deploy_contract: READS,
  read_executor: READS,
  read_executor_applications: READS,
  read_fact: READS,
  read_flow_prompt_stacks: READS,
  read_for_each_rate: READS,
  read_measure: READS,
  read_measure_design: READS,
  read_measure_tree: READS,
  read_member_roles: READS,
  read_method_prompt_stacks: READS,
  read_method_used_by: READS,
  read_model_gaps: READS,
  read_model_overview: READS,
  read_model_tier_map: READS,
  read_module_settings: READS,
  read_module_settings_schema: READS,
  read_query_usage: READS,
  read_queue_overview: READS,
  read_role: READS,
  read_run: READS,
  read_run_cost: READS,
  read_run_for_each_progress: READS,
  read_run_invocation_messages: READS,
  read_run_items_summary: READS,
  read_run_outline: READS,
  read_run_outline_items: READS,
  read_run_session_memory_file: READS,
  read_run_trace: READS,
  read_run_value: READS,
  read_run_waiting_on: READS,
  read_runs_summary: READS,
  read_secret: READS,
  read_secret_used_by: READS,
  read_source: READS,
  read_stored_connector: READS,
  read_task_queue_item: READS,
  read_task_queue_summary: READS,
  read_template: READS,
  read_tool_used_by: READS,
  read_workflow_prompt_stacks: READS,
  read_workflow_trigger_parameters: READS,
  review_agent_architecture: READS,
  search_knowledge_graph: READS,
  trash_summary: READS,

  // — Writes: everything else the generator does not make —
  add_data_table_row: WRITES,
  analyze_workflow_reachable_outputs: WRITES,
  answer_run_question: WRITES,
  apply_company_mutation: WRITES,
  apply_workflow_mutations: WRITES,
  archive_fact: WRITES,
  archive_run: WRITES,
  assign_tool_toolbox: WRITES,
  attach_policy_to_agent: WRITES,
  attach_prompt_snippet_to_flow_step: WRITES,
  attach_prompt_snippet_to_method_step: WRITES,
  attach_reference_to_agent: WRITES,
  attach_reference_to_workflow: WRITES,
  attach_skill_to_agent: WRITES,
  attach_skill_to_workflow: WRITES,
  bulk_archive_runs: WRITES,
  bulk_delete_runs: WRITES,
  bulk_delete_workflows: WRITES,
  cancel_run: WRITES,
  check_flow_app_manifest: WRITES,
  clone_flow: WRITES,
  clone_method: WRITES,
  clone_prompt_snippet: WRITES,
  complete_run_step: WRITES,
  confirm_fact: WRITES,
  confirm_run_input_upload: WRITES,
  correct_fact: WRITES,
  create_agent_persona: WRITES,
  create_company_from_template: WRITES,
  create_company_major_version: WRITES,
  create_concept: WRITES,
  create_concept_relationship: WRITES,
  create_conditional_trigger: WRITES,
  create_connector: WRITES,
  create_cron_schedule: WRITES,
  create_toolbox: WRITES,
  create_webhook_trigger: WRITES,
  delete_concept: WRITES,
  delete_concept_relationship: WRITES,
  delete_conditional_trigger: WRITES,
  delete_cron_schedule: WRITES,
  delete_data_table_row: WRITES,
  delete_run: WRITES,
  delete_toolbox: WRITES,
  delete_webhook_trigger: WRITES,
  detach_policy_from_agent: WRITES,
  detach_prompt_snippet_from_flow_step: WRITES,
  detach_prompt_snippet_from_method_step: WRITES,
  detach_reference_from_agent: WRITES,
  detach_reference_from_workflow: WRITES,
  detach_skill_from_agent: WRITES,
  detach_skill_from_workflow: WRITES,
  discard_company_draft: WRITES,
  dry_run_tool: WRITES,
  duplicate_dashboard: WRITES,
  duplicate_workflow_component: WRITES,
  ensure_company_major_version: WRITES,
  execute_stored_connector: WRITES,
  execute_tool: WRITES,
  forget_application_knowledge: WRITES,
  format_tool_code: WRITES,
  give_right_version: WRITES,
  link_concept: WRITES,
  link_measures: WRITES,
  name_company_major_version: WRITES,
  query_data_source: WRITES,
  query_measures: WRITES,
  reconcile_cron_schedules: WRITES,
  refresh_data_table: WRITES,
  reject_fact: WRITES,
  relabel_fact: WRITES,
  reorder_flow_step_prompts: WRITES,
  reorder_method_step_prompts: WRITES,
  replace_workflow_document: WRITES,
  request_module_enable: WRITES,
  request_publish_bulk: WRITES,
  request_publish_company: WRITES,
  request_publish_release: WRITES,
  request_run_input_upload: WRITES,
  restore_application_knowledge: WRITES,
  restore_company_version: WRITES,
  restore_fact: WRITES,
  rotate_webhook_trigger: WRITES,
  run_cron_schedule_now: WRITES,
  send_run_message: WRITES,
  set_agent_team: WRITES,
  set_application_executors: WRITES,
  set_cron_schedule_enabled: WRITES,
  set_toolbox_auth: WRITES,
  set_toolbox_tools: WRITES,
  start_conversation: WRITES,
  start_workflow_run: WRITES,
  test_data_source: WRITES,
  test_query: WRITES,
  unarchive_run: WRITES,
  unlink_concept: WRITES,
  unlink_measures: WRITES,
  unpublish_workflow: WRITES,
  update_company: WRITES,
  update_concept: WRITES,
  update_conditional_trigger: WRITES,
  update_connector: WRITES,
  update_data_table_row: WRITES,
  update_flow_step_prompt: WRITES,
  update_measure_influence: WRITES,
  update_method_step_prompt: WRITES,
  update_module_settings: WRITES,
  update_toolbox: WRITES,
  upload_run_input_file: WRITES,
  validate_flow_app_manifest: WRITES,
  validate_measure: WRITES,
  validate_tool_code: WRITES,
  validate_workflow: WRITES,
  verify_table_relationship: WRITES,
  write_application_knowledge: WRITES,
};

/** The generator's reading bewerkingen, derived from the entity tables (the one source). */
const buildGeneratedReading = (): Set<string> => {
  const names = new Set<string>();
  const words = (singular: string, former?: string) => [singular, ...(former ? [former] : [])];
  for (const def of ENTITIES) {
    for (const word of words(def.singular, def.formerSingular)) {
      const plural = word === def.singular ? (def.plural ?? `${def.singular}s`) : `${word}s`;
      names.add(`read_${word}`);
      names.add(`list_${plural}`);
      names.add(`list_deleted_${plural}`);
    }
  }
  for (const def of VERSIONED) {
    for (const word of words(def.singular, def.formerSingular)) {
      names.add(`read_${word}_published`);
      names.add(`read_${word}_version`);
      names.add(`list_${word}_versions`);
      names.add(`list_deleted_${word}_versions`);
    }
  }
  return names;
};

/** The tables are constants, so the set is built once, on the first question. */
let generatedReadingSet: Set<string> | undefined;

/** The annotations of a tool: its own rule, its bewerking, or the write side. */
export function annotationsFor(name: string): ToolAnnotations {
  const special = SPECIAL_RULES[name];
  if (special) return special;
  generatedReadingSet ??= buildGeneratedReading();
  return generatedReadingSet.has(name) ? READS : WRITES;
}

/** An annotations object: primitive values and at least one hint, so never an (empty) schema. */
export const isAnnotations = (value: unknown): value is ToolAnnotations =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  Object.values(value).every((entry) => typeof entry !== "object" || entry === null) &&
  Object.keys(value).some((key) => key === "title" || key.endsWith("Hint"));

/**
 * The registration layer that carries the annotations: one `server.tool`
 * surface that states each tool's rule between its schema and its handler,
 * and leaves a call that already carries annotations as it is (the hosted
 * `replay` hands back what `recordTools` stored).
 */
export function withToolAnnotations(server: ToolRegistrar): ToolRegistrar {
  const register = server.tool as unknown as (...args: unknown[]) => unknown;
  const tool = (name: string, ...rest: unknown[]) => {
    const last = rest.length - 1;
    if (last >= 0 && typeof rest[last] === "function" && !isAnnotations(rest[last - 1])) {
      return register.call(server, name, ...rest.slice(0, last), annotationsFor(name), rest[last]);
    }
    return register.call(server, name, ...rest);
  };
  return { tool: tool as ToolRegistrar["tool"] };
}
