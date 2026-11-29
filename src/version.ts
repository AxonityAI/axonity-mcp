import { readFileSync } from "node:fs";

// Works from src and dist and follows npm's release version bump at publish.
export const CONNECTOR_VERSION: string = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
).version;
