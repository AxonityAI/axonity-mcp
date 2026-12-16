/**
 * What an agent sends to a tool, read once, in front of the SDK's own check.
 *
 * An agent calls a tool with a name that is close but not the tool's own
 * (`id` for `approvalId`, `hash` for `digest`), pastes the 8 characters a list
 * showed for an id, or leaves out a required parameter. The SDK then answers
 * with its own text and the call is lost. This layer reads the call first:
 *
 * - a name the tool does not know is read as the name it does, when that is
 *   unambiguous, and the answer says so;
 * - an id of 8 characters is looked up in the list of its sort, and used when
 *   it names exactly one object; none or several is a refusal that names the
 *   candidates (runs are too many to search, so a run is refused with a pointer);
 * - an id or digest that cannot be right is refused with the format and an
 *   example, before the backend is asked anything;
 * - a missing required parameter is named with its type and an example.
 *
 * The schema of a tool does not change: `InputLayer` is the object schema the
 * SDK built, with the same definition (so the same JSON schema and the same
 * required fields), whose `_parse` reads the call first.
 */

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import type { AxonityClient } from "./client.js";
import { AxonityApiError } from "./errors.js";

/** Where the object behind an id is listed, and what to call it. */
export interface IdKind {
  /** What the id belongs to, as a sentence names it ("publish approval"). */
  label: string;
  /** The list route of that sort; absent for a sort that is not searched. */
  path?: string;
  /** What to do instead when the sort is not searched. */
  instead?: string;
  /** The key that holds the rows when the list answers an object; absent: `items`, or the answer is the array. */
  rows?: string;
  /** The fields a row calls itself by, first one present wins. */
  names?: readonly string[];
  /** The list shows only your own requests unless `view=all` (administrators): approvals. */
  views?: boolean;
  /** A list that leaves archived objects out. */
  archivable?: boolean;
}

export interface Candidate {
  id: string;
  name?: string;
}

/** What a lookup found, and how far it could say so. */
export interface LookupResult {
  matches: Candidate[];
  /** The list went on past what was read: "none" and "one" are then not known. */
  truncated: boolean;
  /** Only the requests of the caller's own tokens were searched (`view=mine`). */
  ownOnly: boolean;
}

/** Finds the objects of a sort whose id starts with `short`. */
export type Lookup = (kind: IdKind & { path: string }, short: string) => Promise<LookupResult>;

