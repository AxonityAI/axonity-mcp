/**
 * Asking the deploy what it can do, once, at startup (axonity-mcp#48 M2).
 *
 * `src/errors.ts` already turns a 405, or a 404 on a route it records adding,
 * into a skew message (a 404 on a route with an id reads as "most likely no
 * such id" first) — but only AFTER the call has failed, which means a user is mid-task on the
 * one call that mattered. And it decides which 404s count from `ROUTES_ADDED_IN`,
 * a list this repository keeps by hand about routes the server owns. That is the
 * shape of #32 and #44, and it has the same failure mode: a route added here
 * without an entry there reports as "no such id" forever.
 *
 * `GET /api/v1/contract` (axonity-flow#806) is the proactive replacement. It
 * returns every mounted route, derived from the running app so it cannot drift,
 * plus a hash to cache on. It is authenticated but TENANT-AGNOSTIC — a
 * read-only service token is enough, so this check never needs write scope.
 *
 * An unavailable diagnostic endpoint only warns. A readable contract switches
 * off tools with missing routes, changed forms, or an unsupported connector
 * version (#2718). Reports go to STDERR and MCP instructions, never stdout.
 */

import type { AxonityClient } from "./client.js";
import { ROUTE_SHAPES, ROUTE_SHAPE_VARIANTS } from "./generated/routeShapes.js";
import { CONNECTOR_VERSION } from "./version.js";
import { READINESS_PATH, RELEASE_READINESS_PATH } from "./tools/readiness.js";
import { AGENT_PLACEMENT_PATH, KNOWLEDGE_CHOICES_PATH } from "./tools/architectureCheck.js";
import { AxonityApiError, ROUTES_ADDED_IN, SKEW_EITHER_WAY } from "./errors.js";
// A cycle (routeClasses reads PROBE_ARGS from here), safe because each side
// uses the other only inside functions, never while the module loads.
import { routesPerTool } from "./routeClasses.js";

/** `GET /api/v1/contract`. `routes` are "METHOD /path/{template}" strings. */
export interface ContractResponse {
  buildVersion?: unknown;
  environment?: unknown;
  routes?: unknown;
  contractHash?: unknown;
  routeShapes?: unknown;
  minConnectorVersion?: unknown;
}

/** The minimal `.tool()` surface the registrar needs — same shape as index.ts. */
export interface ProbeServer {
  tool: (
    name: string,
    description: string,
    schema: Record<string, unknown>,
    handler: (args: never) => Promise<unknown>,
  ) => void;
}

/**
 * One filled-in value per argument name any tool takes, so a blind replay
 * reaches as much of the route surface as possible.
 *
 * This is how the connector knows which routes it needs WITHOUT keeping a list
 * of them: it runs its own tools against a recording client and watches. A
 * hand-written route list would be the very thing #48 M2 exists to delete.
 *
 * Shared with `conformance.test.ts` and `exclusions.test.ts` deliberately. They
 * each carried their own copy, the copies had to be edited in lockstep, and a
 * probe fixture that has drifted silently narrows what the sweep reaches.
 */
export const PROBE_ARGS: Record<string, unknown> = {
  id: "x", workflowId: "x", agentId: "x", toolId: "x", runId: "x", approvalId: "x",
  flowId: "x", methodId: "x", snippetId: "x", flowStepId: "x", methodStepId: "x",
  linkId: "x", webhookId: "x",
  scheduleId: "x", triggerId: "x", secretId: "x", versionId: "x", version: 1,
  majorVersion: 1, expectedVersion: 1, displayOrder: 0, name: "x",
  cronExpr: "0 0 * * *", conditionText: "x", repeatIntervalMinutes: 5,
  target: "system", confirm: true, document: {}, fields: {},
  mutations: [{ type: "add_step", payload: {} }], snippetIds: ["a"], runIds: ["a"],
  workflows: [{ id: "x", expectedVersion: 1 }],
  functions: [{ name: "f", code: "def f(): pass" }], code: "x",
  requests: [{ entityType: "tool", entityId: "x" }],
  entityKind: "skill", entityId: "x", batchId: "x", stepId: "x", answer: "x",
  message: "x", templateId: "x", releaseId: "x", payload: {},
  toolboxId: "x", toolIds: ["t-1"], authConfig: null, description: "x",
  digest: "d", invocationId: "x", itemCap: 50, enabled: true, rules: [{}],
  fileId: "x", uploadId: "x", sizeBytes: 3, sha256: "a".repeat(64),
  changes: [{ key: "example", operation: "set", value: null, expectedRevision: null }],
  // upload_run_input_file: the bytes as base64, never a `path` — the replay
  // runs at startup and must not read the disk.
  contentBase64: "eA==", filename: "x", contentType: "text/plain",
};

