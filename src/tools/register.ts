/**
 * Registers the read/draft/update/lifecycle MCP tools for one Axonity entity type.
 *
 * Every entity gets the same verbs the internal Builder team has, minus direct
 * publish:
 *   list_<plural>     — GET    <basePath>
 *   read_<entity>     — GET    <basePath>/{id}
 *   create_<entity>   — POST   <basePath>              (a new draft)
 *   update_<entity>   — PUT|PATCH <basePath>/{id}       (read-then-write)
 *   delete_<entity>   — DELETE <basePath>/{id}          (soft-delete, recoverable)
 *   restore_<entity>  — POST   <basePath>/{id}/restore  (undo a delete)
 *   archive_<entity> / unarchive_<entity> — POST <basePath>/{id}/archive|unarchive
 *   list_deleted_<plural> — restore candidates
 *   discard_<entity>_draft — reset the draft to the last published state
 *
 * The connector stays thin: entity fields pass through as JSON and the backend
 * validates them (a structured error names the offending field — see errors.ts).
 * Updates carry `expectedVersion` in the body so a stale write 409s rather than
 * clobbering. Deletes carry it as a QUERY param instead, and the key's spelling
 * is not uniform across entities (`deleteVersionParam` on `EntityDef` says which).
 *
 * `request_publish_*` never publishes — it creates a pending approval a human
 * decides in Axonity.
 */

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import type { AxonityClient } from "../client.js";
import {
  ArchiveRefusedInUseError,
  ArchiveRefusedPublishedError,
  AxonityApiError,
} from "../errors.js";
import { currentSpelling, defineTool, formerName } from "./aliases.js";
import { guard, jsonResult } from "./result.js";
import { withReadinessVerdict, READINESS_NOTE } from "./readiness.js";
import { NOTICES_NOTE, nameOfWrite, withTestNameNotices } from "./testNames.js";
import {
  refuseWhileObjectWarns,
  refuseWhileWorkflowWarns,
  READ_THE_STATUS,
  WARNING_HOLDS_BACK,
} from "./warningGate.js";
import { type VersionedEntity, publishedRoute } from "./versions.js";
import { WORKFLOW_VALIDATION_NOTE, withCatalogVerdict } from "./workflowMutations.js";
import { pathId, seg } from "../ids.js";

/** A required literal — an agent cannot satisfy it by filling in a default. */
const CONFIRM = z
  .literal(true)
  .describe("Must be true. Acknowledges you understand this is destructive.");

/**
 * One narrowing a `list_<plural>` route accepts.
 *
 * Filtering in the QUERY is not the same as filtering the answer: the backend
 * applies it before the rows come back, so "which policies are tenant-scoped"
 * is one call rather than a fetch-everything-and-sift — and on the paged routes
 * it is the difference between an answer and page one of an answer.
 *
 * `arg` is the camelCase name the tool takes; `query` is the spelling the route
 * declares, which is snake_case on some routes and camelCase on others. That
 * inconsistency is real and is exactly what a caller should not have to know.
 */
export interface ListFilter {
  /** The tool argument's name (camelCase). */
  arg: string;
  /** The query-string key the route expects. */
  query: string;
  /** What kind of value it takes. */
  type: "string" | "boolean";
  /** Agent-facing description of what the filter does. */
  description: string;
}

