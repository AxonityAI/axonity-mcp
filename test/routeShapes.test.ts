import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { ROUTE_SHAPES } from "../src/generated/routeShapes.js";

it("ships exactly the snapshot generated at build time", () => {
  const generated = execFileSync("python3", ["scripts/generate-route-shapes.py", "--stdout"], { encoding: "utf8" });
  expect(generated).toBe(readFileSync("src/generated/routeShapes.ts", "utf8"));
  expect(Object.keys(ROUTE_SHAPES).length).toBeGreaterThan(900);
});

const generate = (spec: unknown) => JSON.parse(execFileSync("python3", ["-c",
  "import importlib.util,json,sys; s=importlib.util.spec_from_file_location('shapes','scripts/generate-route-shapes.py'); m=importlib.util.module_from_spec(s); s.loader.exec_module(m); print(json.dumps(m.shapes_of(json.load(sys.stdin))))",
], { input: JSON.stringify(spec), encoding: "utf8" }));

it("matches Flow's canonical digest for an empty operation form", () => {
  const form = '{"components":{},"parameters":[],"requestBody":null,"response":null}';
  const expected = createHash("sha256").update(form).digest("hex").slice(0, 12);
  expect(generate({ paths: { "/api/v1/empty": { get: {} } } })).toEqual({ "GET /api/v1/empty": expected });
});
it("includes transitive cyclic components, request and success forms, excluding prose and errors", () => {
  const spec = { paths: { "/api/v1/example": { post: {
    requestBody: { content: { "application/json": { schema: { $ref: "#/components/schemas/A" } } } },
    responses: { "200": { description: "success" }, "422": { description: "error" } },
  } } }, components: { schemas: {
    A: { properties: { child: { $ref: "#/components/schemas/B" } } },
    B: { properties: { back: { $ref: "#/components/schemas/A" }, value: { type: "string", description: "hello" } } },
  } } };
  const base = generate(spec);
  spec.components.schemas.B.properties.value.description = "changed prose";
  spec.paths["/api/v1/example"].post.responses["422"].description = "changed error";
  expect(generate(spec)).toEqual(base);
  spec.components.schemas.B.properties.value.type = "integer";
  expect(generate(spec)).not.toEqual(base);
});
