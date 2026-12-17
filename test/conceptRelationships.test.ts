import { afterEach, describe, expect, it, vi } from "vitest";

import { AxonityClient } from "../src/client.js";
import { registerAll } from "../src/index.js";
import { forbids } from "./denyList.js";
import { RIGHTS_WORDS } from "./rightsWords.js";

/**
 * axonity-mcp#199 — three tools for routes Flow already opened to a personal
 * token: create and delete a concept relationship, and have Flow check a table
 * relationship against its data. Test names start with `199-AC<n>`, the
 * criterion of the story each one proves.
 *
 * Route, fields and answers are read from axonity-flow `main`:
 *   POST   /api/v1/concept-relationships        RelationshipWrite -> RelationshipItem (+ id, tableId)
 *   DELETE /api/v1/concept-relationships/{id}   -> ObjectGraph
 *   POST   /api/v1/table-relationships/{id}/verify?limit&cursor
 *                                               -> { ok, missingCount, missing, checkedCount, relationship }
 */

type Handler = (args: Record<string, unknown>) => Promise<ToolResult>;
interface ToolResult {
  isError?: boolean;
  content: { text: string }[];
}

const NEW_TOOLS = [
  "create_concept_relationship",
  "delete_concept_relationship",
  "verify_table_relationship",
] as const;

function setup() {
  const handlers = new Map<string, Handler>();
  const descriptions = new Map<string, string>();
  const schemas = new Map<string, Record<string, { description?: string }>>();
  const server = {
    tool: (
      name: string,
      description: string,
      schema: Record<string, { description?: string }>,
      handler: (a: never) => Promise<ToolResult>,
    ) => {
      handlers.set(name, handler as Handler);
      descriptions.set(name, description);
      schemas.set(name, schema);
    },
  };
  const client = {
    get: vi.fn(async () => ({ ok: true })),
    post: vi.fn(async () => ({ ok: true })),
    put: vi.fn(async () => ({ ok: true })),
    patch: vi.fn(async () => ({ ok: true })),
    del: vi.fn(async () => ({ ok: true })),
  };
  registerAll(server as never, client as unknown as AxonityClient);
  return { handlers, descriptions, schemas, client };
}

/** The tools wired to the REAL client, with only the network replaced. */
function wired(status: number, body: unknown) {
  const fetchMock = vi.fn(
    async () =>
      ({
        ok: status < 400,
        status,
        text: async () => (body === undefined ? "" : JSON.stringify(body)),
      }) as unknown as Response,
  );
  vi.stubGlobal("fetch", fetchMock);
  const handlers = new Map<string, Handler>();
  const server = {
    tool: (name: string, _d: string, _s: unknown, handler: (a: never) => Promise<ToolResult>) => {
      handlers.set(name, handler as Handler);
    },
  };
  registerAll(
    server as never,
    new AxonityClient({ apiUrl: "https://api.test", token: "axs_secret" }),
  );
  return { handlers, fetchMock };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

const FLOW_ITEM = {
  id: "11111111-1111-1111-1111-111111111111",
  tableId: "22222222-2222-2222-2222-222222222222",
  fromConcept: "Match",
  verb: "is voor",
  toConcept: "Vacature",
  cardinality: "n → 1",
  note: "",
};

describe("199-AC1 create_concept_relationship", () => {
  it("199-AC1 sends the four fields to POST /concept-relationships and returns Flow's answer whole", async () => {
    const { handlers, client } = setup();
    client.post.mockResolvedValueOnce(FLOW_ITEM as never);

    const result = await handlers.get("create_concept_relationship")!({
      fromConcept: "Match",
      verb: "is voor",
      toConcept: "Vacature",
      cardinality: "n → 1",
    });

    expect(client.post).toHaveBeenCalledWith("/api/v1/concept-relationships", {
      fromConcept: "Match",
      verb: "is voor",
      toConcept: "Vacature",
      cardinality: "n → 1",
    });
    expect(JSON.parse(result.content[0].text)).toEqual(FLOW_ITEM);
    expect(result.isError).toBeUndefined();
  });

  it("199-AC1 sends `note` only when it is not empty", async () => {
    const { handlers, client } = setup();
    const call = (note?: string) =>
      handlers.get("create_concept_relationship")!({
        fromConcept: "Match",
        verb: "is voor",
        toConcept: "Vacature",
        cardinality: "n → 1",
        ...(note === undefined ? {} : { note }),
      });

    await call("");
    await call("Elke match hoort bij één vacature.");

    expect(client.post.mock.calls[0][1]).not.toHaveProperty("note");
    expect(client.post.mock.calls[1][1]).toHaveProperty(
      "note",
      "Elke match hoort bij één vacature.",
    );
  });

  it("199-AC1 integration: the real client lets the route through and posts the JSON body", async () => {
    const { handlers, fetchMock } = wired(200, FLOW_ITEM);

    const result = await handlers.get("create_concept_relationship")!({
      fromConcept: "Match",
      verb: "is voor",
      toConcept: "Vacature",
      cardinality: "n → 1",
    });

    expect(result.isError).toBeUndefined();
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.test/api/v1/concept-relationships");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({
      fromConcept: "Match",
      verb: "is voor",
      toConcept: "Vacature",
      cardinality: "n → 1",
    });
    expect(JSON.parse(result.content[0].text)).toEqual(FLOW_ITEM);
  });
});

