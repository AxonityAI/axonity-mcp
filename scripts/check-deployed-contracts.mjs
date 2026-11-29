#!/usr/bin/env node
/** Public, read-only release check. No service tokens or tenant calls. */
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export async function checkDeployments({ endpoints, version, register, follow, fetcher = fetch, log = console.log }) {
  // Injected by unit tests; the CLI uses exactly the shipped runtime decision.
  follow ??= (await import("../dist/contract.js")).followBackendContract;
  register ??= (await import("../dist/index.js")).registerAll;
  const results = [];
  for (const [environment, base] of Object.entries(endpoints)) {
    let result = { environment, connector: version, status: "warning", build: "unknown", contractHash: "unknown" };
    let contract;
    let readable = false;
    try {
      if (!base) throw new Error("no public URL configured");
      const url = new URL(base);
      if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
        throw new Error("configure a public HTTPS base URL without credentials, query or fragment");
      }
      url.pathname = url.pathname.replace(/\/$/, "") + "/api/v1/contract";
      const response = await fetcher(url.href, {
        headers: { "X-Axonity-Connector-Version": version },
        signal: AbortSignal.timeout(10_000),
        redirect: "error",
      });
      if (!response.ok) throw new Error(`contract not publicly readable (HTTP ${response.status})`);
      contract = await response.json();
      readable = true;
    } catch (error) {
      result.notice = error instanceof Error ? error.message : String(error);
    }
    // Network/auth/old-server problems only warn. Bugs in our evaluator must
    // still fail the gate instead of masquerading as an unreachable deploy.
    if (readable) {
      const plan = await follow({ get: async () => contract }, register, {
        apiUrl: base, connectorVersion: version, ignoreCache: true,
        log: () => {},
      });
      result = { ...result, url: base,
        build: typeof contract?.buildVersion === "string" ? contract.buildVersion : "unknown",
        contractHash: typeof contract?.contractHash === "string" ? contract.contractHash : "unknown",
        status: plan.hidden.size ? "incompatible" : plan.notice ? "warning" : "compatible",
        hiddenTools: [...plan.hidden.keys()].sort(), notice: plan.notice,
      };
    }
    // JSON records in Actions logs are reviewable exact-build evidence. The
    // summary uses a code block so remote prose cannot become Markdown markup.
    log(JSON.stringify(result));
    if (result.status === "warning") log(`::warning::${environment}: ${result.notice ?? "contract could not be fully checked"}`.replace(/[\r\n]/g, " "));
    if (result.status === "incompatible") log(`::error::${environment}: connector ${version} does not match build ${result.build}`);
    results.push(result);
  }
  return { failed: results.some(result => result.status === "incompatible"), results };
}

async function main() {
  const { CONNECTOR_VERSION } = await import("../dist/version.js");
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 2 || args[0] !== "--version" || !/^\d+\.\d+\.\d+(?:[-+].*)?$/.test(args[1]))) {
    throw new Error("Usage: check-deployed-contracts.mjs [--version MAJOR.MINOR.PATCH]");
  }
  const result = await checkDeployments({
    version: args[1] ?? CONNECTOR_VERSION,
    endpoints: {
      sandbox: process.env.AXONITY_SANDBOX_URL || "https://axonity.onrender.com",
      staging: process.env.AXONITY_STAGING_URL || "",
      production: process.env.AXONITY_PRODUCTION_URL || "",
    },
  });
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY,
      "\nDeployed backend contract checks (warning does not prove compatibility):\n\n```json\n" +
      JSON.stringify(result.results, null, 2).replace(/`/g, "\\u0060") + "\n```\n");
  }
  if (result.failed) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error(error); process.exitCode = 1; });
}
