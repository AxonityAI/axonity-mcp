/**
 * Thin HTTP client for the Axonity REST API.
 *
 * The connector talks to Axonity ONLY over the public REST API — no direct DB,
 * no backend internals. Every request carries the service token as a bearer;
 * the backend re-enforces tenant + scope, so this client is not a trust
 * boundary. Failures are mapped to typed errors (see errors.ts).
 */

import type { AxonityConfig } from "./config.js";
import { forbids } from "./denyList.js";
import { AxonityApiError, errorForStatus, skewErrorFor } from "./errors.js";
import { CONNECTOR_VERSION } from "./version.js";

export type Json = Record<string, unknown>;

/** One scalar a query parameter may carry. */
type QueryScalar = string | number | boolean;

/**
 * Query-string values a route may take. `undefined` entries are omitted.
 *
 * An ARRAY is serialised the way FastAPI reads a `list[…]` query parameter:
 * the key REPEATED, once per element (`?status=pending&status=running`). Not
 * every list-shaped filter on the backend is spelled that way — `GET /runs`
 * takes its statuses as one comma-separated string while
 * `GET /workflows/{id}/runs` repeats the key — so the caller picks the shape
 * its route actually declares. An empty array contributes nothing, which is
 * what "no filter" means.
 */
export type Query = Record<string, QueryScalar | QueryScalar[] | undefined>;

export class AxonityClient {
  constructor(private readonly config: AxonityConfig) {}

  /**
   * The address of a page of the Axonity app on this deploy, for a link a tool hands a person
   * (`/digitaltwin/approvals/admin`). The app and its API share one host. Builds a string, calls
   * nothing.
   */
  appUrl(path: string): string {
    return `${this.config.apiUrl}${path.startsWith("/") ? path : `/${path}`}`;
  }