export interface InputContext {
  /** The list route per singular (`workflow`, `agent`, `tool`, …): for `read_*_published`, `update_*`, `list_*_versions`, `workflowId`, `agentId`. */
  entityPaths: ReadonlyMap<string, string>;
  lookup: Lookup;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHORT = /^[0-9a-f]{8}$/i;
// Flow: a run-value digest is 32 lowercase hex characters (routes/runs.py).
const DIGEST = /^[0-9a-f]{32}$/;

const EXAMPLE_ID = "5b0f6f0e-3a43-4d1e-9a7e-0c6a1f6a9c11";
const EXAMPLE_DIGEST = "0f1e2d3c4b5a69788796a5b4c3d2e1f0";

const PUBLISH_APPROVAL: IdKind = {
  label: "publish approval",
  path: "/api/v1/publish-approvals",
  rows: "approvals",
  names: ["entityName"],
  views: true,
};
// `list_action_approvals`: Flow's own list of requests for an administrative change.
const ACTION_APPROVAL: IdKind = {
  label: "action approval",
  path: "/api/v1/action-approvals",
  names: ["targetLabel"],
  views: true,
};

/** The id arguments that are always one sort of id, by the name the tools give them. */
const ID_BY_ARG = new Map<string, IdKind>(Object.entries({
  releaseId: {
    label: "release approval",
    path: "/api/v1/publish-approvals/release",
    names: ["workflowName"],
    views: true,
  },
  tableId: { label: "data table", path: "/api/v1/data-tables", archivable: true },
  runId: {
    label: "run",
    instead: "list_runs lists the runs with their full ids; runs are too many to search by their first characters.",
  },
  batchId: {
    label: "for-each batch",
    instead: "read_run (the step's state) and list_run_tasks give the full batch id.",
  },
} satisfies Record<string, IdKind>));

/** How many rows a lookup reads, at most: 10 pages of 200. */
const LOOKUP_PAGES = 10;
const LOOKUP_PAGE_SIZE = 200;

type Found = { kind: "digest" } | { kind: "id"; id: IdKind };

/** The kind a tool's own name points to: `read_X_published`, `update_X`, `list_X_versions`. */
const singularOf = (tool: string) =>
  /^read_(.+)_published$/.exec(tool)?.[1] ?? /^list_(.+)_versions$/.exec(tool)?.[1] ?? /^update_(.+)$/.exec(tool)?.[1];

function entityKind(singular: string | undefined, ctx: InputContext): Found | undefined {
  const path = singular === undefined ? undefined : ctx.entityPaths.get(singular);
  if (singular === undefined || path === undefined) return undefined;
  return { kind: "id", id: { label: singular.replace(/_/g, " "), path, archivable: true } };
}

function kindOf(tool: string, arg: string, ctx: InputContext): Found | undefined {
  if (arg === "digest") return { kind: "digest" };
  // The same argument name, two sorts: an action approval is not a publish approval.
  if (arg === "approvalId") return { kind: "id", id: tool === "get_action_approval" ? ACTION_APPROVAL : PUBLISH_APPROVAL };
  const named = ID_BY_ARG.get(arg);
  if (named) return { kind: "id", id: named };
  if (arg === "workflowId") return entityKind("workflow", ctx);
  if (arg === "agentId") return entityKind("agent", ctx);
  if (arg === "id") return entityKind(singularOf(tool), ctx);
  return undefined;
}

const camel = (snake: string) => snake.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());

const isMissing = (args: Record<string, unknown>, key: string) => args[key] === undefined;

const required = (shape: z.ZodRawShape, args: Record<string, unknown>) =>
  Object.keys(shape).filter((key) => isMissing(args, key) && !shape[key].isOptional());

/**
 * The names an agent used that the tool means differently, read as the tool's
 * own. Only when it is unambiguous: a name the tool knows itself is never
 * renamed, and two missing ids are not guessed between.
 */
function renamed(tool: string, shape: z.ZodRawShape, args: Record<string, unknown>) {
  const out = { ...args };
  const notes: string[] = [];
  const rename = (from: string, to: string) => {
    out[to] = out[from];
    delete out[from];
    notes.push(`\`${from}\` was read as \`${to}\`, the name this tool uses.`);
  };
  const missing = required(shape, out);

  const ids = missing.filter((key) => key !== "id" && key.endsWith("Id"));
  if (!("id" in shape) && out.id !== undefined && ids.length === 1) rename("id", ids[0]);

  if ("digest" in shape && !("hash" in shape) && isMissing(out, "digest") && out.hash !== undefined) {
    rename("hash", "digest");
  }

  const singular = singularOf(tool);
  if (singular !== undefined && "id" in shape && isMissing(out, "id")) {
    const own = `${camel(singular)}Id`;
    if (!(own in shape) && out[own] !== undefined) rename(own, "id");
  }
  return { out, notes };
}

const quoted = (value: unknown) => (typeof value === "string" ? value : (JSON.stringify(value) ?? String(value)));

interface Described {
  /** Absent when the field is of a kind this does not read: nothing is said about its type. */
  type?: string;
  example?: unknown;
}

