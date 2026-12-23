/**
 * How long an answer may be, and how the rest is read (#171).
 *
 * A client refuses an answer past its own limit (Claude Code: 25,000 tokens
 * and a fixed 50,000 characters), and the call that SUCCEEDED turns into an error: 351 of 56,515 calls in the
 * chat analysis, the smallest answer refused about 54 KB, the largest about
 * 15 MB. This layer measures every answer of a read tool at the one place all
 * of them pass, and an answer past `ANSWER_LIMIT` is given in parts:
 *
 * - an answer with long lists is cut between rows: each part holds the same
 *   fields, with a window of every long list, so the part reads like the whole;
 * - a list whose rows are too wide for that (one invocation with hundreds of
 *   tool calls) is cut one level deeper, between the rows of the lists inside;
 * - an answer without such lists (text, a long string, one huge row) is cut
 *   into pieces of text, at a line end where there is one;
 * - every part says what it shows and what is left, `nextCursor` and `hasMore`
 *   included, and the last part has `hasMore` false. Nothing is dropped silently.
 *
 * The cursor is opaque and holds no state on the server: the tool, a hash of
 * the call's arguments, a hash of the whole answer and the position. The next
 * part reads the answer again and cuts at that position, so a cursor made for
 * an answer that has changed since (a run that is still going) or for another
 * call is refused, with how to start again, never a part of something else.
 * The state is a hash and not a copy of the answer: nothing is cached.
 *
 * A tool that already has a `cursor` of its own (`list_workflow_runs`: the page
 * of Flow) keeps it: a cursor of this layer holds Flow's cursor of the page it
 * cut, a cursor of Flow passes through untouched, so there is one name.
 */

import { createHash } from "node:crypto";

import { z } from "zod";

import type { ToolRegistrar } from "./toolInput.js";
import { isAnnotations } from "./toolAnnotations.js";

/**
 * The most characters of one answer.
 *
 * Claude Code (docs: "MCP output limits and warnings", code.claude.com/docs/en/mcp)
 * saves a successful text result to a file once it is longer than 50,000
 * characters, whatever its token count, and warns past 25,000 tokens (the
 * default of `MAX_MCP_OUTPUT_TOKENS`, which a user may change). The smallest
 * answer refused in the chat analysis was about 54,000 characters, which fits
 * the fixed 50,000 characters. 40,000 stays under that with room for what a
 * client or another layer adds (a second text block of the input layer), and
 * is at most about 25,000 tokens from 1.6 characters per token up; indented
 * JSON is about 3. The token limit is the risk for a part full of ids or
 * hashes; clients with a smaller window get parts too, only more of them.
 */
export const ANSWER_LIMIT = 40_000;

/** Room kept for the fields a part adds (cursor, what is shown, the note) and a part's own header and footer; they measure about 1,000. */
const RESERVE = 1_500;
/** A list shorter than this stays whole in every part: it is part of the shape, not the bulk. */
const MIN_LIST = 1_000;
/** How deep a list is looked for; a list deeper than this is not cut between rows (the text is). */
const MAX_DEPTH = 6;
const PREFIX = "mcp1.";

export interface CursorState {
  /** The tool. */
  t: string;
  /** A hash of the call's arguments. */
  a: string;
  /** A hash of the whole answer. */
  f: string;
  /** The position: a row of the lists together, or a character of the text. */
  o: number;
  /** The tool's own cursor of the page that was cut, for a tool that has one. */
  c?: string;
}

const hash = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 16);
const pretty = (value: unknown) => JSON.stringify(value, null, 2);

export const encodeCursor = (state: CursorState): string =>
  PREFIX + Buffer.from(JSON.stringify(state), "utf8").toString("base64url");

export function decodeCursor(cursor: string): CursorState | undefined {
  if (!cursor.startsWith(PREFIX)) return undefined;
  try {
    const state = JSON.parse(Buffer.from(cursor.slice(PREFIX.length), "base64url").toString("utf8")) as Partial<CursorState>;
    const { t, a, f, o, c } = state;
    if (typeof t !== "string" || typeof a !== "string" || typeof f !== "string") return undefined;
    if (typeof o !== "number" || !Number.isInteger(o) || o < 0) return undefined;
    if (c !== undefined && typeof c !== "string") return undefined;
    return { t, a, f, o, ...(c !== undefined ? { c } : {}) };
  } catch {
    return undefined;
  }
}