  private url(method: string, path: string, query?: Query): string {
    const route = path.startsWith("/") ? path : `/${path}`;
    checkPath(route);
    // The connector's own boundary, at run time and not only in its tests.
    if (forbids(method, route)) {
      throw new AxonityApiError(
        `${method} ${route} is not allowed from this connector: it is a person's ` +
          "act, or outside what the connector may do. No tool should build this call.",
        0,
      );
    }
    const base = `${this.config.apiUrl}${route}`;
    // The last word: the URL the parser makes must still be the path we built.
    const prefix = new URL(this.config.apiUrl).pathname.replace(/\/+$/, "");
    if (new URL(base).pathname !== `${prefix}${route}`) throw pathError(route);
    if (!query) return base;

    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined) continue;
      if (Array.isArray(value)) {
        for (const item of value) params.append(key, String(item));
      } else {
        params.set(key, String(value));
      }
    }
    const qs = params.toString();
    return qs ? `${base}?${qs}` : base;
  }

  /**
   * Issue a request and return the parsed JSON body. Non-2xx responses are
   * thrown as typed errors; a 204/empty body resolves to `undefined`.
   */
  async request<T = unknown>(
    method: string,
    path: string,
    body?: unknown,
    query?: Query,
  ): Promise<T> {
    // A multipart form (an upload, axonity-flow#1963) goes as it is: fetch
    // writes the body and puts its boundary in the Content-Type, which a
    // header set here would overwrite. Everything else is JSON.
    const form = body instanceof FormData;
    const url = this.url(method, path, query);
    let resp: Response;
    try {
      resp = await fetch(url, {
        method,
        headers: {
          Authorization: `Bearer ${this.config.token}`,
          "X-Axonity-Connector-Version": CONNECTOR_VERSION,
          ...(body !== undefined && !form ? { "Content-Type": "application/json" } : {}),
        },
        body: body === undefined ? undefined : form ? body : JSON.stringify(body),
        ...(this.config.timeoutMs ? { signal: AbortSignal.timeout(this.config.timeoutMs) } : {}),
      });
    } catch (cause) {
      const late = this.timedOut(cause);
      if (late) throw late;
      // Network-level failure (DNS, connection refused, TLS) — not an HTTP status.
      throw new AxonityApiError(
        `Could not reach the Axonity API at ${this.config.apiUrl}. ` +
          "Check AXONITY_API_URL and your network.",
        0,
        cause instanceof Error ? cause.message : String(cause),
      );
    }

    let text: string;
    try {
      text = await resp.text();
    } catch (cause) {
      // The time limit covers the answer too, not only its headers.
      throw this.timedOut(cause) ?? cause;
    }
    const parsed = text ? safeJson(text) : undefined;

    if (!resp.ok) {
      // Before the generic mapping: a route this connector needs that the
      // deployed backend does not have. A bare 405 sends the reader hunting for
      // a bug in their own call, when the real answer is that the two are out of
      // step (#30). Checked first so it wins over the plain 404 mapping.
      const skew = skewErrorFor(method, path.split("?")[0], resp.status, parsed);
      if (skew) throw skew;

      // Pass the FULL body — errorForStatus reads `code`/`retryable`/`message`
      // off the structured error envelope when present, and falls back
      // gracefully for a bare `detail` string/array from older routes.
      throw errorForStatus(resp.status, parsed);
    }
    return parsed as T;
  }

  /** The error for a call that ran past `timeoutMs`; `undefined` for any other failure. */
  private timedOut(cause: unknown): AxonityApiError | undefined {
    if (!(cause instanceof Error) || cause.name !== "TimeoutError") return undefined;
    return new AxonityApiError(
      `The Axonity API did not answer within ${Math.round((this.config.timeoutMs ?? 0) / 1000)} s. ` +
        "Try again; if it keeps happening, ask for less at once.",
      0,
      cause.message,
    );
  }

  get<T = unknown>(path: string, query?: Query): Promise<T> {
    return this.request<T>("GET", path, undefined, query);
  }

  /**
   * The writes. `query` is optional and usually absent — a write's arguments
   * belong in its body — but a route may address its SUBJECT in the query while
   * the body says what to change: `PATCH /data-tables/{id}/rows` takes
   * `match_column`/`match_value` there to name the one row it edits. Without
   * this the only way to call such a route would be to build the query string
   * into `path` by hand, which is how an unencoded value becomes a bug.
   */
  post<T = unknown>(path: string, body?: unknown, query?: Query): Promise<T> {
    return this.request<T>("POST", path, body, query);
  }

  put<T = unknown>(path: string, body?: unknown, query?: Query): Promise<T> {
    return this.request<T>("PUT", path, body, query);
  }

  patch<T = unknown>(path: string, body?: unknown, query?: Query): Promise<T> {
    return this.request<T>("PATCH", path, body, query);
  }

  /**
   * DELETE. The optimistic lock travels as a QUERY parameter on these routes,
   * not in the body — and its spelling differs by entity family
   * (`expectedVersion` vs `expected_version`), so the caller passes it in.
   * A 204 with no body resolves to `undefined`.
   */
  del<T = unknown>(path: string, query?: Query): Promise<T> {
    return this.request<T>("DELETE", path, undefined, query);
  }
}

/**
 * A path is the route a tool means, nothing more. Ids are encoded into their
 * segment (`seg` in ids.ts); what is left here must not be able to resolve to
 * another route: no query or fragment, no backslash or whitespace, no empty
 * segment, and no dot segment — written plainly or percent-encoded.
 */
function checkPath(path: string): void {
  if (/[?#\\\s]/.test(path)) throw pathError(path);
  for (const part of path.slice(1).split("/")) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(part);
    } catch {
      throw pathError(path);
    }
    if (part === "" || decoded === "." || decoded === "..") throw pathError(path);
  }
}

function pathError(path: string): AxonityApiError {
  return new AxonityApiError(
    `Refused to call ${JSON.stringify(path)}: an id in this path is not a single ` +
      "path segment. Pass the id exactly as a read or list returned it.",
    0,
  );
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