export interface EntityDef {
  /** Singular tool noun, e.g. "workflow". */
  singular: string;
  /** REST collection path, e.g. "/api/v1/workflows". */
  basePath: string;
  /** HTTP verb the update route uses (workflows PATCH; agents/tools PUT). */
  updateMethod: "PUT" | "PATCH";
  /** One-line human description of the entity, for the tool docs. */
  label: string;
  /**
   * The field names `create_<entity>`'s `fields` example shows. Default
   * `["name", "description"]`. Set it where the create body lacks one of
   * those — the agent body is strict, and an example key it does not know is a
   * 422 for whoever copies it. A test holds every example to the create
   * body's schema.
   */
  createExample?: string[];
  /**
   * Optional pre-write check on the caller's fields, applied to `create_*` and
   * `update_*`. Throws to reject. Used to run the connector credential guard on
   * plain tool writes, which would otherwise bypass it.
   */
  guardFields?: (fields: Record<string, unknown>) => void;
  /**
   * Whether `request_publish_<entity>` is generated. Default true, and true for
   * every current entity (method included): each is a valid `entityType` for a
   * publish approval on the backend (`ApprovalEntityType`). Set false only for a
   * future entity that genuinely cannot be publish-approved.
   */
  publishable?: boolean;
  /**
   * The plural noun for `list_<plural>` / `list_deleted_<plural>`. Defaults to
   * `${singular}s`, which is wrong for at least "policy" — set it explicitly
   * rather than shipping `list_policys`.
   */
  plural?: string;
  /**
   * Whether `create_<entity>` is generated. Default true. False for an entity
   * created only through a parent, which then needs its own create tool.
   */
  creatable?: boolean;
  /**
   * Whether `read_<entity>` is generated. Default true, and true for every
   * current entity — `prompt_snippet` does have a single-read route
   * (`GET /api/v1/prompt-snippets/{id}`). Kept as an escape hatch for a future
   * entity with no single-read route.
   */
  readable?: boolean;
  /**
   * The query-string key DELETE expects for the optimistic lock. Its presence
   * is what turns on `delete_/restore_/list_deleted_/discard_*` — omit it for
   * an entity with no lifecycle routes. The two spellings are a real backend
   * inconsistency, not a typo: `expectedVersion` (workflow, agent, tool,
   * prompt_snippet, method) vs `expected_version` (skill, policy, reference_doc,
   * output_schema).
   */
  deleteVersionParam?: "expectedVersion" | "expected_version";
  /**
   * Whether `discard_<entity>_draft` is generated. Default true when the entity
   * is deletable, and true for every current entity — both `method` and
   * `prompt_snippet` have a discard-draft route
   * (`POST .../{id}/discard-draft`). Escape hatch for a future entity lacking one.
   */
  hasDiscardDraft?: boolean;
  /**
   * How to list soft-deleted rows. `"collection"` (default) is `GET
   * <basePath>/deleted` and is what every current entity uses, `prompt_snippet`
   * included (`GET /api/v1/prompt-snippets/deleted`). `"query"` (`?deleted=true`
   * on the main list) is retained for a future entity that needs it.
   */
  deletedListPath?: "collection" | "query";
  /**
   * Query-string narrowings `list_<plural>` accepts, when the route declares
   * any. Omit for an entity whose list route takes no parameters.
   */
  listFilters?: ListFilter[];
  /**
   * Set when `list_<plural>` answers ONE PAGE on the shared keyset cursor
   * rather than the whole collection.
   *
   * Every other entity list is `# paging-exempt` on the backend — a library
   * grows by deliberate authoring, so page one IS the answer — and this
   * registrar was written for that. `data_table` is the first that is not, and
   * the reasoning genuinely does not transfer: a tenant's reference DATA has no
   * ceiling. Handing back page one as if it were the library is #37 exactly:
   * nothing crashes, the agent just reports on twenty tables and says nothing
   * about the rest.
   *
   * So the tool takes `limit`/`cursor`, forwards the envelope WHOLE (unwrapping
   * to `items` would rebuild the silent truncation one layer up), and says in
   * its own description that it is a page and how to reach the next one — the
   * same contract `list_runs` carries, not a second one.
   */
  listPaging?: {
    /** Page size the route applies when the caller asks for none. */
    defaultPageSize: number;
    /** Ceiling the route clamps to. */
    maxPageSize: number;
  };
  /**
   * Appended to `update_<entity>`'s description when this entity has a field a
   * blind `fields` bag can destroy.
   *
   * `fields` is deliberately untyped — the backend validates it and the
   * connector stays thin — but that means an agent can pass a whole-collection
   * field meaning "add this one". On `data_table.rows` that silently replaces
   * the table's content. A destructive default an agent can reach by accident
   * is not acceptable unlabelled, so the entity that has one says so here.
   */
  updateWarning?: string;
  /**
   * Appended to `create_<entity>`'s description when creating one takes more
   * than "pass its fields" — a value to look up first, or a permission the
   * caller may not have. A data source is the case that asked for it: its
   * `config` keys come from the driver, and a guessed key is a 422.
   */
  createNote?: string;
  /**
   * Appended to `delete_<entity>`'s description when something else may hold
   * it up and the refusal says what. Measures are the case that asked for it:
   * a basis another measure rests on is refused with the list (#1908).
   */
  deleteNote?: string;
  /**
   * Appended to `request_publish_<entity>`'s description when publishing it
   * can be refused for a reason outside the entity itself, or the approval
   * carries more than its readiness.
   */
  publishNote?: string;
  /**
   * Appended to `discard_<entity>_draft`'s description for a kind whose
   * discard also moves something live.
   */
  discardNote?: string;
  /**
   * Archive is its own act on this kind (Levenscyclus R3):
   * `archive_<entity>` and `unarchive_<entity>`, and `archived` on the list.
   * True exactly where the backend mounts `POST <basePath>/{entity_id}/archive`;
   * `test/lifecycle.test.ts` reads the pinned schema and fails when the two
   * part, in either direction.
   */
  archivable?: boolean;
  /**
   * What stops the archive beyond "it is published" and "it is the platform's":
   * `"in_use"` = the same guard the kind's delete calls
   * (`archive_ops.GUARDS` and the two Insights kinds' own refusal), `"locked"`
   * = a locked prompt snippet. Omit where the backend has none (skill, policy,
   * reference doc, method, application, query, dashboard).
   */
  archiveGuard?: "in_use" | "locked";
  /**
   * Set to `false` where the in-use refusal is NOT a `reference_conflict` that
   * names what uses it (table_database: a plain 409 `conflict`; measure: a 422),
   * so the tool does not promise `archive_refused_in_use` there.
   */
  archiveInUseCode?: false;
  /**
   * Where the published snapshot lives, copied from `VERSIONED` in `index.ts`
   * (the one source) when the entity is registered. Needed to read the
   * published state behind an archive refusal.
   */
  publishedPath?: VersionedEntity["publishedPath"];
  /**
   * The restore route takes an optional `name` (`RestoreEntityRequest`): a
   * kind whose name is unique, so a live item may have taken it while this one
   * sat in the Trash. True exactly where the pinned schema gives the restore
   * route a request body.
   */
  restoreRename?: boolean;
  /**
   * This kind had a writable `status` before Levenscyclus: its update body no
   * longer has one (the backend refuses it as an unknown field), because
   * archived is `archive_<entity>` now. True exactly where the pinned update
   * body is strict and has no `status`.
   */
  statusRetired?: boolean;
  /**
   * Deleting this kind does NOT put it in the Trash: `GET /trash` does not
   * list it and `list_trash` never shows it. Only `table_database`
   * (`ENTITY-LIFECYCLE-CONTRACT.md` §4.9, until its owner converts it); the
   * backend names it in `KINDS_WITHOUT_A_TRASH_DOOR`.
   */
  noTrashDoor?: boolean;
  /** Appended to `list_<entity>`'s description when the rows say something the generic text does not. */
  listNote?: string;
  /**
   * Verbs this registrar leaves to a module of its own, because that kind's
   * route takes something the generic tool cannot say (typed fields, a lock
   * spelled another way). The rest of the family — read, restore, the Trash
   * list, discard, archive and the publish request — is still generated, so it
   * cannot drift from the other kinds. Only `toolbox` does this
   * (`tools/toolboxes.ts`).
   */
  ownTools?: ("list" | "create" | "update" | "delete")[];
  /**
   * The word this kind went by before it was renamed (`flow`, now `method`).
   * Every tool this registrar makes for it is ALSO registered under the old
   * name, as an alias that says so and makes the same call, for one release
   * (`tools/aliases.ts`). Omit it for a kind that was never renamed.
   */
  formerSingular?: string;
  /**
   * Field names an agent may still write the old way, old -> current
   * (`flowSteps` -> `methodSteps`). Read as the current one before the call;
   * both in one call is refused.
   */
  formerFields?: Record<string, string>;
}