/** The type of a zod field as an agent reads it, and a value that would do. */
function describeField(tool: string, name: string, schema: z.ZodTypeAny, ctx: InputContext): Described {
  const found = kindOf(tool, name, ctx);
  if (found?.kind === "digest") return { type: "string, 32 lowercase hex characters", example: EXAMPLE_DIGEST };
  if (found) return { type: "string, a UUID", example: EXAMPLE_ID };
  let def = schema._def as { typeName?: string; [key: string]: unknown };
  while (
    def.typeName === "ZodOptional" ||
    def.typeName === "ZodNullable" ||
    def.typeName === "ZodDefault" ||
    def.typeName === "ZodEffects" ||
    def.typeName === "ZodBranded"
  ) {
    const inner = (def.innerType ?? def.schema ?? def.type) as z.ZodTypeAny;
    def = inner._def as typeof def;
  }
  const checks = (def.checks as { kind: string }[] | undefined) ?? [];
  switch (def.typeName) {
    case "ZodString":
      return checks.some((c) => c.kind === "uuid")
        ? { type: "string, a UUID", example: EXAMPLE_ID }
        : { type: "string", example: `<${name}>` };
    case "ZodNumber":
      return { type: checks.some((c) => c.kind === "int") ? "integer" : "number", example: 1 };
    case "ZodBoolean":
      return { type: "boolean", example: true };
    case "ZodArray":
      return { type: "array", example: [] };
    case "ZodObject":
    case "ZodRecord":
      return { type: "object", example: {} };
    case "ZodEnum": {
      const values = def.values as string[];
      return { type: `one of ${values.map((v) => JSON.stringify(v)).join(", ")}`, example: values[0] };
    }
    case "ZodLiteral":
      return { type: `exactly ${JSON.stringify(def.value)}`, example: def.value };
    case "ZodUnion": {
      // Only what every option agrees on; two different types say nothing.
      const all = (def.options as z.ZodTypeAny[]).map((option) => describeField(tool, name, option, ctx));
      return all.every((one) => one.type === all[0].type) ? all[0] : {};
    }
    default:
      return {};
  }
}

function missingMessage(tool: string, shape: z.ZodRawShape, missing: string[], ctx: InputContext): string {
  const fields = missing.map((name) => ({ name, ...describeField(tool, name, shape[name], ctx) }));
  const list = fields.map((f) => `\`${f.name}\`${f.type ? ` (${f.type})` : ""}`).join(", ");
  const shown = fields.filter((f) => f.example !== undefined);
  const example = shown.map((f) => `"${f.name}": ${JSON.stringify(f.example)}`).join(", ");
  return (
    `Missing required parameter${fields.length > 1 ? "s" : ""} ${list} for \`${tool}\`. Send ${
      fields.length > 1 ? "them" : "it"
    } too` + (example ? `, for example { ${example} }.` : ".")
  );
}

function formatMessage(arg: string, found: Found, value: unknown): string {
  const wanted =
    found.kind === "digest"
      ? "32 lowercase hexadecimal characters"
      : found.id.path
        ? "a UUID (36 characters) or the first 8 characters of one"
        : "a UUID (36 characters)";
  const example = found.kind === "digest" ? EXAMPLE_DIGEST : EXAMPLE_ID;
  return `\`${arg}\` must be ${wanted}; got \`${quoted(value)}\`. Example: \`${example}\`.`;
}

async function resolveShort(arg: string, kind: IdKind, short: string, ctx: InputContext) {
  if (kind.path === undefined) {
    throw new Error(
      `\`${arg}\` is only the first characters (\`${short}\`) of a ${kind.label} id. ` +
        `Pass the full id (a UUID, 36 characters): ${kind.instead ?? "read it from the list."}`,
    );
  }
  const { matches, truncated, ownOnly } = await ctx.lookup({ ...kind, path: kind.path }, short);
  if (matches.length > 1) {
    const names = matches.map((c) => `${c.name ? `${c.name} ` : ""}(${c.id})`).join("; ");
    throw new Error(
      `\`${short}\` could be at least ${matches.length} ${kind.label}s: ${names}. ` +
        `Not guessing — pass the full id of the one you mean.`,
    );
  }
  if (truncated) {
    throw new Error(
      `Could not settle which ${kind.label} \`${short}\` is: only the first ${LOOKUP_PAGES * LOOKUP_PAGE_SIZE} ` +
        `were searched, and there are more. Pass the full id (a UUID, 36 characters).`,
    );
  }
  if (matches.length === 0) {
    throw new Error(
      `No ${kind.label} has an id that starts with \`${short}\`` +
        `${ownOnly ? " among your own requests (the whole workspace's are listed to administrators only)" : ""}` +
        `${kind.archivable ? ", archived ones left out" : ""}. ` +
        `Read the list of ${kind.label}s and pass a full id.`,
    );
  }
  const [one] = matches;
  return {
    id: one.id,
    note:
      `\`${short}\` was read as \`${one.id}\`` +
      `${one.name ? ` (${one.name})` : ""}, the ${kind.label} \`${arg}\` points to.`,
  };
}

