/**
 * Typed errors for the Axonity MCP connector.
 *
 * Every REST failure is mapped to one of these so tool handlers can return a
 * clean, actionable message to the agent — never a raw stack trace or an
 * opaque status code.
 */

/**
 * Mirrors the backend's `ErrorCode` enum (`src/error_codes.py`) — the stable,
 * machine-readable vocabulary every structured error response carries as
 * `code`. An external agent has no access to the backend repository, so this
 * is the one field worth branching on; `message` is human-readable prose that
 * can be reworded without notice.
 */
export type ErrorCode =
  | "internal_error"
  | "bad_request"
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "gone"
  | "payload_too_large"
  | "service_unavailable"
  | "upstream_error"
  | "validation_error"
  | "config_secret_leak"
  | "config_import_error"
  | "conflict"
  | "version_conflict"
  | "reference_conflict"
  | "idempotency_conflict"
  | "already_terminal"
  | "concurrency_error"
  | "admin_session_required"
  | "rate_limited"
  | "trigger_concurrency_exceeded"
  | "config_deploy_disabled"
  | "git_provider_error";

/** Codes where re-issuing the SAME request can succeed later. Mirrors `RETRYABLE_CODES`. */
export const RETRYABLE_CODES: ReadonlySet<ErrorCode> = new Set([
  "version_conflict",
  "rate_limited",
  "trigger_concurrency_exceeded",
]);

interface ErrorEnvelope {
  message?: string;
  code?: string;
  retryable?: boolean;
  detail?: unknown;
  affectedEntities?: unknown;
}

/** Recognise the structured `{error, code, retryable, message, detail?}` shape. */
function asEnvelope(body: unknown): ErrorEnvelope | undefined {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return undefined;
  const b = body as Record<string, unknown>;
  return {
    message: typeof b.message === "string" ? b.message : undefined,
    code: typeof b.code === "string" ? b.code : undefined,
    retryable: typeof b.retryable === "boolean" ? b.retryable : undefined,
    detail: "detail" in b ? b.detail : undefined,
    affectedEntities: "affectedEntities" in b ? b.affectedEntities : undefined,
  };
}

/**
 * Render the server's `detail` as a compact, readable line.
 *
 * FastAPI returns a bare string for a raised error and a list of
 * `{loc, msg, type}` objects for a 422 schema rejection. The list form is what
 * names the offending field, so it is flattened to `body.fieldName: message`
 * rather than dumped as JSON — the agent has to act on it, not read it.
 */
export function describeDetail(detail: unknown): string | undefined {
  if (detail === undefined || detail === null) return undefined;
  if (typeof detail === "string") return detail.trim() || undefined;

  if (Array.isArray(detail)) {
    const lines = detail
      .map((item) => {
        if (typeof item === "string") return item;
        if (typeof item !== "object" || item === null) return String(item);
        const { loc, msg, message } = item as {
          loc?: unknown;
          msg?: unknown;
          message?: unknown;
        };
        const where = Array.isArray(loc) ? loc.join(".") : undefined;
        const what = typeof msg === "string" ? msg : typeof message === "string" ? message : undefined;
        if (where && what) return `${where}: ${what}`;
        return what ?? where ?? JSON.stringify(item);
      })
      .filter(Boolean);
    return lines.length ? lines.join("; ") : undefined;
  }

  if (typeof detail === "object") {
    const { detail: nested, message } = detail as { detail?: unknown; message?: unknown };
    if (typeof nested === "string") return nested;
    if (typeof message === "string") return message;
    return JSON.stringify(detail);
  }

  return String(detail);
}

/** `["mailboxes", 0, "address"]` as `mailboxes[0].address`. */
function pathOf(loc: unknown[]): string {
  return loc
    .map(String)
    .reduce((out, part) => (/^\d+$/.test(part) ? `${out}[${part}]` : out ? `${out}.${part}` : part), "");
}

/** The backend's `fieldErrors` — `{loc, msg}` per field — as `path: reason` lines. */
function describeFieldErrors(fieldErrors: unknown): string | undefined {
  if (!Array.isArray(fieldErrors)) return undefined;
  const lines = fieldErrors
    .map((item) => {
      if (typeof item !== "object" || item === null) return undefined;
      const { loc, msg } = item as { loc?: unknown; msg?: unknown };
      const where = Array.isArray(loc) ? pathOf(loc) : undefined;
      const what = typeof msg === "string" ? msg : undefined;
      return where && what ? `${where}: ${what}` : (what ?? where);
    })
    .filter((line): line is string => Boolean(line));
  return lines.length ? lines.join("; ") : undefined;
}

