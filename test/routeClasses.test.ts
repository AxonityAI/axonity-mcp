import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import type { z } from "zod";

import type { AxonityClient } from "../src/client.js";
import type { CalledRoute } from "../src/contract.js";
import { TOKEN_ROUTE_CLASSES } from "../src/generated/tokenRouteClasses.js";
import { registerAll, registerHosted } from "../src/index.js";
import { type TokenRoute, recordTools, routesPerTool } from "../src/routeClasses.js";
import { CONVENTIONS } from "../src/tools/conventions.js";
// @ts-expect-error — a plain .mjs script, imported for its renderer
import { renderModule } from "../scripts/generate-token-route-classes.mjs";

/**
 * A tool's description says what the tool does, the same for every token. What
 * a personal token may do on the routes a tool calls is the backend's table,
 * pinned as a fixture and enforced at the call.
 */

function segments(path: string): string[] {
  return path.split("?")[0].replace(/^\/+|\/+$/g, "").split("/");
}

/** A lookup from a concrete call to its row, templates split once. */
function routeLookup(
  table: Readonly<Record<string, TokenRoute>>,
): (call: CalledRoute) => { key: string; row: TokenRoute } | undefined {
  const byMethod = new Map<string, { key: string; parts: string[]; row: TokenRoute }[]>();
  for (const [key, row] of Object.entries(table)) {
    const space = key.indexOf(" ");
    const method = key.slice(0, space).toUpperCase();
    const list = byMethod.get(method) ?? [];
    list.push({ key, parts: segments(key.slice(space + 1)), row });
    byMethod.set(method, list);
  }
  return (call) => {
    const actual = segments(call.path);
    // A literal segment beats a `{param}` one: `/agents/deleted` is its own
    // route, not `/agents/{agent_id}` with the id "deleted".
    let best: { key: string; row: TokenRoute; literals: number } | undefined;
    for (const entry of byMethod.get(call.method.toUpperCase()) ?? []) {
      if (entry.parts.length !== actual.length) continue;
      let literals = 0;
      const fits = entry.parts.every((part, i) => {
        if (part.startsWith("{") && part.endsWith("}")) return true;
        literals += 1;
        return part === actual[i];
      });
      if (fits && (!best || literals > best.literals)) {
        best = { key: entry.key, row: entry.row, literals };
      }
    }
    return best && { key: best.key, row: best.row };
  };
}

const fixture = JSON.parse(
  readFileSync(
    fileURLToPath(new URL("./fixtures/token-route-classes.snapshot.json", import.meta.url)),
    "utf8",
  ),
) as Record<string, TokenRoute>;

const routes = await routesPerTool(registerHosted);
const recorded = recordTools(registerHosted, {} as AxonityClient);
const lookup = routeLookup(TOKEN_ROUTE_CLASSES);

describe("the pinned table", () => {
  it("the generated module is the fixture, rendered (run the generator after a refresh)", () => {
    const committed = readFileSync(
      fileURLToPath(new URL("../src/generated/tokenRouteClasses.ts", import.meta.url)),
      "utf8",
    );
    expect(committed).toBe(renderModule(fixture));
  });

  it("every route a hosted tool calls has a row — a missing one means the table moved", () => {
    const missing = new Set<string>();
    for (const calls of routes.values()) {
      for (const call of calls) if (!lookup(call)) missing.add(`${call.method} ${call.path}`);
    }
    expect([...missing], "refresh with: node scripts/generate-token-route-classes.mjs --flow <axonity-flow>").toEqual([]);
  });

  it("the replay reaches most tools, so the texts are not built on an empty sweep", () => {
    const reached = [...routes.values()].filter((calls) => calls.length > 0).length;
    expect(reached).toBeGreaterThan(400);
  });
});

/**
 * Words that say who may call a tool or what a token may do: the refusal says
 * that, not the text. A field the answer carries may be described as what it
 * means (`canDecide`, the `token` field `allow`/`approval`/`deny`, a 202 NOT
 * DONE YET); who may do it never.
 */
const RIGHTS_WORDS = new RegExp(
  [
    "\\btokens?\\b[^.\\n]{0,30}\\b(may|can|cannot|must)\\b",
    "\\badministrators?\\b",
    "admin only",
    "human-only",
    "\\b(author|write|read) scope\\b",
    "`(author|write)` scope",
    "personal tokens?",
    "service tokens?",
    "closed to",
    "read-only tokens?",
    "not available with",
    "Run actions",
    "Build and change objects",
    "a person's act",
    "through a token",
    "only a (human|person)",
    "\\bmay (you )?decide",
    "whether you (may|can) (approve|decide|reject)",
    "through (your own|any|the|this) tokens?",
    "refuses? it from",
    "\\b403 when",
    "token belongs",
    "belongs to[^.\\n]{0,40}\\btoken",
    "\\b(this|that|your) tokens?\\b",
    "\\btokens?'s (person|owner|clearance|scope|rights)",
    "who minted",
    "person who made",
    "whose (rights|token)",
  ].join("|"),
  "i",
);