/**
 * Read one call. Resolves to the arguments the tool takes and the notes the
 * answer should carry, or throws the refusal that goes back to the agent.
 */
export async function readInput(
  tool: string,
  shape: z.ZodRawShape,
  data: unknown,
  ctx: InputContext,
): Promise<{ data: unknown; notes: string[] }> {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return { data, notes: [] };

  const { out, notes } = renamed(tool, shape, data as Record<string, unknown>);

  const missing = required(shape, out);
  if (missing.length > 0) throw new Error(missingMessage(tool, shape, missing, ctx));

  for (const arg of Object.keys(shape)) {
    const value = out[arg];
    const found = value === undefined ? undefined : kindOf(tool, arg, ctx);
    if (found === undefined) continue;
    if (found.kind === "digest") {
      if (typeof value !== "string" || !DIGEST.test(value)) throw new Error(formatMessage(arg, found, value));
    } else if (typeof value !== "string" || !(UUID.test(value) || SHORT.test(value))) {
      throw new Error(formatMessage(arg, found, value));
    } else if (!UUID.test(value)) {
      const resolved = await resolveShort(arg, found.id, value, ctx);
      out[arg] = resolved.id;
      notes.push(resolved.note);
    }
  }
  return { data: out, notes };
}

// ---------------------------------------------------------------------------
// In front of the SDK

/** The notes of a call, by the arguments object the handler is given. */
const NOTES = new WeakMap<object, string[]>();

/** Ends the unit of work of a call (see `InputLayer`), by the arguments object the handler is given. */
const ENDS = new WeakMap<object, () => void>();

type ParseIn = Parameters<z.ZodTypeAny["_parse"]>[0];

/**
 * The input schema the SDK built, reading the call first. It shares the
 * definition of that schema, so the tool list shows the same JSON schema and
 * every required field stays required.
 */
class InputLayer extends z.ZodObject<z.ZodRawShape> {
  constructor(
    def: z.ZodObject<z.ZodRawShape>["_def"],
    private readonly read: (data: unknown) => Promise<{ data: unknown; notes: string[] }>,
    /** Counts a call as one piece of work: from the reading of it until its handler is done. */
    private readonly track: <T>(work: Promise<T>) => Promise<T> = (work) => work,
  ) {
    super(def);
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  _parse(input: ParseIn): any {
    // One unit of work: the lookup and the handler after it. It ends when the
    // handler is done, or here when there is no handler to wait for.
    let end!: () => void;
    void this.track(new Promise<void>((resolve) => (end = resolve)));
    return this.read(input.data)
      .then(({ data, notes }) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const attach = (result: any) => {
          const object = typeof result.value === "object" && result.value !== null;
          if (result.status === "valid" && object) ENDS.set(result.value, end);
          else end();
          if (notes.length > 0 && result.status !== "aborted" && object) NOTES.set(result.value, notes);
          return result;
        };
        const result = super._parse({ ...input, data });
        return result instanceof Promise ? result.then(attach) : attach(result);
      })
      .catch((error) => {
        end();
        throw error;
      });
  }
}

/** The `.tool()` surface every registrar uses. */
export type ToolRegistrar = Pick<McpServer, "tool">;

type Handler = (args: unknown, extra: unknown) => Promise<unknown> | unknown;

const isShape = (value: unknown): value is z.ZodRawShape =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  Object.keys(value).length > 0 &&
  Object.values(value).every(
    (field) => typeof field === "object" && field !== null && typeof (field as { safeParse?: unknown }).safeParse === "function",
  );

function withNotes(result: unknown, notes: string[] | undefined): unknown {
  if (!notes || notes.length === 0 || typeof result !== "object" || result === null) return result;
  const content = (result as { content?: unknown }).content;
  if (!Array.isArray(content)) return result;
  return { ...result, content: [...content, { type: "text", text: notes.join("\n") }] };
}

