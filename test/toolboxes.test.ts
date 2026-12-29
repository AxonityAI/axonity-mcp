import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it, vi } from "vitest";

import type { AxonityClient } from "../src/client.js";
import { errorForStatus } from "../src/errors.js";
import { buildServer } from "../src/index.js";
import { registerConventions } from "../src/tools/conventions.js";
import { READINESS_PATH } from "../src/tools/readiness.js";
import { placementClient } from "./placementStub.js";
import { registerToolboxTools } from "../src/tools/toolboxes.js";

type Handler = (args: Record<string, unknown>) => Promise<ToolResult>;
interface ToolResult {
  isError?: boolean;
  content: { text: string }[];
}

function fakeServer() {
  const handlers = new Map<string, Handler>();
  const descriptions = new Map<string, string>();
  const server = {
    tool: (
      name: string,
      description: string,
      _s: unknown,
      handler: (a: never) => Promise<ToolResult>,
    ) => {
      handlers.set(name, handler as Handler);
      descriptions.set(name, description);
    },
  };
  return { server, handlers, descriptions };
}

function fakeClient(response: unknown = { ok: true }) {
  return {
    get: vi.fn(async () => response),
    post: vi.fn(async () => response),
    put: vi.fn(async () => response),
    patch: vi.fn(async () => response),
    del: vi.fn(async () => response),
  };
}

function register(response?: unknown) {
  const { server, handlers, descriptions } = fakeServer();
  const client = fakeClient(response);
  registerToolboxTools(server as never, client as unknown as AxonityClient);
  return { handlers, descriptions, client };
}

describe("toolboxes are readable and writable", () => {
  it("list_toolboxes reads the collection, unfiltered and unpaged", async () => {
    const { handlers, client } = register({ items: [] });
    await handlers.get("list_toolboxes")!({});
    expect(client.get).toHaveBeenCalledWith("/api/v1/toolboxes");
  });

  it("create_toolbox sends name AND description", async () => {
    const { handlers, client } = register();
    await handlers.get("create_toolbox")!({ name: "Carerix", description: "ATS calls." });
    expect(client.post).toHaveBeenCalledWith("/api/v1/toolboxes", {
      name: "Carerix",
      description: "ATS calls.",
    });
  });

  it("update_toolbox omits what the caller did not change", async () => {
    const { handlers, client } = register();
    await handlers.get("update_toolbox")!({
      toolboxId: "tb-1",
      expectedVersion: 3,
      name: "Carerix ATS",
    });
    // `description` is absent, not null: null would blank it on the backend.
    expect(client.put).toHaveBeenCalledWith("/api/v1/toolboxes/tb-1", {
      expectedVersion: 3,
      name: "Carerix ATS",
    });
  });

  it("list_toolbox_dependent_tools reads the warning list", async () => {
    const { handlers, client } = register({ toolNames: [] });
    await handlers.get("list_toolbox_dependent_tools")!({ toolboxId: "tb-1" });
    expect(client.get).toHaveBeenCalledWith("/api/v1/toolboxes/tb-1/dependent-tools");
  });
});

describe("the optimistic lock on delete keeps the backend's spelling", () => {
  /**
   * This route takes `expected_version`, while delete_tool / delete_workflow
   * take `expectedVersion`. The caller says `expectedVersion` either way — the
   * inconsistency is real and is exactly what a caller should not have to know,
   * so it is pinned here rather than left to be rediscovered from a 422.
   */
  it("delete_toolbox sends expected_version as a QUERY parameter", async () => {
    const { handlers, client } = register();
    await handlers.get("delete_toolbox")!({
      toolboxId: "tb-1",
      expectedVersion: 7,
      confirm: true,
    });
    expect(client.del).toHaveBeenCalledWith("/api/v1/toolboxes/tb-1", {
      expected_version: 7,
    });
  });
});

