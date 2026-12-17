/**
 * Concepts — what a word means in this workspace, written once (axonity-mcp#81,
 * the connector half of axonity-flow#1881 S3 / #1877).
 *
 * A concept is NOT a new entity type. The entries are rows of one table the
 * platform keeps for the workspace, created with the first entry. So the
 * lifecycle a concept inherits — draft, approval, versions, history — is that
 * table's, and publishing the definitions is `request_publish_data_table` on
 * the `tableId` every write here returns. No `request_publish_concept` exists,
 * because there is no such entity to publish.
 *
 * What these four tools add over the generic row tools is the reason the
 * platform built the route: the fields are fixed and each has a sentence that
 * says what belongs in it. A blind cell dictionary would hand an agent the
 * column names and none of that.
 *
 * Tool names follow the platform's word, `concept`, rather than "term": a
 * measure points at one through a field called `concept`, and two names for
 * one thing is the drift the semantic model exists to remove.
 *
 * Writes take no `expectedVersion`. That is the route's contract, the same as
 * a table row write: a single addressed operation the service applies under
 * its own lock.
 */

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import type { AxonityClient } from "../client.js";
import { guard, jsonResult } from "./result.js";
import { pathId, seg } from "../ids.js";

const BASE = "/api/v1/concepts";
const LINKS = "/api/v1/concept-links";
const RELATIONSHIPS = "/api/v1/concept-relationships";

const KIND = z
  .enum(["concept", "state", "metric", "rule"])
  .describe(
    "`concept`: one of the company's own words and what it means here. " +
      "`state`: when something counts as being in that state (\"lost\", " +
      "\"active\"). `metric`: what a number means and what it is PER — the " +
      "calculation is a measure, this is the sentence that says CAC is per " +
      "customer. `rule`: a sentence that always applies.",
  );
const NAME = z
  .string()
  .describe(
    'The word as people here say it — "Active customer", not ' +
      '"cust_active_flag". One entry per word; other words go in synonyms.',
  );
const MEANING = z
  .string()
  .describe(
    "One or two sentences, INCLUDING WHAT IT IS NOT. The exclusions are what " +
      'stop an agent guessing: "at least one D2C order in the month — not a ' +
      'trial customer, and not simply anyone who has not churned".',
  );
const SYNONYMS = z
  .array(z.string())
  .describe(
    'Other words people use for exactly this, so a question that says ' +
      '"subscribers" finds it. A synonym may belong to only ONE concept in ' +
      "the workspace.",
  );
const REFERS_TO = z
  .string()
  .describe(
    "What in the model this is about, in one of five forms: " +
      "`measure:active_clients`, `table:orders_monthly`, " +
      "`column:orders_monthly.country`, `value:orders_monthly.status=lost`, " +
      "`query:plan_revenue` (or one of its columns, " +
      "`query:plan_revenue.amount`). It must exist. Empty for a word that is " +
      "not in the model yet. ONE thing only — to hang the word on more, " +
      "use link_concept.",
  );
const OWNER = z
  .string()
  .describe(
    'Who to ask when this definition is disputed — a role or a person, "CGO". ' +
      "Approval says it may go live; this says whose it is.",
  );
const SCOPE = z
  .string()
  .describe(
    "For a `rule` only: where it applies. Empty is the whole model; " +
      "otherwise `table:orders_monthly` or `column:orders_monthly.net_revenue`.",
  );

const BROADER = z
  .string()
  .describe(
    "The name of an existing concept this one falls under. `\"\"` makes it a " +
      "root. An unknown name or a loop is refused, with the reason.",
  );
const RELATED = z
  .array(z.string())
  .describe(
    "Names of existing related concepts. The link holds in both directions. " +
      "`[]` removes all links of this concept, on the other side too. " +
      "A list replaces the concept's whole list: read the current `related` " +
      "in list_concepts and send it with the change.",
  );

const PUBLISHING =
  "\n\nNOT LIVE UNTIL PUBLISHED. The concepts live in one table, and every " +
  "write answers with its `tableId`; request_publish_data_table on that id " +
  "is what makes them count for a certified answer.";