/**
 * Argument overlays the replay runs IN ADDITION to `PROBE_ARGS` alone.
 *
 * A blind sweep with one fixed argument set is a LOWER bound on what the tools
 * reach, and the gap is not evenly spread: a handful of tools pick their route
 * FROM an argument, so one probe pass sees one of their routes and misses the
 * rest. `list_templates` chooses between four catalogue paths on `kind`;
 * `list_dependent_agents` and `list_workflows_using` choose on `entityKind`;
 * `validate_workflow` takes EXACTLY ONE of `workflowId`/`document`, so the base
 * set — which supplies both — makes it fire nothing at all.
 *
 * That under-reporting is not theoretical. It made a coverage audit name three
 * template routes as uncovered when `list_templates` had reached them all
 * along. A measurement that quietly reads low is worse than no measurement,
 * because it generates work that did not need doing.
 *
 * Each overlay is merged over `PROBE_ARGS` and replayed as its own pass. An
 * `undefined` value REMOVES an argument, which is how the two shapes of
 * `validate_workflow` are reached.
 */
export const PROBE_VARIANTS: Record<string, unknown>[] = [
  {},
  // list_templates — one path per catalogue.
  { kind: "agent" },
  { kind: "tool" },
  { kind: "workflow" },
  // list_dependent_agents — the three library kinds.
  { entityKind: "policy" },
  { entityKind: "reference_doc" },
  // list_workflows_using — the five document-reference kinds.
  { entityKind: "tool" },
  { entityKind: "agent" },
  { entityKind: "method" },
  { entityKind: "flow" },
  { entityKind: "output_schema" },
  { entityKind: "workflow" },
  // validate_workflow — exactly one of the two, never both.
  { document: undefined },
  { workflowId: undefined },
  // get_measure_formula_spec — the workspace's vocabulary only when asked.
  { includeWorkspace: true },
  // list_conversations — the per-dashboard route instead of the
  // cross-dashboard one. (start_conversation reads it too; harmless.)
  { dashboardId: "x" },
];

/** A route a tool actually called, as observed by the recording client. */
export interface CalledRoute {
  method: string;
  path: string;
}

/**
 * Every route this build's tools call, found by replaying them.
 *
 * Nothing leaves the process: the client is a recorder. A handler that rejects
 * the probe arguments is simply skipped — it contributes no route, which makes
 * this a LOWER bound on what the connector needs and therefore safe: the check
 * can miss a route, but it cannot invent one.
 */