describe("membership: declaring is not adding", () => {
  it("set_toolbox_tools PUTs the full list", async () => {
    const { handlers, client } = register();
    await handlers.get("set_toolbox_tools")!({ toolboxId: "tb-1", toolIds: ["a", "b"] });
    expect(client.put).toHaveBeenCalledWith("/api/v1/toolboxes/tb-1/tools", {
      toolIds: ["a", "b"],
    });
  });

  it("an empty list is sent as an empty list, not dropped", async () => {
    const { handlers, client } = register();
    await handlers.get("set_toolbox_tools")!({ toolboxId: "tb-1", toolIds: [] });
    expect(client.put).toHaveBeenCalledWith("/api/v1/toolboxes/tb-1/tools", {
      toolIds: [],
    });
  });

  it("the description says it REPLACES and points at the safe alternative", () => {
    const { descriptions } = register();
    const text = descriptions.get("set_toolbox_tools")!;
    expect(text).toMatch(/REPLACES/);
    expect(text).toContain("assign_tool_toolbox");
  });

  it("assign_tool_toolbox moves one tool, and null ungroups it", async () => {
    const { handlers, client } = register();
    await handlers.get("assign_tool_toolbox")!({ toolId: "t-1", toolboxId: "tb-2" });
    expect(client.put).toHaveBeenCalledWith("/api/v1/tools/t-1/toolbox", {
      toolboxId: "tb-2",
    });

    await handlers.get("assign_tool_toolbox")!({ toolId: "t-1", toolboxId: null });
    // Explicit null must SURVIVE — dropping it would turn "take it out of its
    // box" into "leave it alone", which is the one thing this route exists for.
    expect(client.put).toHaveBeenLastCalledWith("/api/v1/tools/t-1/toolbox", {
      toolboxId: null,
    });
  });
});

describe("a toolbox credential gets the same guard as a connector's", () => {
  it("set_toolbox_auth passes a placeholder config through", async () => {
    const { handlers, client } = register();
    const authConfig = { type: "bearer", secretId: "s-1", config: { token: "{{ TOKEN }}" } };
    await handlers.get("set_toolbox_auth")!({ toolboxId: "tb-1", authConfig });
    expect(client.put).toHaveBeenCalledWith("/api/v1/toolboxes/tb-1/auth", {
      authConfig,
    });
  });

  it("null clears the shared credential", async () => {
    const { handlers, client } = register();
    await handlers.get("set_toolbox_auth")!({ toolboxId: "tb-1", authConfig: null });
    expect(client.put).toHaveBeenCalledWith("/api/v1/toolboxes/tb-1/auth", {
      authConfig: null,
    });
  });

  it("a real-looking credential is refused BEFORE it leaves the connector", async () => {
    const { handlers, client } = register();
    const result = await handlers.get("set_toolbox_auth")!({
      toolboxId: "tb-1",
      authConfig: { config: { apiKey: "sk_live_ABCDEFGHIJKLMNOP" } },
    });

    expect(result.isError).toBe(true);
    expect(client.put).not.toHaveBeenCalled();
    // The message names where, and does not echo the value.
    expect(result.content[0].text).toContain("apiKey");
    expect(result.content[0].text).not.toContain("sk_live_ABCDEFGHIJKLMNOP");
  });

  it("a credential nested deeper is caught too", async () => {
    const { handlers, client } = register();
    const result = await handlers.get("set_toolbox_auth")!({
      toolboxId: "tb-1",
      authConfig: { config: { headers: { Authorization: "Bearer AKIAIOSFODNN7EXAMPLE" } } },
    });

    expect(result.isError).toBe(true);
    expect(client.put).not.toHaveBeenCalled();
  });
});

describe("the guide carries what the schema cannot say", () => {
  it("names the three traps an agent hits without them", async () => {
    const { server, handlers } = fakeServer();
    registerConventions(server as never, placementClient());
    const result = await handlers.get("axonity_conventions")!({});
    const text = result.content[0].text;

    // 1. Declaring is not adding.
    expect(text).toMatch(/DECLARES the membership/);
    // 2. An agent can hold a whole box, and what it gets is the published version.
    expect(text).toMatch(/hold a WHOLE toolbox/);
    // 3. Deleting a box spares its tools.
    expect(text).toMatch(/does NOT delete its tools/);
    // And the reason a tool must be filed at all.
    expect(text).toContain("toolboxId");
  });
});