describe("199-AC2 a refusal of Flow comes back unchanged", () => {
  const REASON =
    "Choose a cardinality: 1 → 1, 1 → 0..1, 1 → 1..n, 1 → 0..n, 1..n → 1, n → 1, n → n.";

  it("199-AC2 integration: a 422 of Flow reaches the agent with Flow's reason", async () => {
    const { handlers } = wired(422, { detail: REASON });

    const result = await handlers.get("create_concept_relationship")!({
      fromConcept: "Match",
      verb: "is voor",
      toConcept: "Vacature",
      cardinality: "veel naar een",
    });

    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("422");
    expect(result.content[0].text).toContain(REASON);
  });

  it("199-AC2 the tool keeps no copy of the list of cardinalities", () => {
    const { schemas } = setup();
    const field = schemas.get("create_concept_relationship")!.cardinality as unknown as {
      _def: { typeName: string };
    };
    // A free string: an enum here would be a second copy of Flow's list.
    expect(field._def.typeName).not.toBe("ZodEnum");
    expect(field._def.typeName).not.toBe("ZodUnion");
    expect(field._def.typeName).not.toBe("ZodLiteral");
  });
});

describe("199-AC3 delete_concept_relationship", () => {
  const ID = "11111111-1111-1111-1111-111111111111";

  it("199-AC3 sends DELETE /concept-relationships/{id} when confirm is true", async () => {
    const { handlers, client } = setup();

    await handlers.get("delete_concept_relationship")!({ id: ID, confirm: true });

    expect(client.del).toHaveBeenCalledTimes(1);
    expect(client.del).toHaveBeenCalledWith(`/api/v1/concept-relationships/${ID}`);
  });

  it("199-AC3 sends nothing without confirm: true", async () => {
    const { handlers, schemas, client } = setup();
    const confirm = schemas.get("delete_concept_relationship")!.confirm as unknown as {
      safeParse: (v: unknown) => { success: boolean };
    };

    expect(confirm.safeParse(true).success).toBe(true);
    expect(confirm.safeParse(false).success).toBe(false);
    expect(confirm.safeParse(undefined).success).toBe(false);
    expect(client.del).not.toHaveBeenCalled();
    expect(handlers.has("delete_concept_relationship")).toBe(true);
  });

  it("199-AC3 an id with a slash or dot-dot never reaches Flow", async () => {
    const { handlers, schemas, client } = setup();
    // The SDK validates the arguments against this schema before the handler runs.
    const id = schemas.get("delete_concept_relationship")!.id as unknown as {
      safeParse: (v: unknown) => { success: boolean };
    };
    for (const bad of ["a/b", "../concepts/x", "..", "x/..", "/", ""]) {
      expect(id.safeParse(bad).success, bad).toBe(false);
    }
    expect(id.safeParse(ID).success).toBe(true);

    // And a handler called past the schema still refuses the dot segments.
    for (const bad of ["..", ""]) {
      const result = await handlers.get("delete_concept_relationship")!({ id: bad, confirm: true });
      expect(result.isError, bad).toBe(true);
    }
    expect(client.del).not.toHaveBeenCalled();
  });

  it("199-AC3 integration: the real client lets the route through and sends a DELETE", async () => {
    const { handlers, fetchMock } = wired(200, { concepts: [], relationships: [] });

    const result = await handlers.get("delete_concept_relationship")!({ id: ID, confirm: true });

    expect(result.isError).toBeUndefined();
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`https://api.test/api/v1/concept-relationships/${ID}`);
    expect(init.method).toBe("DELETE");
  });
});