export async function collectCalledRoutes(
  register: (server: ProbeServer, client: AxonityClient) => void,
): Promise<CalledRoute[]> {
  const calls: CalledRoute[] = [];
  const record = (method: string) => async (path: string) => {
    calls.push({ method, path });
    // The release route answers with a list of members; a release request that
    // meets none reads the answer as unreadable and never reaches its POST.
    return (path === RELEASE_READINESS_PATH ? { members: [] } : {}) as never;
  };
  const recorder = {
    get: record("GET"),
    post: record("POST"),
    put: record("PUT"),
    patch: record("PATCH"),
    del: record("DELETE"),
  } as unknown as AxonityClient;

  const handlers: ((args: never) => Promise<unknown>)[] = [];
  register({ tool: (_n, _d, _s, handler) => handlers.push(handler) }, recorder);

  for (const overlay of PROBE_VARIANTS) {
    const args = { ...PROBE_ARGS, ...overlay } as never;
    for (const handler of handlers) {
      try {
        await handler(args);
      } catch {
        /* Arg-shape mismatch is fine — only routes that fired are collected. */
      }
    }
  }

  // DEDUPLICATED, because every consumer of this list is a SET question —
  // "which routes does this build call" — and the replay above asks it once per
  // probe variant. Fourteen variants over three hundred handlers is ~4,400
  // observations of a few hundred distinct routes, and both readers then match
  // each one against the whole route surface: 2.2M comparisons where 150k
  // would do. `missingFromContract` already collapses the duplicates into a
  // Set, and the completeness sweep does the same, so nothing downstream can
  // tell the difference — it was paying for repetition it then discarded.
  //
  // It is not only a test cost. This runs at connector STARTUP, ahead of the
  // transport, on any deploy whose contract hash has changed.
  const seen = new Set<string>();
  return calls.filter((call) => {
    const key = `${call.method} ${call.path}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Split a path into segments, dropping any query string. */
function segments(path: string): string[] {
  return path.split("?")[0].replace(/^\/+|\/+$/g, "").split("/");
}

/** Does a concrete path match a "METHOD /a/{b}/c" contract entry? */
export function matchesRoute(call: CalledRoute, entry: string): boolean {
  const space = entry.indexOf(" ");
  if (space < 0) return false;
  if (entry.slice(0, space).toUpperCase() !== call.method.toUpperCase()) return false;

  const template = segments(entry.slice(space + 1));
  const actual = segments(call.path);
  return (
    template.length === actual.length &&
    template.every(
      (part, i) => (part.startsWith("{") && part.endsWith("}")) || part === actual[i],
    )
  );
}

/**
 * Routes this build needs that the deploy does not mount, as "METHOD /path".
 *
 * Deduplicated by template rather than by concrete path: `read_workflow` and
 * `update_workflow` both hit `/workflows/{id}`, and reporting one absence twice
 * makes a short list look like an emergency.
 */
export function missingFromContract(
  calls: CalledRoute[],
  routes: string[],
): string[] {
  const missing = new Set<string>();
  for (const call of calls) {
    if (routes.some((entry) => matchesRoute(call, entry))) continue;
    missing.add(`${call.method} ${call.path}`);
  }
  return [...missing].sort();
}

/**
 * What added a route, when this repository happens to know.
 *
 * `ROUTES_ADDED_IN` stops being a source of truth here and becomes ANNOTATION:
 * the contract check has already established that a route is missing, and this
 * only enriches the sentence. An entry that is absent costs a clause, not a
 * wrong answer — which is the whole difference from using it to DECIDE whether
 * a 404 counts.
 */
function attribute(route: string): string {
  const known = addedBy(route);
  return known ? `${route}  — added by ${known}` : route;
}

function addedBy(route: string): string | undefined {
  const path = route.slice(route.indexOf(" ") + 1);
  return ROUTES_ADDED_IN.find((entry) => entry.pattern.test(path))?.addedBy;
}

/**
 * Which side moved, as far as this build can know.
 *
 * A route this repository records ADDING is missing because the backend has
 * not got it yet: the backend is older. Any other missing route says nothing
 * about direction — the backend may also have REMOVED it, as axonity-flow#2176
 * removed the persona routes while this connector still called them, and then
 * "the backend is older, pin an older connector" is the wrong way round and
 * the wrong fix. So the verdict is only as strong as the evidence.
 */
export function skewDirection(missing: string[]): string {
  if (missing.length > 0 && missing.every((route) => addedBy(route))) {
    return (
      "The backend is OLDER than this connector. Tell your human which Axonity " +
      "environment this token points at, or pin an older connector."
    );
  }
  return SKEW_EITHER_WAY;
}


/** Resolve `promise`, or `undefined` if it takes longer than `ms`. */
async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), ms);
        // Do not hold the process open for a check that is already too late.
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export interface ContractCheckOptions {
  /** Base URL, used to key the cache so two tenants do not share a verdict. */
  apiUrl: string;
  /** Where to write the report. Defaults to stderr — stdout is the MCP channel. */
  log?: (message: string) => void;
  /** How long to wait before giving up on the check. Defaults to 5s. */
  timeoutMs?: number;
  /** Retained for callers; compatibility is now always checked afresh. */
  ignoreCache?: boolean;
  /** Release gates check the candidate version before npm changes package.json. */
  connectorVersion?: string;
}

/** What the startup check concluded, and what the server should do about it. */
export interface BackendPlan {
  status: "ok" | "missing" | "incompatible" | "unavailable" | "cached" | "timeout";
  /**
   * Tools to leave out, each with the routes it needs that the backend does
   * not mount. A tool is left out WHOLE when any one of its routes is missing:
   * a tool that works for some arguments and 404s for others is worse than
   * one that is plainly not there.
   */
  hidden: Map<string, string[]>;
  /** Appended to the server instructions, so the agent reads it once. */
  notice?: string;
}

/** How many tool names the notice spells out before it says "and N more". */
const NOTICE_NAMES = 40;

/** The sentence an agent reads when tools were left out. */
export function missingToolsNotice(
  hidden: Map<string, string[]>,
  build: string,
  environment: string,
): string {
  const names = [...hidden.keys()].sort();
  const shown = names.slice(0, NOTICE_NAMES).join(", ");
  const more = names.length > NOTICE_NAMES ? ` and ${names.length - NOTICE_NAMES} more` : "";
  const routes = [...new Set([...hidden.values()].flat())];
  const fix =
    skewDirection(routes) === SKEW_EITHER_WAY
      ? "Tell your human the backend and this connector are out of step: update the Axonity environment, or this connector."
      : "If you need one, tell your human to update the Axonity environment.";
  return (
    `This Axonity backend (build ${build}, ${environment}) does not have ` +
    `${names.length} tool(s) of this connector, so they are switched off: ` +
    `${shown}${more}. ${fix}`
  );
}

/** What an agent reads when the check could not run, and every tool stays. */
export const CONTRACT_UNREADABLE_NOTICE =
  "The connector could not read which routes this Axonity backend serves, so every tool is " +
  "offered. On an older backend some may fail with a version message; if one does, tell your " +
  "human to update the Axonity environment.";

const FORM_UNREADABLE_NOTICE =
  "This backend may be older: the connector could not fully check route forms " +
  "or its supported version. Tools with available routes stay offered; ask your " +
  "human to update the backend if a call fails with a version message.";

function versionParts(value: unknown): number[] | undefined {
  if (typeof value !== "string") return undefined;
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(value.trim());
  return match?.slice(1).map(Number);
}

/** Prefer literal paths over parameter routes when both match a concrete call. */
function routeFor(call: CalledRoute, entries: string[]): string | undefined {
  return entries.filter((entry) => matchesRoute(call, entry)).sort((a, b) =>
    (a.match(/\{/g)?.length ?? 0) - (b.match(/\{/g)?.length ?? 0),
  )[0];
}

/**
 * Ask the deploy what it mounts, and decide which tools to offer.
 *
 * Contract readable: tools need mounted routes, matching known forms, and a
 * supported connector version. The rest are left out and named on stderr and
 * in the agent's instructions. Missing metadata only warns.
 *
 * Contract NOT readable (no `/contract` route, network, auth, timeout): every
 * tool is offered, with a warning. The other choice — a pinned list of tools
 * known to work on "old" backends — was rejected: it is a hand-kept list
 * (exactly what #48 M2 removed), every known deploy already serves
 * `/contract` (axonity-flow#806 predates them), and an unreadable contract is
 * far more often a passing network or token problem on a CURRENT backend,
 * where cutting tools on a guess would break what works. A tool that then
 * hits a missing route still fails with the skew message from `errors.ts`.
 *
 * Never throws.
 */
export async function followBackendContract(
  client: AxonityClient,
  register: (server: ProbeServer, client: AxonityClient) => void,
  options: ContractCheckOptions,
): Promise<BackendPlan> {
  const log = options.log ?? ((message: string) => console.error(message));
  const everything = (status: BackendPlan["status"], why: string): BackendPlan => {
    log(`Axonity: ${why} Offering every tool; ones the backend lacks will fail.`);
    return { status, hidden: new Map(), notice: CONTRACT_UNREADABLE_NOTICE };
  };

  let contract: ContractResponse | undefined;
  try {
    contract = await withTimeout(
      client.get<ContractResponse>("/api/v1/contract"),
      options.timeoutMs ?? 5_000,
    );
  } catch (cause) {
    const status = cause instanceof AxonityApiError ? cause.status : 0;
    const what =
      status === 404 || status === 405
        ? "this backend has no contract route (older than axonity-flow#806)"
        : status
          ? `reading the backend contract failed (${status})`
          : `reading the backend contract failed (${(cause as Error)?.message ?? "network"})`;
    return everything("unavailable", `could not read the backend contract: ${what}.`);
  }

  if (contract === undefined) {
    return everything("timeout", "could not read the backend contract in time.");
  }

  if (!contract || typeof contract !== "object") {
    return everything("unavailable", "could not read the backend contract: invalid response.");
  }
  const routes = Array.isArray(contract.routes)
    ? contract.routes.filter((entry): entry is string => typeof entry === "string")
    : [];
  if (routes.length === 0) {
    return everything("unavailable", "could not read the backend contract: it lists no routes.");
  }

  // Never cache a verdict using the backend hash alone: another connector
  // version/snapshot or a changed minimum can have a different verdict.
  const connector = options.connectorVersion ?? CONNECTOR_VERSION;
  const actualVersion = versionParts(connector);
  const minimum = versionParts(contract.minConnectorVersion);
  const tooOld = actualVersion && minimum && actualVersion.some((part, i) =>
    part < minimum[i] && actualVersion.slice(0, i).every((p, j) => p === minimum[j]),
  );
  const shapes = contract.routeShapes && typeof contract.routeShapes === "object" && !Array.isArray(contract.routeShapes)
    ? contract.routeShapes as Record<string, unknown> : undefined;
  let incomplete = !shapes || !minimum || !actualVersion;
  const hidden = new Map<string, string[]>();
  const changed = new Set<string>();
  const expectedRoutes = Object.keys(ROUTE_SHAPES);
  for (const [tool, allCalls] of await routesPerTool(register)) {
    // Routes a tool can do without: the readiness read after a write, and the
    // read of a release's members before it is requested. A deploy that lacks
    // one (an older Flow) must not switch off every create and update or the
    // request of a release: the answer says there is no verdict, or the
    // request is sent as before. Architecture review also keeps working without
    // workspace knowledge or the live placement read: it reports unavailability.
    const calls = allCalls.filter(
      (call) =>
        call.path !== READINESS_PATH &&
        call.path !== RELEASE_READINESS_PATH &&
        call.path !== KNOWLEDGE_CHOICES_PATH &&
        !matchesRoute(call, `GET ${AGENT_PLACEMENT_PATH}`),
    );
    const missing = missingFromContract(calls, routes);
    for (const call of calls) {
      const remote = routeFor(call, routes);
      if (!remote) continue;
      const expected = routeFor(call, expectedRoutes);
      if (!expected || typeof shapes?.[remote] !== "string" || !shapes[remote]) {
        incomplete = true;
        continue;
      }
      // The same form may be spelled differently by another FastAPI release
      // (file fields: format binary / contentMediaType); every spelling counts.
      if (shapes[remote] !== ROUTE_SHAPES[expected] && !ROUTE_SHAPE_VARIANTS[expected]?.includes(shapes[remote] as string)) {
        missing.push(remote);
        changed.add(remote);
      }
    }
    if (tooOld && calls.length) missing.push(`requires connector ${String(contract.minConnectorVersion)} or newer`);
    if (missing.length > 0) hidden.set(tool, [...new Set(missing)]);
  }

  if (hidden.size === 0) {
    if (incomplete) log(`Axonity: warning: ${FORM_UNREADABLE_NOTICE}`);
    return { status: "ok", hidden, ...(incomplete ? { notice: FORM_UNREADABLE_NOTICE } : {}) };
  }

  const build =
    typeof contract.buildVersion === "string" ? contract.buildVersion : "unknown";
  const environment =
    typeof contract.environment === "string" ? contract.environment : "unknown";
  if (tooOld || changed.size) {
    const reason = tooOld
      ? `Connector ${connector} is too old. Use connector ${String(contract.minConnectorVersion)} or newer for this backend.`
      : `Connector ${connector} is ahead of or out of step with this backend: ${changed.size} route form(s) changed. ` +
        `Use a connector built for backend ${build} (backend minimum: ${String(contract.minConnectorVersion ?? "unknown")}), ` +
        `or update the backend to match connector ${connector}. The minimum alone does not guarantee matching forms.`;
    const notice = `This Axonity backend (build ${build}, ${environment}) cannot serve these tools with this connector. ` +
      `${reason} Switched off: ${[...hidden.keys()].sort().join(", ")}. Other tools remain available.`;
    log(`Axonity: ${notice}`);
    return { status: "incompatible", hidden, notice: notice + (incomplete ? ` ${FORM_UNREADABLE_NOTICE}` : "") };
  }
  const missing = [...new Set([...hidden.values()].flat())].sort();

  log(
    `Axonity: this backend does not have ${missing.length} route(s) this ` +
      `connector needs.\n` +
      `  Backend: ${build} (${environment}) at ${options.apiUrl}\n` +
      missing.map((route) => `  - ${attribute(route)}`).join("\n") +
      `\n${skewDirection(missing)}\n` +
      `Switched off for this session (${hidden.size}): ` +
      `${[...hidden.keys()].sort().join(", ")}. Everything else works.` +
      (incomplete ? `\nWarning: ${FORM_UNREADABLE_NOTICE}` : ""),
  );
  return { status: "missing", hidden, notice: missingToolsNotice(hidden, build, environment) + (incomplete ? ` ${FORM_UNREADABLE_NOTICE}` : "") };
}

/**
 * The startup check as a verdict only. Kept for callers that want the status
 * without the plan; it is `followBackendContract` underneath.
 */
export async function reportContractSkew(
  client: AxonityClient,
  register: (server: ProbeServer, client: AxonityClient) => void,
  options: ContractCheckOptions,
): Promise<BackendPlan["status"]> {
  return (await followBackendContract(client, register, options)).status;
}
