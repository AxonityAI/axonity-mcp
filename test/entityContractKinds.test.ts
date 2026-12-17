import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it, vi } from "vitest";

import type { AxonityClient } from "../src/client.js";
import { errorForStatus } from "../src/errors.js";
import { registerAll } from "../src/index.js";
import { readEntityContract } from "../src/tools/entityContract.js";
import { RIGHTS_WORDS } from "./rightsWords.js";

/**
 * Story axonity-mcp#192: the text of `get_entity_authoring_contract` and the
 * README name `concept` and `table_relationship`, the kinds Flow serves a
 * contract for since axonity-flow#3479. AC2 is the existing test "get_entity_
 * authoring_contract and the README name exactly the kinds the route serves"
 * in `countsTruth.test.ts`, run against the re-recorded fixture.
 */

const read = (path: string) =>
  readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");
const README = read("../README.md");

function description(): string {
  const found = new Map<string, string>();
  registerAll(
    { tool: (name: string, d: string) => found.set(name, d) } as never,
    { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), del: vi.fn() } as never,
  );
  return found.get("get_entity_authoring_contract")!;
}

/** The kinds the text names before it says what the answer looks like. */
const toolKinds = (d: string) =>
  [...d.slice(0, d.indexOf("Answers `{ kinds")).matchAll(/`([a-z_]+)`/g)].map((m) => m[1]);
const readmeEntry = () => {
  const from = README.indexOf("- `get_entity_authoring_contract`");
  return README.slice(from, README.indexOf("\n- ", from + 1));
};

describe("192 get_entity_authoring_contract names concept and table_relationship", () => {
  it("192-AC1 the tool description names both kinds in its list of kinds", () => {
    const kinds = toolKinds(description());
    expect(kinds).toContain("concept");
    expect(kinds).toContain("table_relationship");
  });

  it("192-AC1 the README entry of the tool names both kinds in its list of kinds", () => {
    const entry = readmeEntry();
    const head = entry.slice(0, entry.indexOf("read live from"));
    expect(head).toMatch(/`concept`/);
    expect(head).toMatch(/`table_relationship`/);
  });

  it("192-AC3 a Flow that does not know the kind: its 422 reaches the caller unchanged", async () => {
    const flow422 = {
      error: "validation_error",
      code: "validation_error",
      retryable: false,
      message: "Unknown entity kind: concept. Known kinds: agent, application, tool.",
    };
    const client = {
      get: vi.fn(async () => {
        throw errorForStatus(422, flow422);
      }),
    } as unknown as AxonityClient;
    for (const kind of ["concept", "table_relationship"]) {
      const result = (await readEntityContract(client, [kind])) as {
        isError?: boolean;
        content: { text: string }[];
      };
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain(flow422.message);
      expect(result.content[0].text).not.toMatch(/NOT AVAILABLE/);
    }
  });

  it("192-AC4 neither the tool text nor the README entry says who may call it or what a token may do", () => {
    expect(RIGHTS_WORDS.exec(description())).toBeNull();
    expect(RIGHTS_WORDS.exec(readmeEntry())).toBeNull();
  });
});