/** Every `.describe()` text inside a parameter's zod schema, nested ones too. */
function describedTexts(schema: z.ZodTypeAny, seen = new Set<unknown>()): string[] {
  if (!schema || seen.has(schema)) return [];
  seen.add(schema);
  const out: string[] = schema.description ? [schema.description] : [];
  const def = (schema as unknown as { _def: Record<string, unknown> })._def ?? {};
  const children: unknown[] = [def.innerType, def.schema, def.type, def.valueType, def.left, def.right, def.in, def.out];
  if (typeof def.shape === "function") children.push(...Object.values((def.shape as () => object)()));
  if (Array.isArray(def.options)) children.push(...def.options);
  if (def.options instanceof Map) children.push(...def.options.values());
  if (Array.isArray(def.items)) children.push(...def.items);
  for (const child of children) {
    if (child && typeof child === "object" && "_def" in child) {
      out.push(...describedTexts(child as z.ZodTypeAny, seen));
    }
  }
  return out;
}

function offenders(tools: ReturnType<typeof recordTools>): string[] {
  const found: string[] = [];
  for (const tool of tools) {
    const texts = [
      tool.description,
      ...Object.values(tool.shape).flatMap((s) => describedTexts(s as z.ZodTypeAny)),
    ];
    for (const text of texts) {
      const hit = RIGHTS_WORDS.exec(text);
      if (hit) found.push(`${tool.name}: …${text.slice(Math.max(0, hit.index - 40), hit.index + 60)}…`);
    }
  }
  return found;
}

describe("no tool says who may call it or what a token may do", () => {
  const local = recordTools((s, c) => registerAll(s as never, c), {} as AxonityClient);

  it("over every tool and parameter of the hosted connector", () => {
    expect(recorded.length).toBeGreaterThan(400);
    expect(offenders(recorded)).toEqual([]);
  });

  it("over every tool and parameter of the local connector", () => {
    expect(local.length).toBeGreaterThan(400);
    expect(offenders(local)).toEqual([]);
  });

  it("over the guide, which is not a tool description but is read like one", () => {
    const hits = CONVENTIONS.split("\n").filter((line) => RIGHTS_WORDS.test(line));
    expect(hits).toEqual([]);
  });

  it("the pattern catches the wordings the review found (it is not an empty net)", () => {
    for (const bad of [
      "needs the token's owner to be a platform administrator",
      "never through a token",
      "A token can write permitted workspace fields",
      "the token may not start one",
      "an administrator's included",
      "a person's act in Axonity, never a token's",
      "needs the `author` scope",
      "closed to machine tokens",
      "a read-only token may call it",
      "Both are human-only actions",
      "and only a human can do it in Axonity",
      "WHETHER YOU MAY DECIDE IT",
      "whether you can approve it here",
      "the requests you sent through your own tokens",
      "the backend refuses it from this connector's token",
      "403 when 422 for an oversized focus",
      "recorded under the person the token belongs to",
      "the one this connector's token belongs to (who minted it)",
      "YOU ACT AS THE PERSON WHO MADE THIS TOKEN",
      "your token's clearance",
      "reads with this token",
    ]) {
      expect(RIGHTS_WORDS.test(bad), bad).toBe(true);
    }
    for (const fine of [
      "Scope a policy to an agent.",
      "`canDecide` is true when this request can be decided here.",
      "`canReject` is true when it can be rejected here; 403 with the module's own sentence",
      "A token you built or edited yourself is a 400.",
      "The change is recorded in your name.",
      "A 401 means the token is dead",
      "The old token keeps working for a short grace period so callers can be migrated.",
      "`token` is `approval`: the write is only a PROPOSAL",
    ]) {
      expect(RIGHTS_WORDS.test(fine), fine).toBe(false);
    }
  });

  it("a closed tool is still offered and keeps its own text: only the call is refused", () => {
    for (const name of ["delete_run", "delete_cron_schedule", "delete_conditional_trigger"]) {
      const tool = recorded.find((t) => t.name === name);
      expect(tool, name).toBeDefined();
      expect(tool!.description, name).not.toMatch(/closed to tokens|not available with/i);
    }
  });

  it("attaching and detaching policies, references and skills on an agent is open to a personal token", () => {
    for (const kind of ["policy", "reference", "skill"]) {
      for (const verb of ["attach", "detach"]) {
        const name = `${verb}_${kind}_${verb === "attach" ? "to" : "from"}_agent`;
        expect(recorded.find((t) => t.name === name), name).toBeDefined();
        const closed = (routes.get(name) ?? []).filter((call) => lookup(call)?.row.class === "dicht");
        expect(closed, name).toEqual([]);
      }
    }
  });
});

describe("the parts", () => {
  it("a literal segment wins over a parameter", () => {
    const table: Record<string, TokenRoute> = {
      "GET /api/v1/agents/{agent_id}": { class: "lezen" },
      "GET /api/v1/agents/deleted": { class: "dicht", why: "deleted list" },
    };
    const find = routeLookup(table);
    expect(find({ method: "GET", path: "/api/v1/agents/deleted" })!.key).toBe("GET /api/v1/agents/deleted");
    expect(find({ method: "GET", path: "/api/v1/agents/ag-1?x=1" })!.key).toBe("GET /api/v1/agents/{agent_id}");
    expect(find({ method: "POST", path: "/api/v1/agents/ag-1" })).toBeUndefined();
  });

  it("the renderer refuses a class it does not know", () => {
    expect(() => renderModule({ "GET /x": { class: "open" } })).toThrow(/unknown class/);
  });
});
