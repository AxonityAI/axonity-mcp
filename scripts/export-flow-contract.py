#!/usr/bin/env python3
"""Write Flow's own contract export of one Flow version (axonity-mcp#195).

Usage, with the venv of that Flow version (see test/fixtures/README.md, "Taking an export"):
  ENVIRONMENT=development python scripts/export-flow-contract.py <backend-dir> <flow-sha> <environment> <out.json>
Writes compute_contract(app) with its MIN_CONNECTOR_VERSION, the two dev prefixes of Flow's
dump_openapi.py pruned, and contractHash recomputed with Flow's stable_hash.
"""
import json, sys, warnings
backend, sha, env, out = sys.argv[1:5]
sys.path.insert(0, backend)
warnings.simplefilter("ignore")
from src.main import app
from src.services.deploy_contract_service import compute_contract, MIN_CONNECTOR_VERSION
from src.utils.stable_hash import stable_hash
DEV = ("/api/v1/test-api", "/api/v1/_test")
c = compute_contract(app)
shapes = {r: h for r, h in c.route_shapes.items() if not r.split(" ", 1)[1].startswith(DEV)}
routes = sorted(shapes)
doc = {"buildVersion": sha, "contractHash": stable_hash(shapes), "environment": env,
       "minConnectorVersion": MIN_CONNECTOR_VERSION, "routes": routes, "routeShapes": dict(sorted(shapes.items()))}
open(out, "w").write(json.dumps(doc, indent=2, sort_keys=True) + "\n")
print(sha[:9], len(routes), doc["contractHash"])
