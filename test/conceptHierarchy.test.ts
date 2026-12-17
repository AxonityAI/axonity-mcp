import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AxonityClient } from "../src/client.js";
import { buildServer } from "../src/index.js";
import { RIGHTS_WORDS } from "./rightsWords.js";

/**
 * axonity-mcp#202 — create_concept and update_concept set `broader` and
 * `related`, the fields Flow keeps on a concept (the screen Begrippen sends
 * them with PATCH/POST /api/v1/concepts). Test names start with `202-AC<n>`.
 *
 * Everything goes through the real MCP layer (SDK client, in-memory transport),
 * because only the SDK's zod parse drops an unknown key: a test that calls the
 * handler directly would pass without the fix.
 */

async function connected() {
  const backend = {
    get: vi.fn(async () => ({})),
    post: vi.fn(async () => ({})),
    put: vi.fn(async () => ({})),
    patch: vi.fn(async () => ({})),
    del: vi.fn(async () => ({})),
  };
  const server = buildServer(backend as unknown as AxonityClient);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: "probe", version: "0.0.0" });
  await client.connect(clientSide);
  return { client, backend };
}

async function tool(name: string) {
  const { client } = await connected();
  const found = (await client.listTools()).tools.find((t) => t.name === name);
  expect(found, name).toBeDefined();
  return found!;
}

/**
 * The MCP layer on the REAL client with only the network replaced, so what
 * Flow answers (or refuses with) travels the whole way back to the agent.
 */
async function wired(status: number, body: unknown) {
  const fetchMock = vi.fn(
    async () =>
      ({
        ok: status < 400,
        status,
        text: async () => JSON.stringify(body),
      }) as unknown as Response,
  );
  vi.stubGlobal("fetch", fetchMock);
  const server = buildServer(new AxonityClient({ apiUrl: "https://api.test", token: "axs_secret" }));
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: "probe", version: "0.0.0" });
  await client.connect(clientSide);
  const sent = () => {
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, { method: string; body: string }];
    return { url, method: init.method, body: JSON.parse(init.body) as unknown };
  };
  return { client, sent };
}

function textOf(result: unknown): string {
  return (result as { content: { text: string }[] }).content.map((c) => c.text).join("");
}

afterEach(() => {
  vi.unstubAllGlobals();
});

/** What Flow answers for a written concept (ConceptWriteResult). */
const WRITE_RESULT = {
  operation: "updated",
  concept: {
    id: "c1",
    name: "Klantvestiging",
    broader: "Klant",
    narrower: ["Filiaal"],
    related: ["Vestiging"],
  },
  hierarchyAvailable: true,
  tableId: "t9",
  total: 12,
};

/** A refusal as Flow builds it: a message plus the reasons in `detail`. */
function refusal(status: number, code: string, message: string, detail: string[]) {
  return { error: code, code, message, detail };
}

const NEW_CREATE = { kind: "concept", name: "Klantvestiging", meaning: "Een vestiging.", owner: "CGO" };