/**
 * Render a response body for a human, whether it's the new structured
 * envelope, a bare FastAPI `detail` array/string, or something else entirely.
 * Falls back to `describeDetail` when the body doesn't look like the envelope,
 * so older/simpler error bodies still render exactly as before.
 */
function describeBody(body: unknown): string | undefined {
  const env = asEnvelope(body);
  if (!env) return describeDetail(body);

  const parts: string[] = [];
  if (env.message) parts.push(env.message);

  // `fieldErrors` names the field a refusal is about, as `loc` + `msg`; its path
  // keeps list positions, so the agent reads `mailboxes[0].address` and can
  // repair that one field. The `detail` sentences repeat the same reasons.
  const fields = describeFieldErrors((body as { fieldErrors?: unknown }).fieldErrors);
  const detailText = describeDetail(env.detail);
  if (fields) {
    parts.push(`Fix these fields: ${fields}`);
  } else if (detailText && detailText !== env.message) {
    parts.push(detailText);
  }

  if (Array.isArray(env.affectedEntities) && env.affectedEntities.length > 0) {
    parts.push(`Affects: ${env.affectedEntities.map(entityLabel).join(", ")}`);
  }

  return parts.length ? parts.join(" ") : describeDetail(body);
}

/**
 * One of the backend's `affectedEntities` as a name. They are `{id, name}`
 * objects for most kinds and plain strings for others; `String()` of an object
 * is "[object Object]", which names nothing.
 */
function entityLabel(entity: unknown): string {
  if (typeof entity === "object" && entity !== null) {
    const { name, title, id } = entity as { name?: unknown; title?: unknown; id?: unknown };
    for (const label of [name, title, id]) if (typeof label === "string" && label) return label;
    return JSON.stringify(entity);
  }
  return String(entity);
}

/** Append the server's rendered body to a base message, when there is one. */
function withDetail(base: string, body: unknown): string {
  const described = describeBody(body);
  return described ? `${base} ${described}` : base;
}

export class AxonityApiError extends Error {
  constructor(
    message: string,
    /** HTTP status that produced this error. */
    readonly status: number,
    /** The server's response body, when present (may be the structured envelope). */
    readonly detail?: unknown,
    /** The envelope's `code`, when the server sent one — branch on this, not on `message`. */
    readonly code?: string,
    /** Whether re-issuing the same request could succeed. `undefined` = unknown. */
    readonly retryable?: boolean,
  ) {
    super(message);
    this.name = "AxonityApiError";
  }
}

/** 409 — the entity was modified since the agent read it. Re-read and retry. */
export class VersionConflictError extends AxonityApiError {
  constructor(body?: unknown) {
    const env = asEnvelope(body);
    super(
      withDetail(
        "Version conflict: the entity changed since you read it. Read it again to " +
          "get the current version, then re-apply your change.",
        body,
      ),
      409,
      body,
      env?.code ?? "version_conflict",
      env?.retryable ?? true,
    );
    this.name = "VersionConflictError";
  }
}

/**
 * 409 — the entity is referenced by something published or live. Both this and
 * `VersionConflictError` are HTTP 409; the `code` is what tells them apart, and
 * it matters: retrying THIS one can never succeed on its own.
 */
export class ReferenceConflictError extends AxonityApiError {
  constructor(body?: unknown) {
    const env = asEnvelope(body);
    super(
      withDetail(
        "Reference conflict: this entity is referenced by something published or " +
          "live. This is NOT a stale-read problem — re-reading and retrying will " +
          "never succeed. Detach the reference, or unpublish the referencing " +
          "entity, then try again.",
        body,
      ),
      409,
      body,
      env?.code ?? "reference_conflict",
      env?.retryable ?? false,
    );
    this.name = "ReferenceConflictError";
  }
}

/**
 * 409 with the plain code `conflict` — the backend refused because of the state
 * the entity is in (published, locked, a name taken), not because the caller's
 * copy is out of date. Reading again and retrying changes nothing, so it must not be
 * told as a `VersionConflictError`; only `version_conflict` (or a 409 with no
 * code at all) is that.
 */
