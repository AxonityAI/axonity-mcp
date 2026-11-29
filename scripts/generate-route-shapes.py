#!/usr/bin/env python3
"""Build the runtime snapshot with Flow #2750's exact hashing algorithm.

Only the standard library is used. Keeping Python's JSON canonicalisation also
preserves its ASCII escaping and float spelling, which are part of the hash.
Source: axonity-flow bf7f5c581, services/deploy_contract_service.py + stable_hash.py.
"""
import hashlib
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parent.parent
PROSE = {"description", "title", "summary", "example", "examples", "operationId", "tags"}


def without_prose(node):
    if isinstance(node, dict):
        return {k: without_prose(v) for k, v in node.items() if k not in PROSE}
    if isinstance(node, list):
        return [without_prose(v) for v in node]
    return node


def refs(node):
    if isinstance(node, dict):
        ref = node.get("$ref")
        if isinstance(ref, str) and ref.startswith("#/components/schemas/"):
            yield ref[len("#/components/schemas/"):]
        for value in node.values():
            yield from refs(value)
    elif isinstance(node, list):
        for value in node:
            yield from refs(value)


def shapes_of(spec):
    components = (spec.get("components") or {}).get("schemas") or {}
    shapes = {}
    for path, operations in spec["paths"].items():
        if not path.startswith("/api/"):
            continue
        for method, operation in operations.items():
            if method not in {"get", "post", "put", "patch", "delete"}:
                continue
            responses = operation.get("responses") or {}
            form = {
                "parameters": sorted(operation.get("parameters") or [],
                                     key=lambda p: (str(p.get("in")), str(p.get("name")))),
                "requestBody": operation.get("requestBody"),
                "response": next((responses[c] for c in sorted(responses) if c.startswith("2")), None),
            }
            reached = {}
            pending = list(refs(form))
            while pending:
                name = pending.pop()
                if name in reached or name not in components:
                    continue
                reached[name] = components[name]
                pending.extend(refs(components[name]))
            form["components"] = reached
            canonical = json.dumps(without_prose(form), sort_keys=True, separators=(",", ":"), default=str)
            shapes[f"{method.upper()} {path}"] = hashlib.sha256(canonical.encode("utf-8")).hexdigest()[:12]
    return dict(sorted(shapes.items()))


if __name__ == "__main__":
    shapes = shapes_of(json.loads((ROOT / "test/fixtures/openapi.snapshot.json").read_text()))
    output = "// Generated from the pinned OpenAPI snapshot by scripts/generate-route-shapes.py.\n"
    output += "export const ROUTE_SHAPES: Readonly<Record<string, string>> = " + json.dumps(shapes, indent=2) + ";\n"
    if "--stdout" in sys.argv:
        print(output, end="")
    else:
        (ROOT / "src/generated/routeShapes.ts").write_text(output)
