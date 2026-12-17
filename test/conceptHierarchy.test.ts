import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

import type { AxonityClient } from "../src/client.js";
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

  it("202-AC2 update_concept {broader} sends exactly {broader} to PATCH /concepts/{id}", async () => {
    const { client, backend } = await connected();
    await client.callTool({ name: "update_concept", arguments: { id: "c1", broader: "Klant" } });
    expect(backend.patch).toHaveBeenCalledTimes(1);
    expect(backend.patch).toHaveBeenCalledWith("/api/v1/concepts/c1", { broader: "Klant" });
  });

  it("202-AC3 update_concept sends an emptied broader and related, they are real edits", async () => {
    const { client, backend } = await connected();
    await client.callTool({
      name: "update_concept",
      arguments: { id: "c1", broader: "", related: [] },
    });
    expect(backend.patch).toHaveBeenCalledWith("/api/v1/concepts/c1", { broader: "", related: [] });
  });

  it("202-AC4 create_concept posts broader and related, and neither when they are not given", async () => {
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

  it("202-AC5 there is no `narrower` parameter; update_concept says it follows from broader, points to list_concepts and hierarchyAvailable", async () => {
    for (const name of ["create_concept", "update_concept"]) {
      const t = await tool(name);
      expect(Object.keys(t.inputSchema.properties ?? {}), name).not.toContain("narrower");
    }
    const text = (await tool("update_concept")).description ?? "";
    expect(text).toMatch(/narrower/);
    expect(text).toMatch(/list_concepts/);
    expect(text).toMatch(/hierarchyAvailable/);
    expect(text).toMatch(/request_publish_data_table/);
  });

  it("202-AC6 the new texts say what the fields do, nothing about rights", async () => {
    for (const name of ["create_concept", "update_concept"]) {
      const t = await tool(name);
      const props = t.inputSchema.properties as Record<string, { description?: string }>;
      const texts = [t.description ?? "", props.broader?.description ?? "", props.related?.description ?? ""];
      expect(props.broader?.description, name).toBeTruthy();
      expect(props.related?.description, name).toBeTruthy();
      for (const text of texts) expect(text).not.toMatch(RIGHTS_WORDS);
    }
  });

  it("202-AC7 the README names broader and related under Concepts", () => {
    const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
    const block = readme.slice(readme.indexOf("**Concepts**"));
    const concepts = block.slice(0, block.indexOf("**What moves a number**"));
    expect(concepts).toMatch(/`broader`/);
    expect(concepts).toMatch(/`related`/);
  });
});
