import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { AxonityClient } from "../src/client.js";
import { followBackendContract } from "../src/contract.js";
import { registerAll } from "../src/index.js";

/** Flow's own contract exports (compute_contract), one file per Flow version: `<production|main>-<sha>.json`.
 *  The env var only lets test/pinDrift.test.ts run the CI pin test on another set; it is not a setting. */
export const FLOW_CONTRACTS = process.env.AXONITY_FLOW_CONTRACTS_DIR
  ?? fileURLToPath(new URL("./fixtures/flow-contracts/", import.meta.url));

export interface FlowContract {
  buildVersion: string;
  routes: string[];
  routeShapes: Record<string, string>;
  [key: string]: unknown;
}

/** Read every export in `dir`. Throws, with the reason, when the pin cannot be checked. */
export function loadFlowContracts(dir: string = FLOW_CONTRACTS): Record<string, FlowContract> {
  if (!existsSync(dir)) throw new Error(`Flow contract exports are missing: ${dir} does not exist`);
  const found: Record<string, FlowContract> = {};
  for (const file of readdirSync(dir).filter((name) => name.endsWith(".json")).sort()) {
    const contract = JSON.parse(readFileSync(`${dir}/${file}`, "utf8")) as FlowContract;
    if (typeof contract.buildVersion !== "string" || !contract.buildVersion) {
      throw new Error(`${file} has no buildVersion: take it from Flow's compute_contract export`);
    }
    if (!contract.routeShapes || Object.keys(contract.routeShapes).length === 0) {
      throw new Error(`${file} has no routeShapes: the export is empty`);
    }
    found[file] = contract;
  }
  for (const kind of ["production", "main"]) {
    if (!Object.keys(found).some((file) => file.startsWith(`${kind}-`))) {
      throw new Error(`No Flow ${kind} export (${kind}-<sha>.json) in ${dir}: the pin is not checked against Flow ${kind}`);
    }
  }
  return found;
}

/** Run the connector's own startup check on a Flow contract; one line per hidden tool, with its route(s). */
export async function pinProblems(contract: FlowContract) {
  const plan = await followBackendContract(
    { get: async () => contract } as unknown as AxonityClient,
    (server, client) => registerAll(server as never, client as never),
    { apiUrl: "https://flow-pin.test", ignoreCache: true, log: () => {} },
  );
  const problems = [...plan.hidden.entries()].map(([tool, routes]) => `${tool}: ${routes.join(", ")}`);
  return { status: plan.status, hidden: plan.hidden, problems };
}
