import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

import type { AxonityClient } from "../src/client.js";
import { followBackendContract } from "../src/contract.js";
import { registerAll } from "../src/index.js";

// Exported by Flow's compute_contract(app) in Render, alongside the OpenAPI
// pin. This fixture must come from the backend, not our copied hash generator.
const contract = JSON.parse(readFileSync(
  new URL("./fixtures/backend-contract.snapshot.json", import.meta.url), "utf8",
));

it("hides zero tools against the real backend contract used to refresh the pin", async () => {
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