export class ConflictError extends AxonityApiError {
  constructor(body?: unknown) {
    const env = asEnvelope(body);
    super(
      withDetail(
        "Refused (409): the entity is in a state that does not allow this. This is " +
          "NOT about a changed copy — reading it again and retrying the same call " +
          "will not help; change the state the message names first.",
        body,
      ),
      409,
      body,
      env?.code ?? "conflict",
      env?.retryable ?? false,
    );
    this.name = "ConflictError";
  }
}

/**
 * An archive the backend refused because the entity is published. The backend
 * says only `conflict`; the connector read the published state before it chose
 * this code, so the code is the state, not a guess from the sentence.
 */
export class ArchiveRefusedPublishedError extends AxonityApiError {
  constructor(singular: string, body?: unknown) {
    const next =
      singular === "workflow"
        ? "Next step: unpublish_workflow (a person approves the request), then " +
          "archive_workflow again."
        : "Next step: a person unpublishes it in Axonity (no tool does), then " +
          `archive_${singular} again.`;
    super(
      `Archive refused (archive_refused_published): this ${singular} is published, ` +
        `and only a draft can be archived. ${next} Retrying now, or re-reading, ` +
        "will not help." +
        (asEnvelope(body)?.message ? ` The platform says: ${asEnvelope(body)?.message}` : ""),
      409,
      body,
      "archive_refused_published",
      false,
    );
    this.name = "ArchiveRefusedPublishedError";
  }
}

/** An archive the backend refused because something still uses the entity. */
export class ArchiveRefusedInUseError extends AxonityApiError {
  constructor(singular: string, body?: unknown) {
    const env = asEnvelope(body);
    const affected = env?.affectedEntities;
    const users = Array.isArray(affected) ? affected.map(entityLabel).join(", ") : "";
    super(
      `Archive refused (archive_refused_in_use): this ${singular} is still in use` +
        (users ? `, by: ${users}` : "") +
        ". Next step: stop that use (detach it there, or unpublish what uses it), " +
        `then archive_${singular} again. Retrying now, or re-reading, will not help.` +
        (env?.message ? ` The platform says: ${env.message}` : ""),
      409,
      body,
      "archive_refused_in_use",
      false,
    );
    this.name = "ArchiveRefusedInUseError";
  }
}

/** 404 — no such entity in this tenant (or it was deleted). */
export class NotFoundError extends AxonityApiError {
  constructor(body?: unknown) {
    const env = asEnvelope(body);
    super(
      withDetail(
        "Not found (404): no such entity in this tenant. Check the id, or list " +
          "the collection to find it. A deleted entity also reads as not found — " +
          "list_deleted_* first if you suspect that.",
        body,
      ),
      404,
      body,
      env?.code ?? "not_found",
      env?.retryable ?? false,
    );
    this.name = "NotFoundError";
  }
}

/** 401 — the token is missing, unknown, expired, or revoked. */
export class AuthError extends AxonityApiError {
  constructor(body?: unknown) {
    const env = asEnvelope(body);
    super(
      withDetail(
        "Authentication failed (401): the token is missing, invalid, expired, " +
          "or revoked. The backend deliberately returns the same message for all four " +
          "causes, so do not guess which one it is and do not retry — tell your human " +
          "the token is dead and they need a new one from Axonity.",
        body,
      ),
      401,
      body,
      env?.code ?? "unauthorized",
      env?.retryable ?? false,
    );
    this.name = "AuthError";
  }
}

/**
 * The backend's sentence for a route behind `require_admin`.
 *
 * Matched on the words because the envelope's `code` is plain `forbidden` for
 * this and for a missing scope alike, and the two need different advice: a
 * scope can be granted on the token, an administrator right comes from the
 * ROLE of the person who created the token (a token acts with that role, live
 * on every request). Telling an agent "a read-only token cannot…" here sends
 * it and its human to the token's scopes for something no scope fixes (#78).
 */
const ADMIN_ONLY_SENTENCE = /only (administrators|an administrator)\b/i;

/**
 * The platform's sentence when a whole MODULE is off in the workspace
 * ("Cortex is switched off in this workspace…"). Not the token's fault and not
 * the call's: the advice is the opposite of the scope advice, so it gets its
 * own words (axonity-mcp#88).
 */
const MODULE_OFF_SENTENCE = /is switched off in this workspace/i;

/**
 * The platform's refusal to WIDEN a label — make knowledge readable for more
 * people. Widening is publishing, and only a colleague who maintains the
 * audiences may do it; a token never can, whatever its scopes (axonity-mcp#88).
 */
const WIDENING_SENTENCE = /widen(ing)? a label/i;

