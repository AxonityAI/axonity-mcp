import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";

import type { AxonityClient } from "../src/client.js";
import { buildServer } from "../src/index.js";
import { SERVER_INSTRUCTIONS } from "../src/instructions.js";
import { AUTHORING_GUIDE_URI, buildAuthoringGuide } from "../src/resources/authoringGuide.js";
import { PLACEMENT_MAP_SECTION, PLACEMENT_ROUTE } from "../src/tools/conventions.js";
import { PLACEMENT_RESPONSE } from "./placementStub.js";
import { RIGHTS_WORDS } from "./rightsWords.js";

/**
 * Story 170: the build guide for agents, offered at connect as an instruction
 * line, a prompt and a resource. The rules of Flow's elements are fetched live;
 * the guide adds only the layers Flow's rules do not name.
 */

const PROMPT = "build-or-change-agent";

function stub(placement: "served" | "down"): AxonityClient {
  return {
    get: async (path: string) => {
      if (path === PLACEMENT_ROUTE && placement === "served") return PLACEMENT_RESPONSE;
      throw new Error(`no route ${path}`);
    },
  } as unknown as AxonityClient;
}

async function connect(placement: "served" | "down"): Promise<Client> {
  const server = buildServer(stub(placement));
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: "t", version: "0" });
  await client.connect(clientSide);
  return client;
}

async function promptText(client: Client): Promise<string> {
  const got = await client.getPrompt({ name: PROMPT, arguments: {} });
  return got.messages.map((m) => (m.content as { text: string }).text).join("\n");
}

async function resourceText(client: Client): Promise<string> {
  const got = await client.readResource({ uri: AUTHORING_GUIDE_URI });
  return got.contents[0].text as string;
}

const LAYERS = [
  "Knowledge table",
  "Skill",
  "Reference doc",
  "Policy",
  "Persona",
  "Output schema with validator",
  "Code",
  "Model",
];

describe("170-AC1 the instructions carry one line for tenant work", () => {
  it("170-AC1 within 4096 characters, the Flow App rule still first, the tenant rule second", () => {
    expect(SERVER_INSTRUCTIONS.length).toBeLessThanOrEqual(4096);
    const sentences = SERVER_INSTRUCTIONS.split(/(?<=\.)\s/);
    expect(sentences[0]).toContain("get_flow_app_starter");
    const tenant = sentences.find((s) => s.includes("axonity_conventions"));
    expect(tenant).toBeDefined();
    expect(tenant).toContain("get_entity_authoring_contract");
    expect(tenant).toMatch(/before (your|the) first write/i);
  });

  it("170-AC1 the server announces them when an agent connects", async () => {
    const client = await connect("served");
    const text = client.getInstructions() ?? "";
    expect(text).toContain("axonity_conventions");
    expect(text).toContain("get_entity_authoring_contract");
    expect(text.length).toBeLessThanOrEqual(4096);
    await client.close();
  });
});

describe("170-AC2 prompt and resource give the same guide", () => {
  it("170-AC2 both are offered, and both return the same text", async () => {
    const client = await connect("served");
    expect((await client.listPrompts()).prompts.map((p) => p.name)).toContain(PROMPT);
    expect((await client.listResources()).resources.map((r) => r.uri)).toContain(AUTHORING_GUIDE_URI);
    expect(AUTHORING_GUIDE_URI).toBe("axonity://authoring/guide");
    const [fromPrompt, fromResource] = [await promptText(client), await resourceText(client)];
    expect(fromPrompt).toBe(fromResource);
    await client.close();
  });

  it("170-AC2 the guide gives the method: live read first, placement map, smallest change, one release, real workflow", async () => {
    const client = await connect("served");
    const text = await resourceText(client);
    expect(text).toMatch(/read_workflow_published/);
    expect(text).toMatch(/placement map/i);
    expect(text).toMatch(/smallest change/i);
    expect(text).toMatch(/one release/i);
    expect(text).toMatch(/new version/i);
    expect(text).toMatch(/no test copy|not a test copy/i);
    // the method comes before the layers, so it is read first
    expect(text.indexOf("Working method")).toBeLessThan(text.indexOf(PLACEMENT_MAP_SECTION.split("\n")[0]));
    await client.close();
  });

  it("170-AC2 the guide says what the release does not hold and that a run uses the published version", async () => {
    const client = await connect("served");
    const text = await resourceText(client);
    expect(text).toMatch(/policy or\s+reference doc is not part of that release: publish it apart/);
    expect(text).toMatch(/start_workflow_run\W+runs the published\s+version, not the draft/);
    expect(text).toContain("get_publish_release");
    await client.close();
  });

  it("170-AC2 the served rules are read live on every request, never copied into the guide", async () => {
    let reads = 0;
    const guide = (rules: string) =>
      buildAuthoringGuide({
        get: async () => {
          reads += 1;
          return { markdown: rules, rulesVersion: `v${reads}` };
        },
      } as unknown as AxonityClient);
    const [a, b] = [await guide("RULES-ONE"), await guide("RULES-TWO")];
    expect(a).toContain("RULES-ONE");
    expect(a).not.toContain("RULES-TWO");
    expect(b).toContain("RULES-TWO");
    expect(b).not.toContain("RULES-ONE");
    expect(reads).toBe(2);
  });
});