/** The same text for the same value whatever the order of its keys. */
const canonical = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).filter((key) => record[key] !== undefined).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
};

type Path = readonly string[];
interface List {
  path: Path;
  rows: unknown[];
}

/**
 * The long lists of an answer, in the order they are written. Never inside a
 * row, unless `deep`: then a list whose rows hold long lists of their own is
 * not cut itself (its rows stay, emptied of those lists) but the lists inside.
 */
function findLists(value: unknown, path: Path, out: List[], deep = false): void {
  if (path.length > MAX_DEPTH || typeof value !== "object" || value === null) return;
  if (Array.isArray(value)) {
    if (value.length < 2 || pretty(value).length < MIN_LIST) return;
    const inside: List[] = [];
    if (deep) value.forEach((row, i) => findLists(row, [...path, String(i)], inside, true));
    if (inside.length > 0) out.push(...withSiblings(value, path, inside));
    else out.push({ path, rows: value });
    return;
  }
  for (const [key, child] of Object.entries(value)) findLists(child, [...path, key], out, deep);
}

/**
 * A list that is long in one row is cut in every row. A short one at the same
 * place in another row (an invocation with 3 calls beside one with 400) would
 * otherwise stay in the part that every part repeats: it is cut with the rest,
 * so each of its rows comes once.
 */
function withSiblings(rows: unknown[], path: Path, inside: List[]): List[] {
  const sep = "\u0000";
  const relative = [...new Set(inside.map((list) => list.path.slice(path.length + 1).join(sep)))];
  const known = new Set(inside.map((list) => list.path.join(sep)));
  const all: List[] = [...inside];
  rows.forEach((row, i) => {
    for (const key of relative) {
      const keys = key.split(sep);
      const found = keys.reduce<unknown>((node, k) => (typeof node === "object" && node !== null ? (node as Record<string, unknown>)[k] : undefined), row);
      const at = [...path, String(i), ...keys];
      if (Array.isArray(found) && found.length > 0 && !known.has(at.join(sep))) all.push({ path: at, rows: found });
    }
  });
  // Document order: the position of a row in the answer is the order of these lists.
  const order = (list: List) => list.path.map((k) => (/^\d+$/.test(k) ? k.padStart(9, "0") : k)).join("\u0001");
  return all.sort((a, b) => (order(a) < order(b) ? -1 : order(a) > order(b) ? 1 : 0));
}

function replaceAt(node: unknown, path: Path, rows: unknown[]): unknown {
  if (path.length === 0) return rows;
  if (Array.isArray(node)) {
    const copy = [...node];
    copy[Number(path[0])] = replaceAt(node[Number(path[0])], path.slice(1), rows);
    return copy;
  }
  const record = node as Record<string, unknown>;
  return { ...record, [path[0]]: replaceAt(record[path[0]], path.slice(1), rows) };
}

/** What a row adds to the text of the answer it sits in: its own lines, indented as they will be, and the comma. */
function cost(row: unknown, depth: number): number {
  const text = pretty(row);
  const lines = text.split("\n").length;
  return text.length + lines * 2 * (depth + 1) + 2;
}

/** A position past the end of the answer: a cursor that cannot be from this answer. */
export class PositionError extends RangeError {}

export interface Cut {
  text: string;
  /** The position of the next part; absent on the last. */
  next?: number;
}

/** The answer as one object, if it is JSON: a bare list is the `items` of one. */
function asObject(text: string): Record<string, unknown> | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (Array.isArray(value)) return { items: value };
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : undefined;
}

