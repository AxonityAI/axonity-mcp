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


# A file field is a file field. FastAPI/pydantic spell the same multipart upload
# differently per release: `contentMediaType: application/octet-stream` (older),
# `format: binary` (newer, 0.165), or both. Flow hashes whatever the running
# image emits, and Flow has no lock file, so the spelling moves with the image
# without the contract moving. The hash cannot be normalised from this side, so
# every spelling is hashed and the connector accepts all of them (release 1.6.1
# hid upload_run_input_file for exactly this).
FILE_SPELLINGS = {
    "media": {"contentMediaType": "application/octet-stream"},
    "format": {"format": "binary"},
    "both": {"contentMediaType": "application/octet-stream", "format": "binary"},
}


def is_file_field(node):
    return (isinstance(node, dict) and node.get("type") == "string"
            and (node.get("format") == "binary"
                 or node.get("contentMediaType") == "application/octet-stream"))


def respell_files(node, spelling):
    if isinstance(node, dict):
        out = {k: respell_files(v, spelling) for k, v in node.items()}
        if is_file_field(node):
            out.pop("format", None)
            out.pop("contentMediaType", None)
            out.update(FILE_SPELLINGS[spelling])
        return out
    if isinstance(node, list):
        return [respell_files(v, spelling) for v in node]
    return node


# Flow runs in more than one version at once (production behind main, and the
# pin behind both), so a route whose form moved has more than one valid form.
# The snapshot pins one; the forms Flow itself reports are read from its own
# contract exports (compute_contract, see test/fixtures/README.md), one per Flow
# version, and every one that differs from the pin is accepted next to it, for
# that route only. A re-take of an export replaces its file: no list to keep here.
FLOW_CONTRACTS = ROOT / "test/fixtures/flow-contracts"


def flow_forms():
    """Route -> the forms Flow's contract exports report for it."""
    forms = {}
    for path in sorted(FLOW_CONTRACTS.glob("*.json")):
        for route, digest in json.loads(path.read_text())["routeShapes"].items():
            forms.setdefault(route, []).append(digest)
    return forms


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


def shapes_of(spec, spelling=None):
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
            if spelling:
                form = respell_files(form, spelling)
            canonical = json.dumps(without_prose(form), sort_keys=True, separators=(",", ":"), default=str)
            shapes[f"{method.upper()} {path}"] = hashlib.sha256(canonical.encode("utf-8")).hexdigest()[:12]
    return dict(sorted(shapes.items()))


def variants_of(spec, primary):
    """Extra accepted hashes per route: the other spellings of its file fields, and the forms of Flow's exports."""
    found = {}
    for spelling in FILE_SPELLINGS:
        for route, digest in shapes_of(spec, spelling).items():
            if digest != primary[route] and digest not in found.get(route, []):
                found.setdefault(route, []).append(digest)
    for route, digests in flow_forms().items():
        if route not in primary:
            continue
        for digest in digests:
            if digest != primary[route] and digest not in found.get(route, []):
                found.setdefault(route, []).append(digest)
    return {route: sorted(found[route]) for route in sorted(found)}


if __name__ == "__main__":
    spec = json.loads((ROOT / "test/fixtures/openapi.snapshot.json").read_text())
    shapes = shapes_of(spec)
    output = "// Generated from the pinned OpenAPI snapshot by scripts/generate-route-shapes.py.\n"
    output += "export const ROUTE_SHAPES: Readonly<Record<string, string>> = " + json.dumps(shapes, indent=2) + ";\n"
    output += ("// Other accepted forms of a route: file-field spellings (FILE_SPELLINGS) and the forms in Flow's exports (test/fixtures/flow-contracts/).\n"
               "export const ROUTE_SHAPE_VARIANTS: Readonly<Record<string, readonly string[]>> = "
               + json.dumps(variants_of(spec, shapes), indent=2) + ";\n")
    if "--stdout" in sys.argv:
        print(output, end="")
    else:
        (ROOT / "src/generated/routeShapes.ts").write_text(output)