/**
 * The platform's sentence for a right of a MODULE ("This needs the 'manage'
 * right of the Mail module."). Such a right needs an administrator, and a
 * token acts with the role of the person who created it, so no scope fixes it:
 * only a token created by an administrator, or an administrator, can.
 */
const MODULE_RIGHT_SENTENCE = /needs the '[^']+' right of the (.+?) module/i;

/**
 * The platform's own sentences for a personal token that may not do a call
 * (`backend/src/auth/token_route_classes.py`, `refusal`). Each names one rule
 * and what the person can do on the screen where tokens are made; the labels
 * are those of that screen.
 */
const CLOSED_TO_TOKENS_SENTENCE = /closed to tokens/i;
const WITHOUT_RUN_ACTIONS_SENTENCE = /made without 'Run actions'/i;
const WITHOUT_BUILD_SENTENCE = /made without 'Build and change objects, request publication'/i;
const READ_LIMIT_SENTENCE = /made with a limit on what it reads/i;
const NEEDS_ADMIN_ROLE_SENTENCE = /needs an administrator\. Your role/i;

/** The 403 explanation for a refusal whose body says why. */
function forbiddenExplanation(said: string): string {
  if (CLOSED_TO_TOKENS_SENTENCE.test(said)) {
    return (
      "Forbidden (403): CLOSED TO TOKENS. This is something a person does in " +
      "Axonity, in the browser. Tell your human what you wanted instead of " +
      "retrying or trying another route."
    );
  }
  if (WITHOUT_RUN_ACTIONS_SENTENCE.test(said)) {
    return (
      "Forbidden (403): 'RUN ACTIONS' IS OFF. This token was made without " +
      "'Run actions' (start, answer, restart, archive runs). In Axonity, on " +
      "the token screen, your human makes a new token with 'Run actions' " +
      "switched on. Retrying with this token will not help."
    );
  }
  if (WITHOUT_BUILD_SENTENCE.test(said)) {
    return (
      "Forbidden (403): 'BUILD AND CHANGE OBJECTS' IS OFF. This token was made " +
      "without 'Build and change objects, request publication' (create, " +
      "change, archive objects). In Axonity, on the token screen, your human " +
      "makes a new token with it switched on. Retrying with this token will " +
      "not help."
    );
  }
  if (READ_LIMIT_SENTENCE.test(said)) {
    return (
      "Forbidden (403): READ LIMIT. This token was made with a limit on what " +
      "it reads, and this action reads data without that limit. In Axonity, on " +
      "the token screen, your human makes a token with 'Everything I can " +
      "read'. Retrying with this token will not help."
    );
  }
  if (NEEDS_ADMIN_ROLE_SENTENCE.test(said)) {
    return (
      "Forbidden (403): ADMINISTRATOR ONLY. This needs an administrator. A " +
      "token acts with the role of the person who created it, and that role " +
      "is not one. Ask an administrator, or use a token an administrator " +
      "created. Retrying with the same token will not help."
    );
  }
  if (MODULE_OFF_SENTENCE.test(said)) {
    return (
      "Forbidden (403): MODULE SWITCHED OFF. This part of Axonity is switched " +
      "off in this workspace, so nothing in it can be read or changed — this " +
      "is not a mistake in your call and not a limit of your token. Tell your " +
      "human: a platform administrator can switch it on."
    );
  }
  if (WIDENING_SENTENCE.test(said)) {
    return (
      "Forbidden (403): WIDENING A LABEL. Making something readable for more " +
      "people (a lower level, or an audience added) is publishing it, and only " +
      "a colleague who maintains those audiences may do that — never an agent " +
      "or a token. Narrowing is always allowed. Keep the label as it is, or ask " +
      "a colleague to widen it in Axonity."
    );
  }
  const moduleRight = MODULE_RIGHT_SENTENCE.exec(said);
  if (moduleRight) {
    return (
      `Forbidden (403): MODULE RIGHT. This needs an administrator right of ` +
      `the ${moduleRight[1]} module. A token acts with the role of the person ` +
      "who created it, so use a token created by an administrator, or ask an " +
      "administrator. Scopes do not change this; retrying with the same token " +
      "will not help."
    );
  }
  if (ADMIN_ONLY_SENTENCE.test(said)) {
    return (
      "Forbidden (403): ADMINISTRATOR ONLY. This needs an administrator " +
      "right. A token acts with the role of the person who created it, so " +
      "use a token created by an administrator, or ask an administrator. " +
      "Scopes do not change this; retrying with the same token will not help."
    );
  }
  return (
    "Forbidden (403): the platform refused this call. A read-only token cannot " +
    "create, update, delete, or request-publish. If the detail below does " +
    "not say why: a token's two switches are set on the token screen in " +
    "Axonity — 'Run actions' (start, answer, restart, archive runs) and " +
    "'Build and change objects, request publication' (create, change, " +
    "archive objects) — and a refused write usually means the switch it needs " +
    "is off; some actions also need an administrator role. An administration " +
    "change answers 202 \"NOT DONE YET\" and a person approves it in Axonity " +
    "(Approvals → Admin requests); for publication use request_publish_* and " +
    "let a human approve. What is closed to tokens is something a person does " +
    "in Axonity in the browser: tell your human instead of retrying."
  );
}