describe("170-AC3 the rule where each piece of knowledge belongs", () => {
  it("170-AC3 every layer has one line that says what belongs and what does not", async () => {
    const client = await connect("served");
    const text = await resourceText(client);
    for (const layer of LAYERS) {
      const lines = text.split("\n").filter((l) => l.startsWith(`- **${layer}**`));
      expect(lines, layer).toHaveLength(1);
      expect(lines[0], layer).toMatch(/\b(not|never)\b/i);
    }
    await client.close();
  });

  it("170-AC3 the section names no customer and no customer's vocabulary", () => {
    expect(PLACEMENT_MAP_SECTION).not.toMatch(/talentus|vacanc|vacature|recruit|candidate/i);
  });

  it("170-AC3 the section sends the boundary between Flow's own elements to the served rules", () => {
    expect(PLACEMENT_MAP_SECTION).toMatch(/served by this deploy|served live/i);
  });
});

describe("170-AC4 the served placement rules cannot be read", () => {
  it("170-AC4 the guide says that part is missing, and the rest stays usable", async () => {
    const client = await connect("down");
    const [fromPrompt, fromResource] = [await promptText(client), await resourceText(client)];
    expect(fromPrompt).toBe(fromResource);
    expect(fromResource).toContain("NOT AVAILABLE");
    expect(fromResource).not.toContain("rulesVersion");
    expect(fromResource).toContain("Working method");
    for (const layer of LAYERS) expect(fromResource).toContain(`- **${layer}**`);
    await client.close();
  });

  it("170-AC4 an answer without markdown counts as unreachable too", async () => {
    const text = await buildAuthoringGuide({ get: async () => ({ items: [] }) } as unknown as AxonityClient);
    expect(text).toContain("NOT AVAILABLE");
    expect(text).toContain("Working method");
  });
});

describe("170-AC5 nothing the connector writes here says who may do what", () => {
  it("170-AC5 instructions, prompt, resource and guide, served and unreachable", async () => {
    for (const placement of ["served", "down"] as const) {
      const client = await connect(placement);
      const [prompt, resource] = [await promptText(client), await resourceText(client)];
      for (const text of [SERVER_INSTRUCTIONS, client.getInstructions() ?? "", prompt, resource, PLACEMENT_MAP_SECTION]) {
        expect(RIGHTS_WORDS.exec(text)?.[0], placement).toBeUndefined();
      }
      const listed = [
        ...(await client.listPrompts()).prompts.map((p) => p.description ?? ""),
        ...(await client.listResources()).resources.map((r) => r.description ?? ""),
      ];
      for (const text of listed) expect(RIGHTS_WORDS.exec(text)?.[0]).toBeUndefined();
      await client.close();
    }
  });

  it("170-AC5 the test is not an empty net: a rights sentence in the guide would fail it", () => {
    expect(RIGHTS_WORDS.test(`${PLACEMENT_MAP_SECTION}\nA token may not publish.`)).toBe(true);
  });
});
