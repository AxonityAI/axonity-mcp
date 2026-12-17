import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import type { AxonityClient } from "../src/client.js";
import { followBackendContract } from "../src/contract.js";
import { registerAll } from "../src/index.js";
import { loadFlowContracts, pinProblems } from "./flowPin.js";

// Flow's exported contract with the scoped #3525 merge forms overlaid; see
// fixtures/README.md. Every route form comes from Flow, including the two
// merge forms, rather than our copied hash generator.
const contract = JSON.parse(readFileSync(
  new URL("./fixtures/backend-contract.snapshot.json", import.meta.url), "utf8",
));

it("hides zero tools against the composed backend contract pin", async () => {
  const plan = await followBackendContract(
    { get: async () => contract } as unknown as AxonityClient,
    (server, client) => registerAll(server as never, client),
    { apiUrl: "https://backend-contract.fixture", log: () => {} },
  );
  console.log(JSON.stringify({ backendBuild: contract.buildVersion,
    contractHash: contract.contractHash, hiddenTools: plan.hidden.size }));
  expect([...plan.hidden.entries()]).toEqual([]);
  expect(plan.status).toBe("ok");
  expect(plan.notice).toBeUndefined();
});

// The pin test (axonity-mcp#195). Fixtures in test/fixtures/flow-contracts/ are
// Flow's own export, one per Flow version: production and main. A tool whose
// route has a form that is neither the pin nor a variant fails here, naming the
// tool and the route, before a release. A route no tool calls cannot fail it.
describe("pin against the Flow contract exports", () => {
  it("195-AC5 has an export of Flow production and of Flow main, each with its build and shapes", () => {
    expect(Object.keys(loadFlowContracts()).length).toBeGreaterThanOrEqual(2);
  });

  const exports = Object.entries(loadFlowContracts());
  it.each(exports)("195-AC1/AC4 hides no tool on %s", async (file, flow) => {
    const { status, problems } = await pinProblems(flow);
    expect(problems, `tool: route(s) hidden on Flow ${flow.buildVersion}`).toEqual([]);
    expect(status).toBe("ok");
  });
});
