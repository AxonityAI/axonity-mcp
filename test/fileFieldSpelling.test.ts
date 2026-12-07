/**
 * A file field is a file field. Release 1.6.1 hid `upload_run_input_file`
 * against a Flow main whose image ran a newer FastAPI: the same multipart
 * upload was spelled `format: binary` instead of `contentMediaType`, so the
 * route form hashed differently while the contract had not moved. The backend
 * hashes its own spelling, so the connector accepts every spelling.
 */
import { execFileSync } from "node:child_process";
import { expect, it, vi } from "vitest";
import type { AxonityClient } from "../src/client.js";
import { followBackendContract } from "../src/contract.js";
import { ROUTE_SHAPES } from "../src/generated/routeShapes.js";
import { registerAll } from "../src/index.js";
import { normalizeFileFields } from "../scripts/check-contract-drift.mjs";

/** Flow's route hashes for the pinned snapshot, its file fields spelled one way. */
const hashes = (spelling: string | null): Record<string, string> => JSON.parse(execFileSync("python3", ["-c",
  "import importlib.util,json,sys; s=importlib.util.spec_from_file_location('g','scripts/generate-route-shapes.py'); m=importlib.util.module_from_spec(s); s.loader.exec_module(m); " +
  "print(json.dumps(m.shapes_of(json.load(open('test/fixtures/openapi.snapshot.json')), sys.argv[1] if sys.argv[1] != 'none' else None)))",
  spelling ?? "none"], { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 }));

const follow = (routeShapes: Record<string, string>) => followBackendContract(
  { get: async () => ({ routes: Object.keys(routeShapes), routeShapes, minConnectorVersion: "1.4.0", buildVersion: "t", environment: "t" }) } as unknown as AxonityClient,
  (server, client) => registerAll(server as never, client as never),
  { apiUrl: "https://spelling.test", ignoreCache: true, log: vi.fn() },
);

it.each([null, "media", "format", "both"])("hides no tool when Flow spells file fields as %s", async (spelling) => {
  const plan = await follow(hashes(spelling));
  expect([...plan.hidden.keys()]).toEqual([]);
  expect(plan.status).toBe("ok");
});

it("still hides a tool whose form really changed", async () => {
  const shapes = { ...hashes("format"), "POST /api/v1/run-input-files": "000000000000" };
  expect([...(await follow(shapes)).hidden.keys()]).toContain("upload_run_input_file");
});

it("pins the build-time hashes to the snapshot as dumped", () => {
  expect(hashes(null)).toEqual(ROUTE_SHAPES);
});

it("the drift check reads the three spellings as one", () => {
  const field = (extra: object) => ({ components: { schemas: { B: { properties: { file: { type: "string", ...extra } } } } } });
  const a = normalizeFileFields(field({ contentMediaType: "application/octet-stream" }));
  expect(normalizeFileFields(field({ format: "binary" }))).toEqual(a);
  expect(normalizeFileFields(field({ format: "binary", contentMediaType: "application/octet-stream" }))).toEqual(a);
  expect(normalizeFileFields(field({ format: "date-time" }))).not.toEqual(a);
});
