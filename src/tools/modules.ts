/** Generic module settings (axonity-flow#1826, R1). The API owns the
 * manifest, permissions, resolution, revisions and atomic writes. */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import type { AxonityClient } from "../client.js";
import { guard, jsonResult } from "./result.js";
import { pathId, seg } from "../ids.js";

const id = pathId.describe("Module identifier — the id returned by list_modules.");
const key = z.string().describe("Setting key — a field key from read_module_settings_schema.");
const expectedRevision = z.string().nullable().describe(
  "Expected revision — the field's revision from read_module_settings, including an inherited " +
  "field's tombstone revision. Send null only if this context has never had a value.",
);
const change = z.discriminatedUnion("operation", [
  z.object({
    key,
    operation: z.literal("set").describe("Set a workspace override."),
    // z.unknown() alone accepts a missing key. Explicit null is a value;
    // undefined is not JSON and must never become an omitted value on the wire.
    value: z.unknown().refine((v) => v !== undefined, "Set requires an explicit value.").describe(
      "Setting value — a JSON value matching the live field schema; null is an explicit value.",
    ),
    expectedRevision,
    locked: z.boolean().optional().describe(
      "Own lock — set or clear this workspace override's lock when the field permits it. " +
      "Omit to preserve its own lock; a first override starts unlocked.",
    ),
  }).strict(),
  z.object({
    key,
    operation: z.literal("inherit").describe("Remove this context's override and own lock."),
    expectedRevision,
  }).strict(),
  z.object({
    key,
    operation: z.literal("follow_deploy").describe(
      "Use the server's latest deployed value and preserve this context's own lock.",
    ),
    expectedRevision,
  }).strict(),
]);

const SETTINGS_RESPONSE =
  "Returns the workspace settings object {moduleId, level, subjectId, fields}. " +
  "Each field is {key, revision, hasOverride, value, effectiveIsSet, effectiveValue, " +
  "sourceLevel, locked, ownLocked, followsDeploy, hasDeployment, deploymentValue, " +
  "mayWrite, writeNeedsApproval, roleConflict, needsChoice, sources, via, changedAt, actorLabel}. " +
  "hasOverride distinguishes no workspace override from an explicit null value; " +
  "effectiveIsSet distinguishes no effective value from an effective JSON null. " +
  "hasDeployment says whether deploymentValue exists. locked is the effective lock; " +
  "ownLocked belongs to this workspace context. mayWrite reports current write " +
  "permission; writeNeedsApproval is true when a write through a token is only a " +
  "proposal a person approves (the field's `token` is `approval`); " +
  "roleConflict and needsChoice report resolution state. " +
  "sources is a list of {level, subjectId, value, locked, via, changedAt, actorLabel} " +
  "records filtered by the server for this caller. via, changedAt and actorLabel " +
  "are filled in by the server and may be null. ";