/** `server.tool` for one kind: each tool also under its old name, when the kind has one. */
function entityTool(server: McpServer, def: EntityDef) {
  const former = def.formerSingular;
  return (
    name: string,
    description: string,
    shape: z.ZodRawShape,
    handler: (args: never) => Promise<unknown>,
  ): void =>
    defineTool(
      server,
      name,
      description,
      shape,
      handler,
      former ? { name: formerName(name, def.singular, former) } : undefined,
    );
}

export function registerEntityTools(
  server: McpServer,
  client: AxonityClient,
  def: EntityDef,
): void {
  const { singular, basePath, updateMethod, label, guardFields } = def;
  const tool = entityTool(server, def);
  const plural = def.plural ?? `${singular}s`;
  const publishable = def.publishable !== false;
  // A workflow answers a write with its validation; every other publishable
  // kind with what publishing it would meet (#167).
  const readiness = publishable && singular !== "workflow";
  const creatable = def.creatable !== false;
  const readable = def.readable !== false;

  const listFilters = def.listFilters ?? [];
  const paging = def.listPaging;
  const own = new Set(def.ownTools ?? []);

  if (!own.has("list")) tool(
    `list_${plural}`,
    `List ${paging ? "" : "all "}${label} in your Axonity tenant (id, name or title, version).` +
      (def.archivable
        ? ` Archived items are left out unless \`archived\` is \`include\` or \`only\`; ` +
          `each row carries \`archivedAt\`, null while the ${singular} is in use.`
        : "") +
      (def.listNote ? ` ${def.listNote}` : "") +
      (listFilters.length > 0
        ? ` Narrow it with ${listFilters
            .map((f) => `\`${f.arg}\``)
            .join(" / ")} — the filter is applied by the backend, so it answers ` +
          `the narrower question rather than handing you everything to sift.`
        : "") +
      (paging
        ? `\n\nTHE RESPONSE IS ONE PAGE, NOT THE WHOLE LIBRARY: ` +
          `{ items, nextCursor, pageSize, hasMore }. Default page size is ` +
          `${paging.defaultPageSize}, max ${paging.maxPageSize}. While hasMore ` +
          `is true you have NOT seen every one — pass the response's nextCursor ` +
          `back as cursor and repeat until nextCursor is null. Concluding ` +
          `anything from a single page with hasMore: true ("there is no table ` +
          `called X", "there are four") gives a confidently wrong answer. ` +
          `\n\nBEFORE YOU WALK IT, TRY A FILTER: the narrowings above are ` +
          `applied in the query, so "does one called X already exist" is one ` +
          `call rather than a drain of every page. Never build a cursor — echo ` +
          `back the one you were given.`
        : ""),
    {
      ...Object.fromEntries(
        listFilters.map((filter) => [
          filter.arg,
          (filter.type === "boolean"
            ? z.boolean()
            : /[a-z]Id$/.test(filter.arg)
              ? pathId
              : z.string())
            .optional()
            .describe(filter.description),
        ]),
      ),
      ...(paging
        ? {
            limit: z
              .number()
              .int()
              .optional()
              .describe(
                `Page size. Defaults to ${paging.defaultPageSize}, clamped to ` +
                  `${paging.maxPageSize} — asking for more is not an error and ` +
                  `does not get you more.`,
              ),
            cursor: z
              .string()
              .optional()
              .describe(
                "Opaque continuation cursor from the previous response's " +
                  "nextCursor. Omit for the first page. Do not parse or " +
                  "construct one.",
              ),
          }
        : {}),
    },
    async (args: Record<string, string | number | boolean | undefined>) =>
      guard(async () => {
        // No filters and no paging → call the route exactly as before, with no
        // query argument at all rather than an empty one.
        if (listFilters.length === 0 && !paging) {
          return jsonResult(await client.get(basePath));
        }
        // The page envelope is forwarded WHOLE — see `listPaging`.
        return jsonResult(
          await client.get(basePath, {
            ...Object.fromEntries(
              listFilters.map((filter) => [filter.query, args[filter.arg]]),
            ),
            ...(paging ? { limit: args.limit, cursor: args.cursor } : {}),
          }),
        );
      }),
  );

  if (readable) {
    tool(
      `read_${singular}`,
      `Read one ${singular} by id, including its current draft and version. ` +
        `Read before you update — you need the current version.`,
      { id: pathId.describe(`The ${singular}'s id.`) },
      async ({ id }) =>
        guard(async () => jsonResult(await client.get(`${basePath}/${seg(id)}`))),
    );
  }

  if (creatable && !own.has("create")) {
    tool(
      `create_${singular}`,
      `Create a new ${singular} draft. Pass the entity's fields (camelCase) in ` +
        `\`fields\`; the backend validates them. Returns the created ${singular} ` +
        `with its id and version.` +
        (singular === "workflow" ? WORKFLOW_VALIDATION_NOTE : "") +
        (readiness ? READINESS_NOTE : "") +
        NOTICES_NOTE +
        (def.createNote ? `\n\n${def.createNote}` : ""),
      {
        fields: z
          .record(z.unknown())
          .describe(
            `The ${singular}'s fields as a JSON object (camelCase keys), e.g. ` +
              `{ ${(def.createExample ?? ["name", "description"])
                .map((k) => `"${k}": "…"`)
                .join(", ")} }.`,
          ),
      },
      async ({ fields }) =>
        guard(async () => {
          const body = currentSpelling(fields, def.formerFields);
          guardFields?.(body);
          const created = await client.post(basePath, body);
          const createdId = (created as { id?: unknown } | null)?.id;
          const noticeOf = (answer: unknown) =>
            withTestNameNotices(answer, [nameOfWrite(created, body)]);
          if (singular === "workflow") {
            return jsonResult(noticeOf(await withCatalogVerdict(client, createdId, created)));
          }
          if (!readiness) return jsonResult(noticeOf(created));
          return jsonResult(noticeOf(await withReadinessVerdict(client, singular, createdId, created)));
        }),
    );
  }

  if (!own.has("update")) tool(
    `update_${singular}`,
    `Update a ${singular} draft. Read it first to get \`expectedVersion\`; on a ` +
      `409 conflict, read again and retry. Pass only the fields you are ` +
      `changing (camelCase) in \`fields\`.` +
      (def.archivable
        ? ` An archived ${singular} is not edited: the update is refused with ` +
          `"… is archived. Unarchive it first." — call unarchive_${singular} first.`
        : "") +
      (def.statusRetired
        ? ` \`status\` is refused: it is not a field of a ${singular} any more. ` +
          `Whether it is archived is archive_${singular} / unarchive_${singular}, ` +
          `and the row says so in \`archivedAt\`.`
        : "") +
      (singular === "workflow" ? WORKFLOW_VALIDATION_NOTE : "") +
      (readiness ? READINESS_NOTE : "") +
      NOTICES_NOTE +
      (def.updateWarning ? `\n\n${def.updateWarning}` : ""),
    {
      id: pathId.describe(`The ${singular}'s id.`),
      expectedVersion: z
        .number()
        .int()
        .describe("The version you last read — rejected with 409 if stale."),
      fields: z
        .record(z.unknown())
        .describe(`The fields to change, as a JSON object (camelCase keys).`),
    },
    async ({ id, expectedVersion, fields }) =>
      guard(async () => {
        const current = currentSpelling(fields, def.formerFields);
        guardFields?.(current);
        // `fields` first: the version this call was given is not a field the
        // agent can overwrite from inside `fields`.
        const body = { ...current, expectedVersion };
        const path = `${basePath}/${seg(id)}`;
        const data =
          updateMethod === "PUT"
            ? await client.put(path, body)
            : await client.patch(path, body);
        const noticeOf = (answer: unknown) => withTestNameNotices(answer, [nameOfWrite(data, current)]);
        if (singular === "workflow") return jsonResult(noticeOf(await withCatalogVerdict(client, id, data)));
        if (!readiness) return jsonResult(noticeOf(data));
        return jsonResult(noticeOf(await withReadinessVerdict(client, singular, id, data)));
      }),
  );

  if (def.deleteVersionParam) {
    const deleteVersionParam = def.deleteVersionParam;
    const hasDiscardDraft = def.hasDiscardDraft !== false;

    if (!own.has("delete")) tool(
      `delete_${singular}`,
      `Delete a ${singular}. Destructive, but RECOVERABLE — it is soft-deleted ` +
        `and can be brought back with restore_${singular} (it will not appear in ` +
        `list_${plural} until then; ` +
        (def.noTrashDoor
          ? `it is not in the Trash — list_deleted_${plural} shows it). `
          : `it goes to the Trash, see list_trash). `) +
        `Read it first for its version. A 409 here ` +
        `may be a stale version (re-read and retry) or a reference conflict ` +
        `(something published still uses it — re-reading will not help; the ` +
        `error tells you which).` +
        (def.deleteNote ? `\n\n${def.deleteNote}` : ""),
      {
        id: pathId.describe(`The ${singular}'s id.`),
        expectedVersion: z
          .number()
          .int()
          .describe("The version you last read — rejected with 409 if stale."),
        confirm: CONFIRM,
      },
      async ({ id, expectedVersion }) =>
        guard(async () => {
          await client.del(`${basePath}/${seg(id)}`, { [deleteVersionParam]: expectedVersion });
          return jsonResult({ deleted: true, id });
        }),
    );

    tool(
      `restore_${singular}`,
      `Undo delete_${singular} — bring a soft-deleted ${singular} back. Takes no ` +
        `version check (a restore must never lose to a stale-version guard). Can ` +
        `409 if a live ${singular} now holds a name/slot this one also claims.` +
        (def.restoreRename
          ? ` When it is the name — "The name '…' is taken by another …. Restore it ` +
            `again with a new name, or rename the other one first." — restore it ` +
            `again with \`name\`, 1 to 255 characters; a name another item already ` +
            `has is refused too ("Choose a different name."). \`name\` is not ` +
            `applied to a ${singular} that is already live (\`restored: false\`).` +
            // Both sentences are held by backend tests
            // (`tests/routes/test_restore_with_a_new_name.py`). A kind without
            // versions has no draft.
            (publishable
              ? ` The new name lands on the working draft (one is made if there is ` +
                `none); the published version stays as it was until a new publication.`
              : "") +
            ` An archived ${singular} may come back under a new name too: it comes ` +
            `back archived, under the new name.`
          : "") +
        (def.archivable
          ? ` A ${singular} that was archived when it was deleted is still archived ` +
            `when it comes back: unarchive_${singular} afterwards.`
          : ""),
      {
        id: pathId.describe(`The ${singular}'s id.`),
        ...(def.restoreRename
          ? {
              name: z
                .string()
                .optional()
                .describe(
                  `Restore it under this name instead of its own, when its own was ` +
                    `taken while it was in the Trash. 1 to 255 characters. Leave it out ` +
                    `to restore it as it was.`,
                ),
            }
          : {}),
      },
      async ({ id, name }: { id: string; name?: string }) =>
        guard(async () =>
          jsonResult(
            name === undefined
              ? await client.post(`${basePath}/${seg(id)}/restore`)
              : await client.post(`${basePath}/${seg(id)}/restore`, { name }),
          ),
        ),
    );

    tool(
      `list_deleted_${plural}`,
      `List soft-deleted ${label} — the restore candidates for restore_${singular}.`,
      {},
      async () =>
        guard(async () =>
          jsonResult(
            def.deletedListPath === "query"
              ? await client.get(basePath, { deleted: true })
              : await client.get(`${basePath}/deleted`),
          ),
        ),
    );

    if (hasDiscardDraft) {
      tool(
        `discard_${singular}_draft`,
        `Discard uncommitted draft edits on a ${singular}, resetting it to its ` +
          `last published state. Fails if it has never been published — there is ` +
          `no published state to fall back to.` +
          (def.discardNote ? ` ${def.discardNote}` : ""),
        { id: pathId.describe(`The ${singular}'s id.`) },
        async ({ id }) =>
          guard(async () =>
            jsonResult(await client.post(`${basePath}/${seg(id)}/discard-draft`)),
          ),
      );
    }
  }

  if (def.archivable) registerArchiveTools(server, client, def);

  if (!publishable) return;

  tool(
    `request_publish_${singular}`,
    `Request that a ${singular} be published. This does NOT publish it — it ` +
      `creates a pending approval a human approves in Axonity. Returns the ` +
      `pending approval (with its readiness).` +
      `\n\n${READ_THE_STATUS}` +
      (singular === "workflow" ? "" : WARNING_HOLDS_BACK) +
      NOTICES_NOTE +
      (def.publishNote ? `\n\n${def.publishNote}` : ""),
    {
      id: pathId.describe(`The ${singular}'s id.`),
      changeSummary: z
        .string()
        .optional()
        .describe("A short note for the approver on what changed and why."),
    },
    async ({ id, changeSummary }) =>
      guard(async () => {
        if (singular === "workflow") await refuseWhileWorkflowWarns(client, id);
        else await refuseWhileObjectWarns(client, singular, id);
        const approval = await client.post("/api/v1/publish-approvals", {
          entityType: singular,
          entityId: id,
          ...(changeSummary ? { changeSummary } : {}),
        });
        return jsonResult(
          withTestNameNotices(approval, [(approval as { entityName?: unknown } | null)?.entityName]),
        );
      }),
  );
}

