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

/** Where the object behind an id is listed, and what to call it. */
export interface IdKind {
  /** What the id belongs to, as a sentence names it ("publish approval"). */
  label: string;
  /** The list route of that sort; absent for a sort that is not searched. */
  path?: string;
  /** What to do instead when the sort is not searched. */
  instead?: string;
}

export interface Candidate {
  id: string;
  name?: string;
}

/** Finds the objects of a sort whose id starts with `short`. */
export type Lookup = (kind: IdKind & { path: string }, short: string) => Promise<Candidate[]>;

export interface InputContext {
  /** `read_<singular>_published` takes `id`: the list route per singular. */
  entityPaths: ReadonlyMap<string, string>;
  lookup: Lookup;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHORT = /^[0-9a-f]{8}$/i;
// Flow: a run-value digest is 32 lowercase hex characters (routes/runs.py).
const DIGEST = /^[0-9a-f]{32}$/;

const EXAMPLE_ID = "5b0f6f0e-3a43-4d1e-9a7e-0c6a1f6a9c11";
const EXAMPLE_DIGEST = "0f1e2d3c4b5a69788796a5b4c3d2e1f0";

/** The id arguments that are always one sort of id, by the name the tools give them. */
const ID_BY_ARG = new Map<string, IdKind>(Object.entries({
  approvalId: { label: "publish approval", path: "/api/v1/publish-approvals" },
  releaseId: { label: "release approval", path: "/api/v1/publish-approvals/release" },
  tableId: { label: "data table", path: "/api/v1/data-tables" },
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

function kindOf(tool: string, arg: string, ctx: InputContext): Found | undefined {
  if (arg === "digest") return { kind: "digest" };
  const named = ID_BY_ARG.get(arg);
  if (named) return { kind: "id", id: named };
  if (arg === "id") {
    const singular = /^read_(.+)_published$/.exec(tool)?.[1];
    const path = singular === undefined ? undefined : ctx.entityPaths.get(singular);
    if (singular !== undefined && path !== undefined) {
      return { kind: "id", id: { label: singular.replace(/_/g, " "), path } };
    }
  }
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

  const singular = /^read_(.+)_published$/.exec(tool)?.[1];
  if (singular !== undefined && "id" in shape && isMissing(out, "id")) {
    const own = `${camel(singular)}Id`;
    if (!(own in shape) && out[own] !== undefined) rename(own, "id");
  }
  return { out, notes };
}

const quoted = (value: unknown) => {
  const text = typeof value === "string" ? value : (JSON.stringify(value) ?? String(value));
  return text.length > 40 ? `${text.slice(0, 40)}…` : text;
};

/** The type of a zod field as an agent reads it, and a value that would do. */
function describeField(name: string, schema: z.ZodTypeAny): { type: string; example: unknown } {
  if (ID_BY_ARG.has(name)) return { type: "string, a UUID", example: EXAMPLE_ID };
  if (name === "digest") return { type: "string, 32 lowercase hex characters", example: EXAMPLE_DIGEST };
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
  switch (def.typeName) {
    case "ZodNumber": {
      const whole = ((def.checks as { kind: string }[] | undefined) ?? []).some((c) => c.kind === "int");
      return { type: whole ? "integer" : "number", example: 1 };
    }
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
      const first = (def.options as z.ZodTypeAny[])[0];
      return describeField(name, first);
    }
    default:
      return { type: "string", example: `<${name}>` };
  }
}

function missingMessage(tool: string, shape: z.ZodRawShape, missing: string[]): string {
  const fields = missing.map((name) => ({ name, ...describeField(name, shape[name]) }));
  const list = fields.map((f) => `\`${f.name}\` (${f.type})`).join(", ");
  const example = fields.map((f) => `"${f.name}": ${JSON.stringify(f.example)}`).join(", ");
  return `Missing required parameter${fields.length > 1 ? "s" : ""} ${list} for \`${tool}\`. Send ${
    fields.length > 1 ? "them" : "it"
  } too, for example { ${example} }.`;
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
  const found = await ctx.lookup({ ...kind, path: kind.path }, short);
  if (found.length === 0) {
    throw new Error(
      `No ${kind.label} has an id that starts with \`${short}\`. ` +
        `Read the list of ${kind.label}s and pass a full id.`,
    );
  }
  if (found.length > 1) {
    const names = found.map((c) => `${c.name ? `${c.name} ` : ""}(${c.id})`).join("; ");
    throw new Error(
      `\`${short}\` could be any of ${found.length} ${kind.label}s: ${names}. ` +
        `Not guessing — pass the full id of the one you mean.`,
    );
  }
  const [one] = found;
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
  if (missing.length > 0) throw new Error(missingMessage(tool, shape, missing));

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
  ) {
    super(def);
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  _parse(input: ParseIn): any {
    return this.read(input.data).then(({ data, notes }) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const attach = (result: any) => {
        if (notes.length > 0 && result.status !== "aborted" && typeof result.value === "object" && result.value !== null) {
          NOTES.set(result.value, notes);
        }
        return result;
      };
      const result = super._parse({ ...input, data });
      return result instanceof Promise ? result.then(attach) : attach(result);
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

/** The lookup of a short id: the list of its sort, read page by page up to a bound. */
function lookupWith(client: AxonityClient): Lookup {
  return async (kind, short) => {
    const found: Candidate[] = [];
    const start = short.toLowerCase();
    let cursor: string | undefined;
    for (let page = 0; page < LOOKUP_PAGES; page++) {
      const body = await client.get<unknown>(kind.path, { limit: LOOKUP_PAGE_SIZE, cursor });
      const rows = Array.isArray(body) ? body : (body as { items?: unknown } | null)?.items;
      for (const row of Array.isArray(rows) ? (rows as Record<string, unknown>[]) : []) {
        if (typeof row.id !== "string" || !row.id.toLowerCase().startsWith(start)) continue;
        const name = row.name ?? row.title ?? row.entityName ?? row.summary;
        found.push({ id: row.id, ...(typeof name === "string" ? { name } : {}) });
      }
      const next = (body as { nextCursor?: unknown } | null)?.nextCursor;
      if (typeof next !== "string" || next === "") break;
      cursor = next;
    }
    return found;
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
): ToolRegistrar {
  const ctx: InputContext = { entityPaths, lookup: lookupWith(client) };
  const register = server.tool as unknown as (...args: unknown[]) => unknown;
  const tool = (name: string, ...rest: unknown[]) => {
    const last = rest.length - 1;
    const at = rest.findIndex(isShape);
    if (at < 0 || typeof rest[last] !== "function") return register.call(server, name, ...rest);
    const shape = rest[at] as z.ZodRawShape;
    const handler = rest[last] as Handler;
    const answering: Handler = async (args, extra) =>
      withNotes(
        await handler(args, extra),
        typeof args === "object" && args !== null ? NOTES.get(args) : undefined,
      );
    const registered = register.call(server, name, ...rest.slice(0, last), answering) as
      | { inputSchema?: { _def?: z.ZodObject<z.ZodRawShape>["_def"] } }
      | undefined;
    const built = registered?.inputSchema?._def;
    if (registered && built) {
      registered.inputSchema = new InputLayer(built, (data) => readInput(name, shape, data, ctx)) as never;
    }
    return registered;
  };
  return { tool: tool as ToolRegistrar["tool"] };
}