export function registerModuleTools(server: McpServer, client: AxonityClient): void {
  server.tool(
    "list_modules",
    "List the workspace's modules. Returns a Page object with items (module records " +
      "including id, label, description, enabled, ownEnabled, emergencyStopped, alwaysOn, " +
      "source, parent, dependsOn, navigation, shellSlots, surface and settings), " +
      "nextCursor, pageSize and hasMore. ownEnabled is the saved workspace choice; " +
      "enabled is effective availability and emergencyStopped is the installation " +
      "emergency-stop state. This is one page: pass nextCursor as " +
      "cursor until it is null to read every module. The backend chooses the default " +
      "page size when limit is omitted.",
    {
      limit: z.number().int().optional().describe("Page size — optional number of modules requested."),
      cursor: z.string().optional().describe("Next page cursor — the previous response's nextCursor."),
    },
    async ({ limit, cursor }) => guard(async () =>
      jsonResult(await client.get("/api/v1/modules", { limit, cursor }))),
  );

  server.tool(
    "read_module_settings_schema",
    "Read the module's live setting-field schema before changing settings. Returns " +
      "{moduleId, fields, rights}. fields is a list of {key, kind, label, description, " +
      "group, levels, right, lockable, perEnvironment, staysHome, token, " +
      "agentReadsText, to, rolesCombine, default, hasDefault, choiceOptions, " +
      "choiceLabels, fields, item, itemSelectedBy}. kind and " +
      "label describe the value type and human name; hasDefault distinguishes an " +
      "absent default from JSON null. group is the heading a screen shows the " +
      "setting under, and choiceLabels the label it shows for an option (the " +
      "stored value is always the option, never the label). itemSelectedBy, on a list, names the start-input key whose value picks the one item a run reads. token says what a token " +
      "may do with that setting when it writes it: `allow` (the default) — the " +
      "token writes it, within its owner's rights and its scope; `approval` — the " +
      "token only PROPOSES the write: update_module_settings answers 202 and a " +
      "person approves it in Axonity (Approvals → Admin requests), Mail's " +
      "mailboxes are such a field; `deny` — no token writes it, a personal token of " +
      "an administrator included, and a person changes it in Axonity. Reading it " +
      "is unchanged in all three. fields and item describe " +
      "nested object/list " +
      "values with {name, kind, label, description, required, agentReadsText, " +
      "choiceOptions, choiceLabels, to, fields, item}. rights is a list of {id, role}. The server filters what " +
      "this caller may discover; this " +
      "reads the schema, not personal setting values. Use its field definitions to " +
      "choose valid values instead of assuming module-specific keys.",
    { id },
    async ({ id }) => guard(async () =>
      jsonResult(await client.get(`/api/v1/modules/${seg(id)}/settings/schema`))),
  );

  server.tool(
    "read_module_settings",
    "Read module settings at workspace level. " + SETTINGS_RESPONSE +
      "Read this before update_module_settings and reuse each changed field's revision. " +
      "This tool has no installation, role, user or personal-resolution selector.",
    { id },
    async ({ id }) => guard(async () =>
      jsonResult(await client.get(`/api/v1/modules/${seg(id)}/settings`, { level: "workspace" }))),
  );

  server.tool(
    "update_module_settings",
    "Save module settings at workspace level in one atomic request. Read " +
      "read_module_settings_schema and read_module_settings first. changes is a list " +
      "of {key, operation, expectedRevision, value?, locked?}: set requires value and " +
      "optionally locked; inherit and follow_deploy accept neither value nor locked. " +
      "expectedRevision is required for every change. inherit removes the workspace " +
      "override and own lock; follow_deploy uses the server's latest deployed value " +
      "and preserves the own lock. The backend validates field rights, levels, locks " +
      "and revisions, rejects duplicate keys, and derives who made the change, and through which route, from " +
      "the authenticated request. Who may write: a service token needs the author scope AND an " +
      "owner who is an administrator of this workspace right now (checked live on " +
      "every call, so a member's author token is refused, for writing and for " +
      "proposing alike); a personal token also needs an owner who is an administrator; a personal " +
      "token writes with that person's rights, needs the token's 'Run actions' choice, and " +
      "the save is recorded under that person. " +
      "Either can write permitted workspace fields, including admin-classified fields, " +
      "within what each field's `token` says (read_module_settings_schema): `allow` " +
      "writes it; `approval` does NOT write it — the call answers 202 and the text " +
      "starts NOT DONE YET with an approval id, a person approves in Axonity " +
      "(Approvals → Admin requests), and you poll get_action_approval and never repeat " +
      "the call (a second identical request returns the same approval); `deny`: no " +
      "token writes that one, a personal token of an administrator included, and a " +
      "person changes it in Axonity. A whole PATCH is ONE request when any change in " +
      "it needs approval: nothing is applied until it is approved, and then all of it. " +
      "The patch is checked before a request is made: a field that is wrong is a 422 " +
      "that names it, e.g. `mailboxes[0].address: <reason>` — fix that field and send " +
      "again; no request exists then. " +
      "Only the workspace level is written here: installation, role and personal settings " +
      "are changed by a person in Axonity in the browser, never through a token. " +
      "A stale revision is refused: reread settings before deciding what to save. " +
      SETTINGS_RESPONSE,
    {
      id,
      changes: z.array(change).describe(
        "Setting changes — list of {key, operation, expectedRevision, value?, locked?}. " +
        "set requires value; only set accepts locked. inherit and follow_deploy carry " +
        "key, operation and expectedRevision only. Unknown change fields are refused.",
      ),
    },
    async ({ id, changes }) => guard(async () =>
      jsonResult(await client.patch(
        `/api/v1/modules/${seg(id)}/settings`, { changes }, { level: "workspace" },
      ))),
  );

  server.tool(
    "request_module_enable",
    "Ask for a module to be switched ON in this workspace — and only on: a " +
      "module is never switched off, deleted or reconfigured through this tool. " +
      "Use it when a workflow needs a module that is off (e.g. the Reader " +
      "module for `document_reading`; list_modules shows `enabled`). Sends " +
      "`PUT /api/v1/modules/{id}/enabled` with `{ enabled: true }`." +
      "\n\nWHAT HAPPENS depends on what comes back — read it. A text that starts " +
      "NOT DONE YET (`pending_approval`, the normal case): nothing is switched " +
      "yet; a PERSON " +
      "decides in Axonity (Approvals → Admin requests) — for a PLATFORM module " +
      "such as Reader that person must be a platform administrator, for a " +
      "workspace plug-in the workspace administrator. Poll get_action_approval " +
      "and never repeat the call (the same request returns the same approval); " +
      "tell your human plainly that they have to decide it. `status: approved`: the " +
      "environment allows its tokens to do this themselves " +
      "(`token_self_publish`, off by default and never on in a protected " +
      "environment), so the module is already on — check it with list_modules. " +
      "For a platform module that also needs the token's owner to be a " +
      "platform administrator; otherwise it stays pending." +
      "\n\nNeeds a personal token with the `Run actions` choice whose owner is " +
      "a workspace administrator.",
    { id },
    async ({ id }) => guard(async () =>
      jsonResult(await client.put(`/api/v1/modules/${seg(id)}/enabled`, { enabled: true }))),
  );
}