/**
 * Turn the backend's archive refusal into one that names the state. The backend
 * says `conflict` for a published item and for a locked one alike, so the code
 * is chosen from the published state read back, never from the sentence; a
 * refusal that is not about publication stays the backend's own.
 */
async function nameArchiveRefusal(
  err: unknown,
  client: AxonityClient,
  def: EntityDef,
  id: string,
): Promise<unknown> {
  if (!(err instanceof AxonityApiError)) return err;
  if (err.code === "reference_conflict") return new ArchiveRefusedInUseError(def.singular, err.detail);
  if (err.code !== "conflict" || def.publishable === false || !def.publishedPath) return err;
  try {
    const published = await client.get(publishedRoute(def.basePath, def.publishedPath, id));
    return published ? new ArchiveRefusedPublishedError(def.singular, err.detail) : err;
  } catch {
    return err;
  }
}

/**
 * `archive_<entity>` and `unarchive_<entity>` (Levenscyclus R3).
 *
 * Archived is an explicit choice beside Draft and Published: out of use and out
 * of the lists, back exactly as it was when unarchived. Both routes are
 * `POST <basePath>/{id}/archive|unarchive` with no body and answer
 * `{ id, archived, changed, archivedAt }`.
 *
 * What the descriptions say is what the backend validates: the three refusals
 * are checked in
 * `services/archive_ops.py` (`set_archived`), once for every kind.
 */