/** 403 — the token lacks the scope for this action (e.g. read-only on a write). */
export class ForbiddenError extends AxonityApiError {
  constructor(body?: unknown) {
    const env = asEnvelope(body);
    super(
      withDetail(forbiddenExplanation(describeBody(body) ?? ""), body),
      403,
      body,
      env?.code ?? "forbidden",
      env?.retryable ?? false,
    );
    this.name = "ForbiddenError";
  }
}

/**
 * Map an HTTP response to the right error type. `body` is the parsed response
 * body — ideally the structured `{error, code, retryable, message, detail?}`
 * envelope, but may be a bare FastAPI `detail` string/array for routes that
 * predate it. When a recognised `code` is present it takes priority over the
 * HTTP status, because the status alone cannot distinguish e.g. a retryable
 * version conflict from a non-retryable reference conflict — both are 409.
 */
export function errorForStatus(status: number, body?: unknown): AxonityApiError {
  const env = asEnvelope(body);

  switch (env?.code) {
    case "version_conflict":
      return new VersionConflictError(body);
    case "reference_conflict":
      return new ReferenceConflictError(body);
    case "conflict":
      return new ConflictError(body);
    case "not_found":
      return new NotFoundError(body);
    case "unauthorized":
      return new AuthError(body);
    case "forbidden":
    case "admin_session_required":
      return new ForbiddenError(body);
  }

  switch (status) {
    case 401:
      return new AuthError(body);
    case 403:
      return new ForbiddenError(body);
    case 404:
      return new NotFoundError(body);
    case 409:
      return new VersionConflictError(body);
    default:
      return new AxonityApiError(
        withDetail(`Axonity API request failed (${status}).`, body),
        status,
        body,
        env?.code,
        env?.retryable,
      );
  }
}

/** Shared with the reactive error, so the two never disagree on the advice. */
export const SKEW_EITHER_WAY =
  "This connector and this backend are out of step, and nothing here says " +
  "which way: the backend may be OLDER (it has not got the route yet: wait for " +
  "the deploy or pin an older connector), or NEWER (it removed the route: " +
  "update this connector). Tell your human which Axonity environment this " +
  "token points at and which connector version runs.";

/**
 * 405/404 on a route this connector version depends on — the deployed backend
 * and the client are out of step (#30): older, or newer and the route removed.
 *
 * 0.3.4 shipped `validate_workflow`'s `workflowId` form. Against a sandbox
 * running a branch 15 commits behind, it answered a bare 405 on every attempt.
 * The client was right and the backend was old, but nothing said so: the reader
 * goes looking for a bug in their own call, and the most valuable check in the
 * release is silently unavailable to anyone who installed it.
 *
 * A 405 is the strong signal — the path exists, the method does not, which on an
 * API this client is written against means the two are out of step. A 404 is
 * weaker, and only reported here for the routes listed in `ROUTES_ADDED_IN`:
 * - on a route WITHOUT an id in its path (`/workflows/operations`), a 404 can
 *   only mean the route is missing, so the backend is older;
 * - on a route WITH an id (`/workflows/{id}/validate`), every backend that has
 *   the route answers 404 for an id that does not exist, so that is the likely
 *   reading, and the older backend only the other one. The message says so,
 *   in that order, and does not call it a deployment mismatch (review 13 of
 *   axonity-mcp#107).
 */