/** One part of an answer with long lists, or `undefined` when cutting between rows cannot bring a part under the limit. */
function cutLists(
  root: Record<string, unknown>,
  from: number,
  cursorFor: (next: number) => string,
  limit: number,
  deep: boolean,
): Cut | undefined {
  const lists: List[] = [];
  findLists(root, [], lists, deep);
  if (lists.length === 0) return undefined;

  const bare = lists.reduce<unknown>((node, list) => replaceAt(node, list.path, []), root);
  const budget = limit - pretty(bare).length - RESERVE;
  const costs = lists.flatMap((list) => list.rows.map((row) => cost(row, list.path.length)));
  const widest = costs.reduce((most, one) => Math.max(most, one), 0);
  if (widest > budget) return undefined;

  const total = costs.length;
  if (from >= total && from > 0) throw new PositionError(`position ${from} of ${total} rows`);

  const render = (end: number): string => {
    let before = 0;
    const shown = lists.map((list) => {
      const lo = Math.min(Math.max(from - before, 0), list.rows.length);
      const hi = Math.min(Math.max(end - before, 0), list.rows.length);
      before += list.rows.length;
      return { list, lo, hi };
    });
    const part = shown.reduce<unknown>((node, one) => replaceAt(node, one.list.path, one.list.rows.slice(one.lo, one.hi)), root) as Record<string, unknown>;
    const more = end < total;
    const hidden = shown.some(({ list, lo, hi }) => lo === hi && list.rows.length > 0);
    return pretty({
      ...part,
      // A tool that pages by itself keeps its own answer on the last part.
      nextCursor: more ? cursorFor(end) : (part.nextCursor ?? null),
      hasMore: more ? true : (part.hasMore ?? false),
      answerLimit: {
        note:
          "This answer was too long to give at once, so a part of each long list is shown. " +
          (more ? "Pass nextCursor back as cursor, unchanged, for the next part." : "This is the last part.") +
          (hidden ? " A list that shows no rows here is not empty: its rows came in an earlier part or come in a later one (see from, to, total)." : "") +
          (!more && typeof part.total === "number" && "offset" in part
            ? " The tool also pages by offset and limit: more rows may follow this page, see total."
            : ""),
        lists: shown.map(({ list, lo, hi }) => ({ list: list.path.join("."), from: lo, to: hi, total: list.rows.length })),
      },
    });
  };

  let end = from;
  let used = 0;
  while (end < total && (end === from || used + costs[end] <= budget)) used += costs[end++];
  let text = render(end);
  // The estimate is exact for indented JSON; this is the guard if a row is not.
  while (text.length > limit && end - from > 1) text = render(--end);
  return { text, ...(end < total ? { next: end } : {}) };
}

/** One piece of the text, cut at a line end when one is in the second half of the piece. */
function cutText(text: string, from: number, cursorFor: (next: number) => string, limit: number): Cut {
  if (from >= text.length && from > 0) throw new PositionError(`position ${from} of ${text.length} characters`);
  const room = limit - RESERVE;
  let end = Math.min(from + room, text.length);
  if (end < text.length) {
    const lineEnd = text.lastIndexOf("\n", end - 1);
    if (lineEnd > from + room / 2) end = lineEnd + 1;
    // Never between the two halves of a character outside the basic plane.
    else if (/[\ud800-\udbff]/.test(text[end - 1])) end -= 1;
  }
  const more = end < text.length;
  const head = `[This answer was too long to give at once: characters ${from}-${end} of ${text.length}. This is a piece of the answer's JSON text, not valid JSON by itself: read the parts in order.]`;
  const foot = more
    ? `[hasMore: true. ${text.length - end} characters are left. nextCursor: ${cursorFor(end)} — pass it back as cursor, unchanged, for the next part.]`
    : "[hasMore: false. This is the last part.]";
  return { text: `${head}\n${text.slice(from, end)}\n${foot}`, ...(more ? { next: end } : {}) };
}

/**
 * The part of `text` that starts at `from` (0 for the first). Text that fits
 * and starts at 0 comes back as it is. `cursorFor` makes the cursor for the
 * position of the next part. A position past the end throws `PositionError`.
 */
export function cut(text: string, from: number, cursorFor: (next: number) => string, limit: number = ANSWER_LIMIT): Cut {
  if (from === 0 && text.length <= limit) return { text };
  const root = asObject(text);
  return (
    (root && (cutLists(root, from, cursorFor, limit, false) ?? cutLists(root, from, cursorFor, limit, true))) ||
    cutText(text, from, cursorFor, limit)
  );
}

type Handler = (args: unknown, extra: unknown) => Promise<unknown> | unknown;
interface TextResult {
  isError?: boolean;
  content: { type: string; text?: string }[];
}