/** One pass over the list of a sort: up to `LOOKUP_PAGES` pages, stopping at the second hit (more cannot change the answer). */
async function search(
  client: AxonityClient,
  kind: IdKind & { path: string },
  short: string,
  view?: "all",
): Promise<{ matches: Candidate[]; truncated: boolean }> {
  const matches: Candidate[] = [];
  const start = short.toLowerCase();
  let cursor: string | undefined;
  for (let page = 0; page < LOOKUP_PAGES; page++) {
    const body = await client.get<unknown>(kind.path, { limit: LOOKUP_PAGE_SIZE, cursor, view });
    const rows = Array.isArray(body) ? body : (body as Record<string, unknown> | null)?.[kind.rows ?? "items"];
    for (const row of Array.isArray(rows) ? (rows as Record<string, unknown>[]) : []) {
      if (typeof row.id !== "string" || !row.id.toLowerCase().startsWith(start)) continue;
      const own = (kind.names ?? ["name", "title"]).map((key) => row[key]).find((value) => typeof value === "string");
      matches.push({ id: row.id, ...(typeof own === "string" ? { name: own } : {}) });
      if (matches.length > 1) return { matches, truncated: false };
    }
    const next = (body as { nextCursor?: unknown } | null)?.nextCursor;
    if (typeof next !== "string" || next === "") return { matches, truncated: false };
    cursor = next;
  }
  return { matches, truncated: true };
}

/**
 * The lookup of a short id: the list of its sort. Approvals list only your own
 * unless `view=all`, which an administrator may ask: when nothing of your own
 * matches it is asked once, and a refusal leaves "own only" in the answer.
 */
function lookupWith(client: AxonityClient): Lookup {
  return async (kind, short) => {
    const mine = await search(client, kind, short);
    if (!kind.views) return { ...mine, ownOnly: false };
    if (mine.matches.length > 0 || mine.truncated) return { ...mine, ownOnly: false };
    try {
      return { ...(await search(client, kind, short, "all")), ownOnly: false };
    } catch (error) {
      if (error instanceof AxonityApiError && error.status === 403) return { ...mine, ownOnly: true };
      throw error;
    }
  };
}

/**
 * A server whose tools read a call with `readInput` before the SDK checks it.
 * A tool without parameters, or on a server that does not hand back what it
 * registered (a recorder), is registered as it is.
 */
export function withInputLayer(
  server: ToolRegistrar,
  client: AxonityClient,
  entityPaths: ReadonlyMap<string, string>,
  /** Counts a call (its lookup and its handler) as one piece of work of the request (the hosted connector's seat). */
  track: <T>(work: Promise<T>) => Promise<T> = (work) => work,
): ToolRegistrar {
  const find = lookupWith(client);
  const ctx: InputContext = { entityPaths, lookup: find };
  const register = server.tool as unknown as (...args: unknown[]) => unknown;
  const tool = (name: string, ...rest: unknown[]) => {
    const last = rest.length - 1;
    const at = rest.findIndex(isShape);
    if (at < 0 || typeof rest[last] !== "function") return register.call(server, name, ...rest);
    const shape = rest[at] as z.ZodRawShape;
    const handler = rest[last] as Handler;
    const answering: Handler = async (args, extra) => {
      const mine = typeof args === "object" && args !== null ? args : undefined;
      try {
        return withNotes(await handler(args, extra), mine && NOTES.get(mine));
      } finally {
        if (mine) ENDS.get(mine)?.();
      }
    };
    const registered = register.call(server, name, ...rest.slice(0, last), answering) as
      | { inputSchema?: { _def?: z.ZodObject<z.ZodRawShape>["_def"] } }
      | undefined;
    const built = registered?.inputSchema?._def;
    if (registered && built) {
      registered.inputSchema = new InputLayer(built, (data) => readInput(name, shape, data, ctx), track) as never;
    }
    return registered;
  };
  return { tool: tool as ToolRegistrar["tool"] };
}