function registerArchiveTools(
  server: McpServer,
  client: AxonityClient,
  def: EntityDef,
): void {
  const { singular, basePath } = def;
  const tool = entityTool(server, def);
  // A kind with no versions (data_source, dashboard) has no draft and no
  // publication: `refuse_published_item` reads `published_versions` and finds
  // no row for it, so the refusal and the words about versions are not true
  // there (review S1 of #120).
  const versioned = def.publishable !== false;

  tool(
    `archive_${singular}`,
    `Archive a ${singular}: out of use — no run reads it — and out of the lists, ` +
      `until unarchive_${singular} brings it back. ` +
      (versioned
        ? `The versions and the publication are not touched, and no version is ` +
          `needed. Only a draft can be archived: a published ${singular} is ` +
          `refused ("Unpublish it first"), and ` +
          (singular === "workflow"
            ? `unpublish_workflow asks for that: a person approves, then archive.`
            : `a person unpublishes it in Axonity — no tool does.`)
        : `No version is needed.`) +
      ` One the platform ships is refused too.` +
      (def.archiveGuard === "in_use"
        ? ` While something still uses it, it is refused in the same words as ` +
          `delete_${singular}.`
        : "") +
      (def.archiveGuard === "locked" ? ` A locked ${singular} is refused.` : "") +
      (versioned
        ? ` Refused for being published, it answers \`archive_refused_published\` with the next step.`
        : "") +
      (def.archiveGuard === "in_use" && def.archiveInUseCode !== false
        ? ` Refused for being in use, it answers \`archive_refused_in_use\` and names what uses it.`
        : "") +
      ` Archiving an archived ${singular} is not an error: it answers ` +
      `\`changed: false\`. A ${singular} in the Trash is not found here: restore ` +
      `it first. Answers { id, archived, changed, archivedAt }. Archived is not ` +
      `deleted: delete_${singular} is the Trash.`,
    { id: pathId.describe(`The ${singular}'s id.`) },
    async ({ id }) =>
      guard(async () => {
        try {
          return jsonResult(await client.post(`${basePath}/${seg(id)}/archive`));
        } catch (err) {
          throw await nameArchiveRefusal(err, client, def, id);
        }
      }),
  );

  tool(
    `unarchive_${singular}`,
    `Unarchive a ${singular}: back in use, ` +
      (versioned ? `in the state it had (draft or published)` : `as it was`) +
      `. Never refused for what uses it. Unarchiving one that is not ` +
      `archived is not an error: it answers \`changed: false\`. A ${singular} in ` +
      `the Trash is not found here: restore_${singular} it first. Answers ` +
      `{ id, archived, changed, archivedAt }.`,
    { id: pathId.describe(`The ${singular}'s id.`) },
    async ({ id }) =>
      guard(async () => jsonResult(await client.post(`${basePath}/${seg(id)}/unarchive`))),
  );
}