describe("3882: update_toolbox carries environmentValues to Flow", () => {
  /**
   * Only the Flow API is faked here, the way the story's sources describe it
   * (axonity-flow#3882 and its review): PUT /api/v1/toolboxes/{id} keeps the
   * optimistic lock (a stale expectedVersion is a 409 version_conflict), refuses
   * a caller without write rights (403), rejects an environmentValues item
   * without its required label (422, naming the field), and otherwise stores the
   * box and answers with it at version + 1. An omitted field is left alone; a
   * sent list replaces the declaration. The tool registration is the real one;
   * the values are the story's own fictional ones.
   */
  function flowBox(given: { version: number; environmentValues?: unknown; mayWrite?: boolean }) {
    const state = {
      id: "tb-1",
      name: "Testkoppeling",
      version: given.version,
      environmentValues: given.environmentValues ?? null,
      mayWrite: given.mayWrite ?? true,
    };
    const client = {
      get: vi.fn(async (path: string) => {
        if (path === READINESS_PATH) return { ready: true, blockers: [], warnings: [] };
        throw new Error(`unexpected GET ${path}`);
      }),
      post: vi.fn(async () => {
        throw new Error("unexpected POST");
      }),
      put: vi.fn(async (path: string, body: Record<string, unknown>) => {
        if (path !== "/api/v1/toolboxes/tb-1") throw new Error(`unexpected PUT ${path}`);
        if (!state.mayWrite) {
          throw errorForStatus(403, { code: "forbidden", message: "This token is read-only." });
        }
        if (body.expectedVersion !== state.version) {
          throw errorForStatus(409, {
            code: "version_conflict",
            message: `Toolbox is at version ${state.version}.`,
          });
        }
        const items = body.environmentValues;
        if (Array.isArray(items)) {
          items.forEach((item, index) => {
            if (typeof item !== "object" || item === null || !("label" in item)) {
              throw errorForStatus(422, [
                {
                  loc: ["body", "environmentValues", index, "label"],
                  msg: "Field required",
                  type: "missing",
                },
              ]);
            }
          });
        }
        if (typeof body.name === "string") state.name = body.name;
        // null leaves the declaration alone, like an omitted field (Flow's
        // ToolboxRepository: "[] clears, None leaves alone").
        if (body.environmentValues != null) state.environmentValues = body.environmentValues;
        state.version += 1;
        return {
          id: state.id,
          name: state.name,
          version: state.version,
          environmentValues: state.environmentValues,
        };
      }),
      patch: vi.fn(async () => {
        throw new Error("unexpected PATCH");
      }),
      del: vi.fn(async () => {
        throw new Error("unexpected DELETE");
      }),
    };
    const { server, handlers } = fakeServer();
    registerToolboxTools(server as never, client as unknown as AxonityClient);
    return { handlers, client, state };
  }

  it("3882-AC1 T1 the declaration reaches Flow and the answer shows it", async () => {
    const { handlers, client } = flowBox({ version: 1, environmentValues: null });
    const result = await handlers.get("update_toolbox")!({
      toolboxId: "tb-1",
      expectedVersion: 1,
      environmentValues: [{ name: "queryParams.userID", label: "Gebruikersnummer" }],
    });
    expect(client.put).toHaveBeenCalledWith("/api/v1/toolboxes/tb-1", {
      expectedVersion: 1,
      environmentValues: [{ name: "queryParams.userID", label: "Gebruikersnummer" }],
    });
    expect(result.isError).toBeUndefined();
    expect(result.content[0].text).toContain("queryParams.userID");
    expect(result.content[0].text).toContain("Gebruikersnummer");
  });

  it("3882-AC2 T2 an omitted environmentValues stays out of the request entirely", async () => {
    const given = [{ name: "queryParams.userID", label: "Gebruikersnummer" }];
    const { handlers, client, state } = flowBox({ version: 2, environmentValues: given });
    await handlers.get("update_toolbox")!({
      toolboxId: "tb-1",
      expectedVersion: 2,
      name: "Testkoppeling gewijzigd",
    });
    // Not in the request at all — not as a value, not as null, not as undefined:
    // an omitted field leaves the declaration alone, a sent list replaces it.
    expect(client.put.mock.calls[0][1]).not.toHaveProperty("environmentValues");
    expect(state.environmentValues).toEqual(given);
    expect(state.version).toBe(3);
  });

  it("3882-AC2 T3 an empty list is sent as an empty list and wipes the declaration", async () => {
    const { handlers, client, state } = flowBox({
      version: 3,
      environmentValues: [{ name: "queryParams.userID", label: "Gebruikersnummer" }],
    });
    await handlers.get("update_toolbox")!({
      toolboxId: "tb-1",
      expectedVersion: 3,
      environmentValues: [],
    });
    expect(client.put).toHaveBeenCalledWith("/api/v1/toolboxes/tb-1", {
      expectedVersion: 3,
      environmentValues: [],
    });
    expect(state.environmentValues).toEqual([]);
    expect(state.version).toBe(4);
  });

  it("3882-AC2 null with a name change succeeds and leaves the declaration", async () => {
    const given = [{ name: "queryParams.userID", label: "Gebruikersnummer" }];
    const { client, state } = flowBox({ version: 2, environmentValues: given });
    // Through the served tool, not the handler: the input schema is what has to
    // accept null, and read_toolbox answers null when nothing is declared.
    const server = buildServer(client as unknown as AxonityClient);
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    const mcp = new Client({ name: "probe", version: "0.0.0" });
    await mcp.connect(clientSide);
    const result = await mcp.callTool({
      name: "update_toolbox",
      arguments: {
        toolboxId: "tb-1",
        expectedVersion: 2,
        name: "Testkoppeling gewijzigd",
        environmentValues: null,
      },
    });
    await mcp.close();
    expect(result.isError, JSON.stringify(result.content)).toBeFalsy();
    expect(state.name).toBe("Testkoppeling gewijzigd");
    expect(state.environmentValues).toEqual(given);
    expect(state.version).toBe(3);
  });

  it("3882-AC3 T4 an item without a label is refused and nothing is stored", async () => {
    const given = [{ name: "queryParams.userID", label: "Gebruikersnummer" }];
    const { handlers, state } = flowBox({ version: 2, environmentValues: given });
    const result = await handlers.get("update_toolbox")!({
      toolboxId: "tb-1",
      expectedVersion: 2,
      environmentValues: [{ name: "queryParams.userID" }],
    });
    expect(result.isError).toBe(true);
    // The message says what is missing; no exact wording is pinned that nobody agreed.
    expect(result.content[0].text).toMatch(/label/i);
    expect(state.version).toBe(2);
    expect(state.environmentValues).toEqual(given);
  });

  it("3882-AC4 T5 a 403 from Flow reaches the caller as an error, not a success", async () => {
    const given = [{ name: "queryParams.userID", label: "Gebruikersnummer" }];
    const { handlers, state } = flowBox({ version: 2, environmentValues: given, mayWrite: false });
    const result = await handlers.get("update_toolbox")!({
      toolboxId: "tb-1",
      expectedVersion: 2,
      environmentValues: [{ name: "queryParams.userID", label: "Testnummer" }],
    });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/forbidden/i);
    expect(state.version).toBe(2);
    expect(state.environmentValues).toEqual(given);
  });

  it("3882-AC4 T6 a 409 from Flow reaches the caller as an error, not a success", async () => {
    const given = [{ name: "queryParams.userID", label: "Gebruikersnummer" }];
    const { handlers, state } = flowBox({ version: 2, environmentValues: given });
    const result = await handlers.get("update_toolbox")!({
      toolboxId: "tb-1",
      expectedVersion: 1,
      environmentValues: [{ name: "queryParams.userID", label: "Testnummer" }],
    });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/version conflict/i);
    expect(state.version).toBe(2);
    expect(state.environmentValues).toEqual(given);
  });
});