export class BackendVersionSkewError extends AxonityApiError {
  constructor(
    method: string,
    path: string,
    status: number,
    /** What added this route on the backend, so a human can check a deploy. */
    addedBy?: string,
    body?: unknown,
    /** The route's path carries an id: a 404 then most likely means no such id. */
    idInPath = false,
  ) {
    if (status === 404 && idInPath) {
      super(
        `Not found (404) on \`${method} ${path}\`. Most likely there is no such id: ` +
          "check it, or list the collection to find it — a deleted entity also " +
          "reads as not found. Only if the id is right: this backend may be older " +
          "than this connector and lack the route" +
          (addedBy ? `, which was added by ${addedBy}` : "") +
          "; then tell your human which Axonity environment this token points at.",
        status,
        body,
        "not_found",
        false,
      );
      this.name = "BackendVersionSkewError";
      return;
    }
    // Only a route this repository records adding proves the backend is the
    // older side; a 405 elsewhere can as well be a route the backend removed.
    const direction = addedBy
      ? " The backend is OLDER than this connector — this is a deployment " +
        `mismatch, not a mistake in your call. That route was added by ${addedBy}.` +
        " Tell your human which Axonity environment this token points at, and " +
        "do not retry: the same call will keep failing until that backend is " +
        "updated (or you pin an older connector)."
      : " This is a deployment mismatch, not a mistake in your call. " +
        SKEW_EITHER_WAY +
        " Do not retry: the same call will keep failing until they match.";
    super(
      `The Axonity backend does not have \`${method} ${path}\`, which this ` +
        "version of the connector needs." +
        direction,
      status,
      body,
      "backend_version_skew",
      false,
    );
    this.name = "BackendVersionSkewError";
  }
}

/**
 * Routes newer than the oldest backend this connector still works against, and
 * what added them.
 *
 * THIS IS ANNOTATION, NOT A ROUTE INVENTORY (#48 M2). Whether the backend has
 * the routes this build needs is settled at startup by `GET /api/v1/contract`,
 * which the server derives from its own mounted app and therefore cannot get
 * wrong. What this table adds is provenance — "that route was added by
 * axonity-flow#792" — so a human can check a deploy date instead of guessing.
 *
 * It keeps one deciding job, for the case the contract check cannot cover: on a
 * REACTIVE 404 there is no way to tell "this backend is old" from "no such id",
 * and an entry here is the only evidence available at that moment. A 405 needs
 * no entry; a wrong method on an existing path already means the path moved.
 *
 * So a missing entry costs a clause in a message, never a wrong verdict — and
 * that is the whole difference from the hand-kept lists #32 and #44 removed.
 */
export const ROUTES_ADDED_IN: { pattern: RegExp; addedBy: string }[] = [
  {
    pattern: /^\/api\/v1\/workflows\/[^/]+\/validate$/,
    addedBy: "axonity-flow#770 (catalog-aware validation)",
  },
  {
    pattern: /^\/api\/v1\/tools\/[^/]+\/dry-run$/,
    addedBy: "axonity-flow#792 (dry-run that satisfies the publish gate)",
  },
  {
    pattern: /^\/api\/v1\/publish-approvals\/bulk$/,
    addedBy: "axonity-flow#795 (bulk publish requests)",
  },
  {
    pattern: /^\/api\/v1\/publish-approvals\/release$/,
    addedBy: "axonity-flow#799 (approve a release, not 162 rows)",
  },
  {
    pattern: /^\/api\/v1\/workflows\/callable$/,
    addedBy: "axonity-flow#898 (workflows can call each other)",
  },
  {
    pattern: /^\/api\/v1\/workflows\/operations$/,
    addedBy: "axonity-flow#802 (the mutation catalog over HTTP)",
  },
  {
    pattern: /^\/api\/v1\/authoring\/entity-contracts$/,
    addedBy: "axonity-flow#2103 (the create contract per entity over HTTP)",
  },
];

/** The skew error for this call, or undefined when the status says nothing. */
export function skewErrorFor(
  method: string,
  path: string,
  status: number,
  body?: unknown,
): BackendVersionSkewError | undefined {
  const known = ROUTES_ADDED_IN.find((r) => r.pattern.test(path));
  if (status === 405) {
    return new BackendVersionSkewError(method, path, status, known?.addedBy, body);
  }
  if (status === 404 && known) {
    // A route whose pattern matches an id segment: a 404 is most likely a
    // wrong id, not a missing route (see BackendVersionSkewError).
    const idInPath = known.pattern.source.includes("[^/]+");
    return new BackendVersionSkewError(method, path, status, known.addedBy, body, idInPath);
  }
  return undefined;
}
