import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import type { AxonityClient } from "../src/client.js";
import { TOKEN_ROUTE_CLASSES } from "../src/generated/tokenRouteClasses.js";
import { registerAll, registerHosted } from "../src/index.js";
import {
  NOT_IN_TABLE,
  type TokenRoute,
  reachOf,
  recordTools,
  routeLookup,
  routesPerTool,
} from "../src/routeClasses.js";
// @ts-expect-error — a plain .mjs script, imported for its renderer
import { renderModule } from "../scripts/generate-token-route-classes.mjs";

/**
 * A tool's description says what the tool does, the same for every token. What
 * a personal token may do on the routes a tool calls is the backend's table,
 * pinned as a fixture and enforced at the call.
 */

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

/** Words that say who may call a tool or what a token may do: the refusal says that, not the text. */
const RIGHTS_WORDS =
  /personal token|service token|closed to tokens|not available with|needs a token with|read-only (service )?token|administrators? only|administrator-only|created by an administrator|Run actions|Build and change objects/i;

describe("no tool description says who may call it or what a token may do", () => {
  const local = recordTools((s, c) => registerAll(s as never, c), {} as AxonityClient);

  it("over every tool of the hosted connector (personal tokens), the text is what the tool wrote", () => {
    expect(recorded.length).toBeGreaterThan(400);
    const offenders = recorded.filter((t) => RIGHTS_WORDS.test(t.description)).map((t) => t.name);
    expect(offenders).toEqual([]);
  });

  it("over every tool of the local connector (service tokens)", () => {
    expect(local.length).toBeGreaterThan(400);
    const offenders = local.filter((t) => RIGHTS_WORDS.test(t.description)).map((t) => t.name);
    expect(offenders).toEqual([]);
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
        expect(reachOf(routes.get(name) ?? [], lookup).closed, name).toEqual([]);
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

  it("a route the table does not know is closed, as the backend treats it", () => {
    const reach = reachOf([{ method: "GET", path: "/api/v1/nowhere" }], routeLookup({}));
    expect(reach.closed).toEqual([NOT_IN_TABLE]);
  });

  it("an administrator-only action is counted as an action that needs the role", () => {
    const reach = reachOf(
      [{ method: "POST", path: "/api/v1/runs/r1/restart" }],
      routeLookup({ "POST /api/v1/runs/{run_id}/restart": { class: "actie_beheerder" } }),
    );
    expect(reach).toMatchObject({ actions: true, admin: true, change: false, closed: [] });
  });

  it("the renderer refuses a class it does not know", () => {
    expect(() => renderModule({ "GET /x": { class: "open" } })).toThrow(/unknown class/);
  });
});