describe("202 broader and related on create_concept and update_concept", () => {
  it("202-AC1 both tools take an optional `broader` (text) and `related` (list of text)", async () => {
    for (const name of ["create_concept", "update_concept"]) {
      const t = await tool(name);
      const props = t.inputSchema.properties as Record<string, { type?: string; items?: { type?: string } }>;
      expect(props.broader?.type, `${name} broader`).toBe("string");
      expect(props.related?.type, `${name} related`).toBe("array");
      expect(props.related?.items?.type, `${name} related items`).toBe("string");
      expect(t.inputSchema.required ?? [], name).not.toContain("broader");
      expect(t.inputSchema.required ?? [], name).not.toContain("related");
    }
  });

  it("202-AC1 update_concept {broader} sends exactly {broader} to PATCH /concepts/{id}", async () => {
    const { client, backend } = await connected();
    await client.callTool({ name: "update_concept", arguments: { id: "c1", broader: "Klant" } });
    expect(backend.patch).toHaveBeenCalledTimes(1);
    expect(backend.patch).toHaveBeenCalledWith("/api/v1/concepts/c1", { broader: "Klant" });
  });

  it("202-AC2 update_concept sends an emptied broader and related, they are real edits", async () => {
    const { client, backend } = await connected();
    await client.callTool({
      name: "update_concept",
      arguments: { id: "c1", broader: "", related: [] },
    });
    expect(backend.patch).toHaveBeenCalledWith("/api/v1/concepts/c1", { broader: "", related: [] });
  });

  it("202-AC2 create_concept posts broader and related, and neither when they are not given", async () => {
    const { client, backend } = await connected();
    await client.callTool({
      name: "create_concept",
      arguments: { ...NEW_CREATE, broader: "Klant", related: ["Klant", "Vestiging"] },
    });
    expect(backend.post).toHaveBeenLastCalledWith("/api/v1/concepts", {
      ...NEW_CREATE,
      broader: "Klant",
      related: ["Klant", "Vestiging"],
    });
    await client.callTool({ name: "create_concept", arguments: NEW_CREATE });
    expect(backend.post).toHaveBeenLastCalledWith("/api/v1/concepts", NEW_CREATE);
  });

  it("202-AC4 there is no `narrower` parameter; update_concept says it follows from broader, points to list_concepts and hierarchyAvailable", async () => {
    for (const name of ["create_concept", "update_concept"]) {
      const t = await tool(name);
      expect(Object.keys(t.inputSchema.properties ?? {}), name).not.toContain("narrower");
    }
    const text = (await tool("update_concept")).description ?? "";
    expect(text).toMatch(/`narrower` is not set here: it follows from the `broader`/);
    expect(text).toMatch(/list_concepts/);
    expect(text).toMatch(/hierarchyAvailable/);
    expect(text).toMatch(/request_publish_data_table/);
  });

  it("202-AC5 the new texts say what the fields do, nothing about rights", async () => {
    for (const name of ["create_concept", "update_concept"]) {
      const t = await tool(name);
      const props = t.inputSchema.properties as Record<string, { description?: string }>;
      const texts = [t.description ?? "", props.broader?.description ?? "", props.related?.description ?? ""];
      expect(props.broader?.description, name).toBeTruthy();
      expect(props.related?.description, name).toBeTruthy();
      for (const text of texts) expect(text).not.toMatch(RIGHTS_WORDS);
    }
  });

  it("202-AC5 the `related` text says a list replaces the whole list; the update text has no stray space before a blank line", async () => {
    for (const name of ["create_concept", "update_concept"]) {
      const t = await tool(name);
      const props = t.inputSchema.properties as Record<string, { description?: string }>;
      expect(props.related?.description, name).toMatch(
        /A list replaces the concept's whole list: read the current `related` in list_concepts and send it with the change\./,
      );
    }
    expect((await tool("update_concept")).description ?? "").not.toMatch(/ \n/);
  });

  it("202-AC5 the README names broader and related under Concepts", () => {
    const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
    const start = readme.indexOf("**Concepts**");
    expect(start).toBeGreaterThan(-1);
    const block = readme.slice(start);
    const concepts = block.slice(0, block.indexOf("**What moves a number**"));
    expect(concepts).toMatch(/`broader`/);
    expect(concepts).toMatch(/`related`/);
  });
  it("202-AC1 update_concept sends broader and related to PATCH and gives Flow's answer back whole", async () => {
    const { client, sent } = await wired(200, WRITE_RESULT);
    const result = await client.callTool({
      name: "update_concept",
      arguments: { id: "c1", broader: "Klant", related: ["Vestiging"] },
    });
    expect(sent()).toEqual({
      url: "https://api.test/api/v1/concepts/c1",
      method: "PATCH",
      body: { broader: "Klant", related: ["Vestiging"] },
    });
    expect(result.isError).toBeFalsy();
    expect(JSON.parse(textOf(result))).toEqual(WRITE_RESULT);
  });

  it("202-AC1 create_concept posts broader and related to POST and gives Flow's answer back whole", async () => {
    const answer = { ...WRITE_RESULT, operation: "created" };
    const { client, sent } = await wired(201, answer);
    const result = await client.callTool({
      name: "create_concept",
      arguments: { ...NEW_CREATE, broader: "Klant", related: ["Vestiging"] },
    });
    expect(sent()).toEqual({
      url: "https://api.test/api/v1/concepts",
      method: "POST",
      body: { ...NEW_CREATE, broader: "Klant", related: ["Vestiging"] },
    });
    expect(result.isError).toBeFalsy();
    expect(JSON.parse(textOf(result))).toEqual(answer);
  });

  it("202-AC3 a refusal from Flow (422) comes back unchanged, with its reason", async () => {
    const message =
      "This concept cannot be written: Broader: there is no concept called `Klantt` in this workspace.";
    const { client, sent } = await wired(
      422,
      refusal(422, "validation_error", message, [
        "Broader: there is no concept called `Klantt` in this workspace.",
      ]),
    );
    const result = await client.callTool({ name: "update_concept", arguments: { id: "c1", broader: "Klantt" } });
    expect(sent().body).toEqual({ broader: "Klantt" });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("(422)");
    expect(textOf(result)).toContain(message);
  });

  it("202-AC3 several reasons from Flow all come back, for create_concept too", async () => {
    const reasons = [
      "Broader would create a loop: Klant is already below Klantvestiging.",
      "A concept cannot be related to itself.",
    ];
    const message = "This concept cannot be written: it has 2 problems.";
    const { client, sent } = await wired(422, refusal(422, "validation_error", message, reasons));
    const result = await client.callTool({
      name: "create_concept",
      arguments: { ...NEW_CREATE, broader: "Klant", related: ["Klantvestiging"] },
    });
    expect(sent().body).toMatchObject({ broader: "Klant", related: ["Klantvestiging"] });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain(message);
    for (const reason of reasons) expect(textOf(result)).toContain(reason);
  });

  it("202-AC3 a refusal that the table has no such column (404) comes back unchanged", async () => {
    const message = "'broader' is not a column of this table; publish the table to bring it in.";
    const { client } = await wired(404, refusal(404, "not_found", message, [message]));
    const result = await client.callTool({ name: "update_concept", arguments: { id: "c1", broader: "Klant" } });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("(404)");
    expect(textOf(result)).toContain(message);
  });
});