export function registerConceptTools(
  server: McpServer,
  client: AxonityClient,
): void {
  server.tool(
    "list_concepts",
    "This workspace's concepts — what each of its own words means — one page " +
      "at a time. Read-only. " +
      "\n\nTHE RESPONSE IS ONE PAGE: { items, nextCursor, pageSize, hasMore }. " +
      "While hasMore is true you have not seen them all — pass nextCursor " +
      "back as cursor. `q` matches any field, synonyms included, across the " +
      "whole list before the page is cut: \"is there already a concept for " +
      "X\" is one call. Do that before create_concept; a word belongs to one " +
      "concept only. " +
      "\n\nAn empty first page means the workspace has written none yet — not " +
      "an error.",
    {
      q: z.string().optional().describe("Keep only concepts with a field containing this text."),
      limit: z.number().int().optional().describe("Page size; clamped to 200."),
      cursor: z
        .string()
        .optional()
        .describe("nextCursor from the previous page. Omit for the first. Never build one."),
    },
    async ({ q, limit, cursor }) =>
      guard(async () => jsonResult(await client.get(BASE, { q, limit, cursor }))),
  );

  server.tool(
    "create_concept",
    "Write one concept: what a word means here, once, with an owner. The " +
      "list it lives in is created with the first one. " +
      "\n\nRead axonity_semantic_conventions first for what a good one says. " +
      "A measure points at a concept by its `name` (create_measure's " +
      "`concept`), so write the concept before the measure that means it." +
      PUBLISHING,
    {
      kind: KIND,
      name: NAME,
      meaning: MEANING,
      owner: OWNER,
      synonyms: SYNONYMS.optional(),
      refersTo: REFERS_TO.optional(),
      scope: SCOPE.optional(),
      broader: BROADER.optional(),
      related: RELATED.optional(),
    },
    async (fields) => guard(async () => jsonResult(await client.post(BASE, fields))),
  );

  server.tool(
    "update_concept",
    "Change named fields of one concept; the fields you do not send keep " +
      "their values. Sending `\"\"` or `[]` is a real edit — it clears that " +
      "field." +
      "\n\n`narrower` is not set here: it follows from the `broader` of the " +
      "concept below, and list_concepts shows it. If list_concepts says " +
      "`hierarchyAvailable: false`, the table does not have the `broader` and " +
      "`related` columns yet; request_publish_data_table on its `tableId` " +
      "brings them in." +
      PUBLISHING,
    {
      id: pathId.describe("The concept's id (from list_concepts)."),
      kind: KIND.optional(),
      name: NAME.optional(),
      meaning: MEANING.optional(),
      owner: OWNER.optional(),
      synonyms: SYNONYMS.optional(),
      refersTo: REFERS_TO.optional(),
      scope: SCOPE.optional(),
      broader: BROADER.optional(),
      related: RELATED.optional(),
    },
    async ({ id, ...changes }) =>
      guard(async () => jsonResult(await client.patch(`${BASE}/${seg(id)}`, changes))),
  );

  server.tool(
    "delete_concept",
    "Remove one concept from the working list. The removed entry rides back " +
      "in the response. Every published version still carries it — so an " +
      "answer that leaned on it can still say so — until the list is " +
      "published again without it." +
      PUBLISHING,
    {
      id: pathId.describe("The concept's id."),
      confirm: z
        .literal(true)
        .describe("Must be true. Acknowledges the definition is removed from the draft."),
    },
    async ({ id }) => guard(async () => jsonResult(await client.del(`${BASE}/${seg(id)}`))),
  );

  // ---- links: one word, everything it means (axonity-mcp#92) ------------
  // A concept's `refersTo` points at ONE thing. A word like "net revenue"
  // lives in the revenue column of three tables; the links are what let it
  // reach all three, so the word is made once instead of three times that
  // drift apart. They are rows of a second table the platform keeps, with the
  // same lifecycle as the concepts' own.

  server.tool(
    "list_concept_links",
    "Which things a word is hung on, or which words are hung on a thing. " +
      "Read-only. Pass `concept` for everything one word reaches, " +
      "`refersTo` for every word on one table, column, measure, value or " +
      "query — or neither for every link in the workspace. A thing with no " +
      "word answers an empty list.",
    {
      concept: z
        .string()
        .optional()
        .describe("Only the links of this word — the concept's `name`."),
      refersTo: z
        .string()
        .optional()
        .describe(
          "Only the words hung on this, in the same forms as a concept's " +
            "refersTo (`column:orders_monthly.net_revenue`).",
        ),
    },
    async ({ concept, refersTo }) =>
      guard(async () => jsonResult(await client.get(LINKS, { concept, refersTo }))),
  );

  server.tool(
    "link_concept",
    "Hang a word on one more thing it means: a column, a table, a measure, " +
      "a value or a query. A concept's own `refersTo` points at one thing; " +
      "a link is how one word reaches EVERY column that means it, so a " +
      "question in the workspace's own words finds the right data wherever " +
      "it lives. Make the word once and link it, never a second concept " +
      "for the same word. " +
      "\n\nThe word must be a concept of this workspace and the thing must " +
      "exist; each is refused by name otherwise. Linking the same word to " +
      "the same thing twice is one link — the second call changes nothing. " +
      "The links table is created with the first link. " +
      "\n\nNOT LIVE UNTIL PUBLISHED. The links live in a table of their own " +
      "named `concept_links`: find its id with list_data_tables({ name: " +
      "\"concept_links\" }) and request_publish_data_table on it — one " +
      "approval for every link you wrote.",
    {
      concept: z
        .string()
        .describe("The word — the concept's `name`, as list_concepts gives it."),
      refersTo: z
        .string()
        .describe(
          "What it means here, in one of five forms: " +
            "`column:orders_monthly.net_revenue`, `table:orders_monthly`, " +
            "`measure:net_revenue`, `value:orders_monthly.status=lost`, " +
            "`query:plan_revenue` or `query:plan_revenue.amount`.",
        ),
      note: z
        .string()
        .optional()
        .describe(
          "Why THIS column is that word, when it is not obvious. Empty is " +
            "normal: the meaning lives on the concept.",
        ),
    },
    async ({ concept, refersTo, note }) =>
      guard(async () =>
        jsonResult(
          await client.post(LINKS, { concept, refersTo, ...(note ? { note } : {}) }),
        ),
      ),
  );

  server.tool(
    "unlink_concept",
    "Take one link back: the word no longer reaches that thing. Answers " +
      "with the links the word has left. Taking away a link that is not " +
      "there is a success, not an error. The concept itself stays; " +
      "delete_concept removes the word. Like a new link, the removal counts " +
      "once the `concept_links` table is published again " +
      "(request_publish_data_table).",
    {
      concept: z.string().describe("The word — the concept's `name`."),
      refersTo: z
        .string()
        .describe("What it was hung on, exactly as list_concept_links shows it."),
    },
    async ({ concept, refersTo }) =>
      guard(async () => jsonResult(await client.del(LINKS, { concept, refersTo }))),
  );

  // ---- relationships: how two concepts relate (axonity-mcp#199) ----------
  // Rows of a third table the platform keeps, `concept_relationships`, with the
  // lifecycle of the concepts' own. Flow validates every row (existing
  // concepts, a verb, a cardinality it knows, no duplicate) and answers a
  // refusal with its reason, so the list of cardinalities lives there only.

  server.tool(
    "create_concept_relationship",
    "Write one relationship between two concepts: from a concept, a verb, to " +
      "a concept, and how many of each take part (the cardinality). Match " +
      "\"is voor\" Vacature, n → 1: many matches belong to one vacancy. Both " +
      "concepts must exist as concepts of kind `concept` (create_concept " +
      "first), and the same relationship cannot be written twice. Flow " +
      "refuses a relationship it cannot accept with the reason, and names the " +
      "cardinalities it knows. The table `concept_relationships` is created " +
      "with the first relationship. " +
      "\n\nThe answer is the relationship with its `id` and the `tableId` of " +
      "its table. NOT LIVE UNTIL PUBLISHED: request_publish_data_table on " +
      "that `tableId`. Read the relationships with list_data_table_rows on " +
      "the same `tableId`; the row `id` is what delete_concept_relationship takes.",
    {
      fromConcept: z.string().describe("The concept the relationship starts from — its `name`."),
      verb: z.string().describe('What the source does to the target, such as "is voor" or "contains".'),
      toConcept: z.string().describe("The concept the relationship points to — its `name`."),
      cardinality: z
        .string()
        .describe(
          "How many source and target instances take part, from left to " +
            "right, written like `n → 1` (with the arrow →).",
        ),
      note: z
        .string()
        .optional()
        .describe("Optional explanation of this relationship; the meaning belongs in the concept."),
    },
    async ({ fromConcept, verb, toConcept, cardinality, note }) =>
      guard(async () =>
        jsonResult(
          await client.post(RELATIONSHIPS, {
            fromConcept,
            verb,
            toConcept,
            cardinality,
            ...(note ? { note } : {}),
          }),
        ),
      ),
  );

  server.tool(
    "delete_concept_relationship",
    "Remove one relationship between concepts from the working table " +
      "`concept_relationships`. The concepts themselves stay. Answers with " +
      "the concepts and relationships that remain. The published version of " +
      "the table still carries the relationship until the table is published " +
      "again (request_publish_data_table on its `tableId`). " +
      "\n\nThe `id` is the row id that list_data_table_rows gives for a " +
      "relationship, on the `tableId` create_concept_relationship answered with.",
    {
      id: pathId
        .regex(/^[^/]*$/, "An id cannot contain '/'.")
        .describe("The relationship's row id (from list_data_table_rows)."),
      confirm: z
        .literal(true)
        .describe("Must be true. Acknowledges the relationship is removed from the draft."),
    },
    async ({ id }) =>
      guard(async () => jsonResult(await client.del(`${RELATIONSHIPS}/${seg(id)}`))),
  );
}