/** The tools that read: what a client may refuse for its length. */
const limited = (name: string) => /^(read_|list_|get_)/.test(name) || /^axonity_(semantic_)?conventions$/.test(name);

const isFields = (value: unknown): value is z.ZodRawShape =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  Object.values(value).every(
    (field) => typeof field === "object" && field !== null && typeof (field as { safeParse?: unknown }).safeParse === "function",
  );

const refusal = (tool: string, why: string): TextResult => ({
  isError: true,
  content: [
    {
      type: "text",
      text:
        `This cursor is not valid: ${why}. ` +
        `Call ${tool} again without cursor to start over; ` +
        "a cursor only continues the answer it came with, for the same arguments.",
    },
  ],
});

/**
 * Gives every reading tool the answer limit and a `cursor` for the rest. Wraps
 * the registrar a tool is registered with, in front of whatever layer is under
 * it, so the cursor is in the schema every other layer reads.
 */
export function withAnswerLimit(server: ToolRegistrar, limit: number = ANSWER_LIMIT): ToolRegistrar {
  const register = server.tool as unknown as (...args: unknown[]) => unknown;
  const tool = (name: string, ...rest: unknown[]) => {
    // The arguments this layer reads wherever they sit, so the annotations
    // that travel between the schema and the handler (toolAnnotations.ts) do
    // not switch the limit off: a reading tool keeps its cursor either way.
    const description = rest.find((arg): arg is string => typeof arg === "string");
    const at = rest.findIndex(isFields);
    const handler = rest.length > 0 && typeof rest[rest.length - 1] === "function" ? rest[rest.length - 1] : undefined;
    const annotations = at >= 0 && rest.length > at + 2 && isAnnotations(rest[at + 1]) ? rest[at + 1] : undefined;
    if (!limited(name) || description === undefined || at < 0 || handler === undefined) {
      return register.call(server, name, ...rest);
    }
    const shape = rest[at] as z.ZodRawShape;
    const native = "cursor" in shape;
    const fields: z.ZodRawShape = native
      ? shape
      : {
          ...shape,
          cursor: z
            .string()
            .optional()
            .describe(
              "Next part of a long answer: the nextCursor of the previous part. Omit for the first.",
            ),
        };

    const answering: Handler = async (args, extra) => {
      const { cursor: given, ...others } = (typeof args === "object" && args !== null ? args : {}) as Record<string, unknown>;
      let input: Record<string, unknown> = others;
      let state: CursorState | undefined;
      if (typeof given === "string" && given.startsWith(PREFIX)) {
        state = decodeCursor(given);
        if (!state || state.t !== name) return refusal(name, "it is not a cursor this connector made for this tool");
        if (native && state.c !== undefined) input = { ...others, cursor: state.c };
      } else if (given !== undefined) {
        // The tool's own cursor passes through; a tool without one has none to take.
        if (native) input = { ...others, cursor: given };
        else if (given !== "") return refusal(name, "it is not a cursor this connector made");
      }

      const result = (await (handler as Handler)(input, extra)) as TextResult;
      const first = result?.content?.[0];
      const text = first?.type === "text" ? first.text : undefined;
      if (result?.isError || text === undefined || (!state && text.length <= limit)) return result;

      const a = hash(`${name}\n${canonical(input)}`);
      const f = hash(text);
      if (state && state.a !== a) return refusal(name, "it was made for a call with other arguments");
      if (state && state.f !== f) return refusal(name, "the answer it points into has changed since");
      const c = native && typeof input.cursor === "string" ? input.cursor : undefined;
      try {
        const part = cut(text, state?.o ?? 0, (o) => encodeCursor({ t: name, a, f, o, ...(c !== undefined ? { c } : {}) }), limit);
        return { ...result, content: [{ type: "text", text: part.text }, ...result.content.slice(1)] };
      } catch (error) {
        if (error instanceof PositionError) return refusal(name, "its position is not in this answer");
        throw error;
      }
    };
    return register.call(server, name, description, fields, ...(annotations !== undefined ? [annotations] : []), answering);
  };
  return { tool: tool as ToolRegistrar["tool"] };
}