describe("199-AC4 verify_table_relationship", () => {
  const ID = "33333333-3333-3333-3333-333333333333";
  const ANSWER = {
    ok: false,
    missingCount: 2,
    missing: { items: ["NL", "BE"], nextCursor: "c2", pageSize: 1, hasMore: true },
    checkedCount: 9,
    relationship: { id: ID, verified: false },
  };

  it("199-AC4 posts to /verify with limit and cursor as query and passes the answer on whole", async () => {
    const { handlers, client } = setup();
    client.post.mockResolvedValueOnce(ANSWER as never);

    const result = await handlers.get("verify_table_relationship")!({
      id: ID,
      limit: 1,
      cursor: "c1",
    });

    expect(client.post).toHaveBeenCalledWith(
      `/api/v1/table-relationships/${ID}/verify`,
      undefined,
      { limit: 1, cursor: "c1" },
    );
    expect(JSON.parse(result.content[0].text)).toEqual(ANSWER);
  });

  it("199-AC4 limit and cursor are optional", async () => {
    const { handlers, client } = setup();

    await handlers.get("verify_table_relationship")!({ id: ID });

    expect(client.post).toHaveBeenCalledWith(
      `/api/v1/table-relationships/${ID}/verify`,
      undefined,
      { limit: undefined, cursor: undefined },
    );
  });

  it("199-AC4 integration: the real client lets the route through, with the page in the query", async () => {
    const { handlers, fetchMock } = wired(200, ANSWER);

    const result = await handlers.get("verify_table_relationship")!({
      id: ID,
      limit: 1,
      cursor: "c1",
    });

    expect(result.isError).toBeUndefined();
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const parsed = new URL(url);
    expect(parsed.pathname).toBe(`/api/v1/table-relationships/${ID}/verify`);
    expect(parsed.searchParams.get("limit")).toBe("1");
    expect(parsed.searchParams.get("cursor")).toBe("c1");
    expect(init.method).toBe("POST");
    expect(JSON.parse(result.content[0].text)).toEqual(ANSWER);
  });

  it("199-AC4 an id with a slash or dot-dot never reaches Flow", async () => {
    const { handlers, schemas, client } = setup();
    const id = schemas.get("verify_table_relationship")!.id as unknown as {
      safeParse: (v: unknown) => { success: boolean };
    };
    for (const bad of ["a/b", "../x", "..", "/", ""]) {
      expect(id.safeParse(bad).success, bad).toBe(false);
    }
    expect(id.safeParse(ID).success).toBe(true);

    const result = await handlers.get("verify_table_relationship")!({ id: ".." });
    expect(result.isError).toBe(true);
    expect(client.post).not.toHaveBeenCalled();
  });
});

describe("199-AC5 the weigerlijst", () => {
  it("199-AC5 the three routes are no longer refused", () => {
    expect(forbids("POST", "/api/v1/concept-relationships")).toBe(false);
    expect(forbids("DELETE", "/api/v1/concept-relationships/r1")).toBe(false);
    expect(forbids("POST", "/api/v1/table-relationships/r1/verify")).toBe(false);
  });

  it("199-AC5 GET /objects stays refused", () => {
    expect(forbids("GET", "/api/v1/objects")).toBe(true);
  });
});

describe("199-AC6 what the tools say", () => {
  it("199-AC6 the three tools exist", () => {
    const { handlers } = setup();
    for (const name of NEW_TOOLS) expect(handlers.has(name), name).toBe(true);
  });

  it("199-AC6 no description or parameter text carries a rights word", () => {
    const { descriptions, schemas } = setup();
    for (const name of NEW_TOOLS) {
      const texts = [
        descriptions.get(name) ?? "",
        ...Object.values(schemas.get(name) ?? {}).map((s) => s.description ?? ""),
      ];
      for (const text of texts) expect(RIGHTS_WORDS.exec(text)?.[0], name).toBeUndefined();
    }
  });

  it("199-AC6 create says what a relationship is, that the concepts must exist, where it lands and how it goes live and is read", () => {
    const { descriptions } = setup();
    const text = descriptions.get("create_concept_relationship") ?? "";
    expect(text).toMatch(/concept/i);
    expect(text).toMatch(/must exist|already exist/i);
    expect(text).toMatch(/first relationship/i);
    expect(text).toMatch(/request_publish_data_table/);
    expect(text).toMatch(/tableId/);
    expect(text).toMatch(/list_data_table_rows/);
  });

  it("199-AC6 delete names list_data_table_rows as the source of the id", () => {
    const { descriptions } = setup();
    expect(descriptions.get("delete_concept_relationship")).toMatch(/list_data_table_rows/);
  });

  it("199-AC6 the README names the three tools", async () => {
    const { readFileSync } = await import("node:fs");
    const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
    for (const name of NEW_TOOLS) expect(readme, name).toContain(`\`${name}\``);
  });
});
