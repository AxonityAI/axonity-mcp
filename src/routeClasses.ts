/**
 * What a personal token may do on each route a tool calls.
 *
 * A personal token (`axp_…`, axonity-flow `personal_access_tokens`) acts as one
 * person; the backend decides per route what it may do and enforces it on
 * every call (`backend/src/auth/token_route_classes.py`). A tool's description
 * says what the tool does, the same for every token: who may call it is never
 * in the text. A refused call says why (`errors.ts`).
 *
 * NOTHING HERE DECIDES. The table is the backend's (generated into
 * `generated/tokenRouteClasses.ts`), and which routes a tool calls is found by
 * replaying the tool against a recording client — the same replay the startup
 * contract check uses (`contract.ts`), per tool. Tests read both to keep the
 * pinned table and the tools in step.
 */

import { AsyncLocalStorage } from "node:async_hooks";

import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";

import type { AxonityClient } from "./client.js";
import { RELEASE_READINESS_PATH } from "./tools/readiness.js";
import {
  type CalledRoute,
  PROBE_ARGS,
  PROBE_VARIANTS,
  type ProbeServer,
} from "./contract.js";
import { annotationsFor } from "./toolAnnotations.js";

/** The five classes axonity-flow puts a route in for a personal token. */
export type RouteClass = "lezen" | "actie" | "actie_beheerder" | "configuratie" | "dicht";

/** One row of the backend's table. `why` is set on a closed route. */
export interface TokenRoute {
  class: RouteClass;
  why?: string;
}

/** The four arguments one `server.tool(...)` call registers. */
export interface RegisteredTool {
  name: string;
  description: string;
  shape: Record<string, unknown>;
  handler: (args: never, extra: never) => Promise<unknown>;
  /**
   * Whether the tool only reads (`readOnlyHint`) or also writes, as the MCP
   * annotations (toolAnnotations.ts). Stored here so the hosted connector
   * replays each tool with the rule it was built with.
   */
  annotations: ToolAnnotations;
}

/**
 * Every tool a registrar registers, as data, in registration order.
 *
 * Registering once and replaying the result is what keeps the hosted connector
 * cheap: building the 473 tools anew for every request cost ~15 MB per
 * request in flight (measured before the hosted mode was built).
 */
export function recordTools(
  register: (server: ProbeServer, client: AxonityClient) => void,
  client: AxonityClient,
): RegisteredTool[] {
  const tools: RegisteredTool[] = [];
  register(
    {
      tool: (name, description, shape, handler) =>
        tools.push({ name, description, shape, handler: handler as RegisteredTool["handler"], annotations: annotationsFor(name) }),
    },
    client,
  );
  return tools;
}

/**
 * The routes each tool calls, by tool name, found by replaying every tool
 * with the probe arguments against a client that records and sends nothing.
 *
 * A lower bound, like `collectCalledRoutes`: a route a tool picks from an
 * argument the probes do not supply is not seen. That can only make a text
 * say less than the backend will enforce, never more.
 */
export async function routesPerTool(
  register: (server: ProbeServer, client: AxonityClient) => void,
): Promise<Map<string, CalledRoute[]>> {
  const current = new AsyncLocalStorage<string>();
  const seen = new Map<string, Map<string, CalledRoute>>();
  const record = (method: string) => async (path: string) => {
    const tool = current.getStore();
    if (tool !== undefined) {
      const calls = seen.get(tool) ?? new Map<string, CalledRoute>();
      calls.set(`${method} ${path}`, { method, path });
      seen.set(tool, calls);
    }
    // As in `collectCalledRoutes`: the release route answers with a list of members.
    return (path === RELEASE_READINESS_PATH ? { members: [] } : {}) as never;
  };
  const recorder = {
    get: record("GET"),
    post: record("POST"),
    put: record("PUT"),
    patch: record("PATCH"),
    del: record("DELETE"),
  } as unknown as AxonityClient;

  const tools = recordTools(register, recorder);
  for (const overlay of PROBE_VARIANTS) {
    const args = { ...PROBE_ARGS, ...overlay } as never;
    for (const tool of tools) {
      try {
        await current.run(tool.name, () => tool.handler(args, {} as never));
      } catch {
        /* A handler that rejects the probe arguments contributes no route. */
      }
    }
  }
  const out = new Map<string, CalledRoute[]>();
  for (const tool of tools) out.set(tool.name, [...(seen.get(tool.name)?.values() ?? [])]);
  return out;
}
