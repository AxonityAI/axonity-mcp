# `tools-list.baseline.json` — the served tool surface of one commit

The name, description and input schema of every tool this connector serves, on
stdio and on the hosted route, recorded by `scripts/dump-tools-list.mjs` at one
commit. `test/toolAnnotations.test.ts` pins the surface against it (#3693 AC3,
review ronde 1 must 1): the annotations may change nothing else about a tool, so
a changed name, description or schema — and any tool a story did not name —
fails the test instead of shipping silently.

## Provenance

- **The basis of #3693's AC3 regression, 2026-12-23.** Recorded at `origin/main`
  = `58a73fb9` ("1.7.9"), the commit before the annotations: 602 tools on stdio
  and 602 on hosted. Made in a clean worktree of that sha (`npm ci`, `npm run
  build`) with `node scripts/dump-tools-list.mjs -o
  test/fixtures/tools-list.baseline.json`; the recorded `commit` field inside
  the file names the sha it was made at. The story adds exactly one tool,
  `read_stored_connector`; the test names it up front. Regenerate at the commit
  that deliberately changes the surface, never to make a red test green.

# `openapi.snapshot.json` — pinned backend contract

This is a vendored copy of the Axonity Flow backend's OpenAPI schema
(`GET /openapi.json`). `test/conformance.test.ts` pins the MCP's route surface
and the enums quoted in `axonity_conventions` to it, so a divergence between
this connector and the backend fails CI instead of misleading an agent.

Why vendor it (rather than fetch live): CI has no running backend, and a pinned
copy makes a renamed field / removed route / changed enum show up as a real
diff in review.

## Provenance

- **Live agent shape check (axonity-mcp#190), 2026-12-24.**
  Only `GET /api/v1/authoring/agents/{agent_id}/placement` and its four new
  schemas are composed into the OpenAPI pin from Flow `origin/main` at
  `91b50029b696ace23c649e41b5bba5c0bbfc8b4d`. A clean `git archive` of
  that backend ran its own `dump_openapi.py`, `dump_token_route_classes.py`
  and `dump_deploy_contract.py` in Render sandbox
  `sbx-18p4gdcmh5th42hec73ejine0`, with `/root/venv/bin/python` and
  `ENVIRONMENT=development`, no database. Flow reports form `2bcccc8bbcdf`
  and class `lezen`. The backend-contract pin adds only that route; its
  contract hash is recomputed using Flow stable_hash. Historical Flow
  exports remain unchanged. The route is optional for architecture review:
  older or unreadable deploys retain the tool and report unavailability.
  The tools-list baseline updates only this tool description on stdio and
  hosted for the intentional surface change; all other entries stay pinned.


- **Platform actor in the audit trail (axonity-flow#3556).**
  `flow-contracts/story-3556-40182d291.json` is Flow's complete contract export
  from the unmerged story commit `40182d2911fac37ee22201f823cac01fed4315c8`,
  generated in Render with `export-flow-contract.py` (997 routes). SHA-256
  `2c74f91fe36695352b0e65c2ddf18461eaac087ea873af640bf0540adf0b04bd`, contract hash `ba3c612d34ae`; the audit events form is
  `cd16c7c104b2`. The existing production and main exports remain pinned.
  Generating variants from this export adds only that form, retaining prior forms.
  Remove this story export after #3556 merges into Flow and a new main export replaces it.

- **The connector read route of axonity-flow#3694 pinned (axonity-mcp#3693 story #3693), 2026-12-23.**
  `POST /api/v1/tools/{tool_id}/execute-connector-read` (Flow #3694, merged as `8d332a80c`), the read-only
  road beside `execute-connector` for `read_stored_connector`. Taken from a real dump of Flow `origin/main`
  at `b0d52ad6a` (a clean temporary worktree of that sha, a python 3.13 venv with
  `pip install 'backend[sandbox]'`, `ENVIRONMENT=development`, no database) with the backend's own
  `scripts/dump_openapi.py`, `scripts/dump_deploy_contract.py` and `scripts/dump_token_route_classes.py`.
  ONLY this route was composed in, nothing else of the Flow diff since the last pin: the operation verbatim
  from the dump, into `openapi.snapshot.json`; the three schemas it reaches
  (`ExecuteStoredConnectorRequest`, `ExecuteStoredConnectorResponse`, `HTTPValidationError` — the same ones
  `execute-connector` reaches) verified structurally identical, modulo prose no form hash reads, between the
  dump and the pin. The route's form is `92a4f0d89f56`, the same as `execute-connector`'s and the same one
  Flow's own contract export reports for it. The token class is Flow's own table row (`actie`). The route was
  added to `backend-contract.snapshot.json` and to each export of `flow-contracts/`, with `contractHash`
  recomputed over the route shapes with Flow's own `stable_hash`
  (`backend-contract.snapshot.json` `ca96bd0bee24` → `50a765fed067`;
  `production-b45224aa1.json` `c7b506fa6f28` → `c66ef0c877eb`;
  `main-8938465b1.json` `eea47dc96ef9` → `e651663362ee`;
  `story-3552-7bd4c3fd3.json` `ab3c46449ed0` → `b60f71f82472`).
  `routeShapes.ts` and `tokenRouteClasses.ts` are regenerated from these pins, and the README's count of
  partitioned operations moves 975 → 976. The next full re-take of a pin replaces these lines.

- **Readable names (axonity-flow#3449).** `flow-contracts/main-8938465b1.json`
  replaces the main export with the contract of Flow commit
  `8938465b1cfa31493b05be0962b21f4637d82ac1`, generated from its archived
  backend in a Render sandbox using `export-flow-contract.py`. It contains
  996 routes and contract hash `eea47dc96ef9`. The production pin remains.
  Generic tool and policy writes pass `displayName` through; reads retain it.

- **Invocation activity `turn_state` (axonity-flow#3552).**
  `flow-contracts/story-3552-7bd4c3fd3.json` is Flow's complete contract export
  from the unmerged story commit `7bd4c3fd36c39aed7887ff7d3001434a7ea0bb6e`,
  generated in Render with `export-flow-contract.py`, Python 3.13.9 and FastAPI
  0.168.4. SHA-256 `ea282bc5cb4832feb815035463fbbae6887ab3eb433f387c9670727184c8b76c`,
  contract hash `ab3c46449ed0`; the invocation messages form is `dcf4f13c3e23`.
  The existing production and main exports remain pinned. Generating variants
  from this export adds only the invocation messages form, retaining prior forms.
  Remove this story export after #3552 merges into Flow and a new main export replaces it.

- **Merge as a durable job (axonity-flow#3525), 2026-12-17.**
  This is a composed pin: MCP `main` at `b18fcb24c` plus only the two merge
  operations and their three schemas (`MergeBranchRequest`, `MergeBranchResponse`,
  `MergeJobResponse`) from Flow's exports at `b6e880c6c`, taken in the `b3525`
  Render sandbox. The exports came from `scripts/dump_openapi.py`,
  `scripts/dump_deploy_contract.py` and `scripts/dump_token_route_classes.py`.
  The complete refresh was narrowed by the team leader's decision: unrelated
  routes and schemas stay at MCP `main`, pending their own product decisions.
  This pin contains 975 OpenAPI operations and 991 backend-contract routes;
  it does not claim to be a complete export of one deployed Flow version.
  The merge POST now returns 202 with `MergeJobResponse` and requires `fullName`
  and `pullRequestNumber`. The new admin-person status route returns the stored
  `MergeBranchResponse`, including a terminal refusal and its reason. Both routes
  remain closed to machine credentials. Backend-generated form hashes:
  `POST /api/v1/config/branches/merge`: `c84881d7539a`;
  `GET /api/v1/config/branches/merges/{job_id}`: `e48c2ecce76b`.
  Both operations remain excluded by the existing `config / migration surface`
  rule in `src/denyList.ts`; no merge tool is added. The backend-contract hash
  is recomputed with Flow's `stable_hash`: `ca96bd0bee24`. Its metadata labels
  the composition rather than attributing it to the old export's build.
  `routeShapes.ts` and `tokenRouteClasses.ts` are regenerated from these pins.
  A full `check:contract` against the newer backend still reports pre-existing
  drift outside these two operations; the builder report compares it with the
  same check against the unchanged MCP-main pin.
  The historical `flow-contracts/` exports stay as recorded.

- **`reaches` with `reads` and `workspace/knowledge-choices` pinned (axonity-mcp#175), 2026-12-17.**
  `flow-contracts/main-9fc9a21fe.json` is replaced by `main-5dea574a0.json`: Flow `main` at
  `5dea574a04902aac9ee4b6b9ca9676d4241539e9` (the merge of #3502, which adds `reads` to every place of
  `GET /data-tables/{id}/reaches`; 993 routes, contract hash `8d2149697983`), taken as described under
  "Taking an export" (clean `git archive` in a Render sandbox, python 3.13.18, `pip install .[sandbox]`,
  `ENVIRONMENT=development`, no database). The pin keeps the old form of `reaches` (`b61b7dd11ba4`, the
  one of production) and accepts the new one (`41d8626c1f6a`) as a variant, so a Flow with and a Flow
  without `reads` both work; the tool says "niet beschikbaar op deze deploy" for a place without `reads`.
  `GET /workspace/knowledge-choices` was in the token classes but not in the OpenAPI snapshot: its path
  and the three schemas it newly needs (`KnowledgeChoices`, `KnowledgeChoice`, `PendingWorkspaceRelease`)
  come from Flow's own `scripts/dump_openapi.py` on the same checkout (form `4d87ee1d4974`, the one both
  Flow exports report), and the route is added to `backend-contract.snapshot.json` (`contractHash`
  recomputed with Flow's `stable_hash`, `51422602e807`). Nothing else of the OpenAPI snapshot is re-taken.
  The route is optional for the tool (`src/contract.ts`): a deploy without it does not switch the tool off.

- **`entity-contracts.tool-conditional_trigger.json` re-recorded (axonity-mcp#192), 2026-12-17.**
  From axonity-flow `main` at `3e7e8f4f349905993130fdef07fe0faae99c43cc` (#3489, story #3479: the route
  now also serves `concept` and `table_relationship`; `data_source` and `table_database` were not yet in
  the old recording either). A clean `git archive` of that sha in a Render sandbox, python 3.13,
  `pip install .[sandbox]`, `ENVIRONMENT=development`, no database. The route
  `GET /api/v1/authoring/entity-contracts?kinds=tool,conditional_trigger` is called through the ASGI
  app (`TestClient`, `get_auth_context` overridden) and the answer written with `indent=2`,
  `sort_keys=True`, `ensure_ascii=False`, no trailing newline, like the file it replaces. `kinds` is now
  nineteen; `rulesVersion` `045b19c26797`. The route form in `src/generated/routeShapes.ts` is unchanged.

- **Pin checked against Flow production and Flow `main` (axonity-mcp#195), 2026-12-17.**
  `flow-contracts/` holds Flow's own contract export (`deploy_contract_service.compute_contract(app)`
  with its `MIN_CONNECTOR_VERSION`, `ENVIRONMENT=development`, no database, the two dev prefixes of
  `dump_openapi.py` pruned, `contractHash` recomputed with Flow's `stable_hash`), one file per Flow
  version, named `<production|main>-<sha>.json`: production `b45224aa1818` (staging runs the same sha;
  1003 routes, contract hash `c7b506fa6f28`, the one `/api/v1/contract` of production serves) and `main`
  `9fc9a21febcb` (`origin/main` on 2026-12-17; 992 routes, `235d53d56aef`). Taken from a clean
  `git archive origin/main backend` and `git archive b45224aa1 backend` of axonity-flow, each in a
  venv with `pip install .[sandbox]` (python 3.13, fastapi 0.168.1, pydantic 2.14.4; Flow has no lock
  file), with `scripts/export-flow-contract.py` (see "Taking an export" below).
  `scripts/generate-route-shapes.py` reads these files: every form a file reports for a route of the
  pin, when it is not the pin itself, becomes a `ROUTE_SHAPE_VARIANTS` entry for that route (so the pin
  and its variants are the old form, the production form and the `main` form of a route, and only of
  that route). `OTHER_FORMS` is gone: the `GET /workflows/operations` form of #3468 comes from the
  `main` file. `test/backendContractCompatibility.test.ts` runs the connector's own startup check on
  every file and fails, naming tool and route, when a tool is hidden; it also fails when the
  production or `main` file is missing, empty or has no `buildVersion`. To refresh: replace the file of
  that Flow version (new sha in the name). A red pin test (tool and route named) means a form of that
  route changed: first look at what changed (`shapes_of` of `scripts/generate-route-shapes.py` on the
  OpenAPI of both sides, or a diff of the two exports) and whether the tool still fits the new form;
  only then run `npm run build` (it ACCEPTS the new form: every form an export reports becomes a
  variant, also one that breaks a tool), and `npm test`. `openapi.snapshot.json`
  is NOT re-taken: the conformance tests read it, and a re-take is its own change.

- **Taking an export** (the whole sequence; `<kind>` is `production` or `main`, `<sha>` the full Flow sha):
  ```
  mkdir x && git -C <axonity-flow> archive <sha> backend | tar -x -C x
  python3.13 -m venv x/venv && x/venv/bin/pip install 'x/backend[sandbox]'
  ENVIRONMENT=development x/venv/bin/python scripts/export-flow-contract.py x/backend <sha> <prod-export|main-export> \
    test/fixtures/flow-contracts/<kind>-<first 9 of sha>.json
  ```
  The script prints the sha, the number of routes and the contract hash; the last equals the one
  `/api/v1/contract` of that Flow serves. `AXONITY_FLOW_CONTRACTS_DIR` (read in `test/flowPin.ts`)
  is only for tests: `test/pinDrift.test.ts` uses it to run the CI pin test on another set of exports.

- **Two forms accepted for `GET /api/v1/workflows/operations` (Refs axonity-flow#3468), 2026-12-17.** (Since axonity-mcp#195 the `OTHER_FORMS` list named below is replaced by `flow-contracts/`; the hashes are the same.)
  Flow #3468 (`d338b8659`) added `stepSettings` to the answer of this route, so its form
  hash moved from `755290396001` (the pinned snapshot) to `5eab2e441541`. Staging runs that
  Flow, production does not yet, so old and new Flow run at the same time and the connector
  must accept both: the old hash stays the pin, the new one is listed in `OTHER_FORMS` of
  `scripts/generate-route-shapes.py` and comes out as a `ROUTE_SHAPE_VARIANTS` entry (the
  same list that holds the file-field spellings, `src/contract.ts` reads one list). The
  snapshot itself is NOT re-taken, for the reason of the entry below. How the new hash was
  computed: a clean `git archive` of axonity-flow `origin/main` (`9fc9a21fe`, which contains
  `d338b8659`; the same archive at `d338b8659` gives the same hash), Flow's own
  `backend/scripts/dump_openapi.py` (`ENVIRONMENT=development`, no database), then
  `shapes_of` of `scripts/generate-route-shapes.py` on that dump. Drop the `OTHER_FORMS`
  entry when the snapshot is re-taken on a Flow that every deploy runs.

- **One more route added (axonity-mcp#184), 2026-12-16.**
  `GET /api/v1/publish-approvals/release/readiness` (axonity-flow#3444, merged as
  `67a6d855e`), taken from Flow's own `scripts/dump_openapi.py` run on a clean
  `git archive` of `origin/main` (`ENVIRONMENT=development`, no database): the path
  and the two schemas it newly needs (`ReleaseReadiness`, `PublishBlocker`), nothing
  else. Flow `main` is far ahead of this pin (about 40 more routes, and `ReleaseMemberItem`
  now types its blockers and warnings), so a full re-take was NOT made here: it would
  change the form of other routes (`POST /publish-approvals/release` among them) and is
  its own change. Consequence: the form hash of this route here (`8752f1883485`, from the
  pinned `ReleaseMemberItem`) is not the one Flow reports today (`f8d6998bb4e6`); the route
  is optional for the tool (`src/contract.ts`), so the difference hides nothing. The line
  in `token-route-classes.snapshot.json` (class `lezen`) is Flow's own; `contractHash`
  is recomputed as for the route above (`8e69d8d675ac`). The next re-take replaces these lines.

- **One route added by hand (axonity-mcp#167, round 3), 2026-12-16.**
  `GET /api/v1/publish-approvals/readiness` (axonity-flow#3431, merged as `80cff3b68`)
  and its `PublishReadiness` schema, written from `routes/publish_approvals.py` and
  `schemas/publish_approval.py` on that commit; the same line in
  `token-route-classes.snapshot.json` (class `lezen`) and in the routes and route
  shapes of `backend-contract.snapshot.json`, with the shape hash that
  `scripts/generate-route-shapes.py` gives. `contractHash` is recomputed from the
  988 route shapes with Flow's own `stable_hash` (`utils/stable_hash.py`: sha256 of
  the sorted-key, compact JSON, first 12 characters), no Flow run needed: the same
  formula gives the old `38c35ee73f3e` for the old 987 and `d1df229de3a2` now. This
  is not a re-take: the OpenAPI lines for the route and `PublishReadiness` were
  written by hand from Flow's source, not dumped, and nothing else of Flow changed.
  The next re-take from a clean checkout replaces these lines.

- **Contract re-taken on Flow `ac5e38fc8` (axonity-mcp#393), 2026-12-07.**
  After Flow #2986 (an empty upload, `sizeBytes` 0, is allowed): `openapi.snapshot.json`
  and `backend-contract.snapshot.json` regenerated from a clean checkout of
  `origin/main` (971 operations, 987 routes, contract hash `38c35ee73f3e`).
  `request_run_input_upload` now takes `sizeBytes` 0 (its route form changed, so
  `routeShapes.ts` follows). `check:contract`: no drift; the real-contract test hides 0 tools.

- **Contract re-taken on Flow `b833a0d96` (axonity-mcp#149), 2026-12-07.**
  After Flow #2984 (`uploadUrl` in the answer of `POST /run-input-files/uploads`;
  a release with blockers is refused): all four pins regenerated from a clean
  checkout of `origin/main` as below (971 operations, 987 routes, contract hash
  `1cd6d502239c`). `check:contract`: no drift; the real-contract test hides 0
  tools (`list_system_tools`, `unpublish_workflow`, `update_module_settings` and
  `set_application_executors` included). `GET/PUT /tenant-settings/token-self-publish`
  stay without a tool on purpose: a token may not set that switch (deny rule).

- **Contract refresh to Flow `ddf70a050` (axonity-mcp#393, item 393 b, d, f, h, i),
  2026-12-07.** Taken from a clean checkout of Flow `origin/main` `ddf70a050`
  (PR #2980 merged; #2971, #2972, #2973 and R10 #2953 before it), with its own
  `scripts/dump_openapi.py`, `scripts/dump_token_route_classes.py` (through
  `generate-token-route-classes.mjs --flow`) and
  `deploy_contract_service.compute_contract(app)`, all `ENVIRONMENT=development`:
  `openapi.snapshot.json` (971 operations), `token-route-classes.snapshot.json`,
  `backend-contract.snapshot.json` (987 mounted routes, contract hash
  `5afbc5578c26`), `routeShapes.ts`, `tokenRouteClasses.ts`. New routes:
  `POST/GET/PUT /run-input-files/uploads` (tools `request_run_input_upload` and
  `confirm_run_input_upload`; the PUT is the agent's, on purpose),
  `GET/PUT /tenant-settings/token-self-publish` (closed to tokens, excluded by
  rule), and `PUT /modules/{id}/enabled` is now a token request
  (`request_module_enable`; its deny rule is gone).
  `npm run check:contract` reports no drift and the real-contract test hides 0 tools.

- **Contract-form guard #144 M1, 2026-11-29.** Complete OpenAPI pin from
  Flow `origin/main` at `2dec3991d5a6a5dda531e1e82b410d8845798db8`
  (after contract-form backend #2750, `bf7f5c581`). Exported in Render sandbox
  `sbx-18p4gdc668bl6e07s73cuuup0`, from `git archive` of that exact commit,
  with `scripts.dump_openapi.build_openapi/serialize` and the backend's own
  `deploy_contract_service.compute_contract(app)`. `ENVIRONMENT=staging`,
  a disposable test signing secret and sandbox-only database settings; no app
  lifespan, server, tenant or external database was used. The resulting
  `backend-contract.snapshot.json` records 957 mounted API routes, their actual
  backend hashes and contract hash `6c29fe6960aa`. The OpenAPI pin has 963
  operations; `src/generated/routeShapes.ts` was regenerated in Render from
  this pin. `backendContractCompatibility.test.ts` exercises the real
  `registerAll` against the backend-exported fixture: the old pin hid 26 tools
  (RED), the refreshed pin hides 0 (GREEN). This fixture is not calculated
  using the MCP's copied hash algorithm.

- **Contract refresh to Flow `cc30e0274` (axonity-mcp#393), 2026-12-06.**
  The pin was 253 commits behind: 34 route forms differed and 37 tools were
  hidden at startup. Everything was regenerated from a checkout of Flow
  `origin/main` (`cc30e0274`) with its own `scripts/dump_openapi.py` and
  `deploy_contract_service.compute_contract(app)` (`ENVIRONMENT=development`):
  `openapi.snapshot.json` (969 operations), `backend-contract.snapshot.json`
  (985 mounted routes, contract hash `d368d5ece85e`), `routeShapes.ts`.
  `tokenRouteClasses.ts` and `listFilters.ts` came out unchanged. No tool needed
  a new form: `backendContractCompatibility.test.ts` hides 0 tools, and
  `npm run check:contract` against that checkout reports no drift.

- **Unpublish a workflow (platform-onderhoud), 2026-11-23, not released.**
  A PARTIAL pin, like the approvals one below: only
  `POST /api/v1/workflows/{workflow_id}/unpublish` (new optional body
  `UnpublishWorkflowRequest` with `reason`; the answer is now
  `UnpublishResponse` or `ActionApprovalAccepted`) and the schemas it newly
  references (`UnpublishWorkflowRequest`, `ActionApprovalAccepted`,
  `ActionApprovalItem`, `ActionApprovalCheck`, `ActionChangeItem`) were copied
  from a dump of Flow branch `jonathan-deramaix/unpublish-workflow`
  (axonity-flow#2626, not merged), with the checkout's own
  `scripts/dump_openapi.py` and `scripts/dump_token_route_classes.py`, run with
  `env -i`, `ENVIRONMENT=development` and an unreachable database URL. The
  token table changes the one row of that route from `dicht` to
  `configuratie`; `src/generated/tokenRouteClasses.ts` is regenerated. OpenAPI
  keeps 951 operations, 3,099,198 bytes, SHA-256
  `a324dcf2bece80fb552c17d96674a3d0d8ed90bf17be34b842722fb1b39d1b7f`; the
  token table has 983 rows, 110,170 bytes, SHA-256
  `d2c268eaf47271a91fb69a9febb6d6702b4243c349c2cc6772ae850636fee252`.
  Re-take the whole pin on Flow `main` after #2626 merges.

- **Approvals paging (platform-onderhoud, blok a), 2026-11-23, not released.**
  A PARTIAL pin, on purpose: only `GET /api/v1/publish-approvals` (new
  `origin`, `entityType`, `agentId`, `cursor`; `limit` without a maximum, the
  backend caps it), `GET /api/v1/publish-approvals/summary` (new) and the
  schemas they reference (`PublishApprovalListResponse` with `nextCursor`;
  `PublishApprovalSummary`, `ApprovalStatusCounts`, `ApprovalOriginCounts`,
  `ApprovalKindCount`, `ApprovalAgentCount`) were copied from a dump of Flow
  `d6bcc55d2` (PR #2608, not merged). The dump is the checkout's own
  `scripts/dump_openapi.py` and `scripts/dump_token_route_classes.py`, run with
  `env -i`, `ENVIRONMENT=development` and an unreachable database URL; nothing
  else of it was taken, because Flow `main` has moved since the previous pin by
  eight operations this connector has not decided yet (`/action-approvals*`,
  `/data-tables/{id}/replacement/*`) and deciding them is not this change. The
  token table gains the one row `GET /api/v1/publish-approvals/summary`
  (`lezen`), as the dump has it; `src/generated/tokenRouteClasses.ts` is
  regenerated. OpenAPI now has 951 operations (950 -> 951), 3,091,230 bytes,
  SHA-256 `282b9e435de724c01005c57639fb85b48b2780bf2482a901413da61d0bddc633`.
  Re-take the whole pin on Flow `main` after #2608 merges.

- **Methods (R6 of agent-first), 2026-11-19, not released.** The complete OpenAPI
  and token-route tables come from Flow `main` `e00df9b36` (Methods, #2491, with
  the Tools merge and the Flow-App frame, #2495, in it): this is the pin the
  Tools entry below said was to be re-taken after the merge. The checkout (the
  primary one, at that commit, with only unrelated untracked files) was read and
  not changed. OpenAPI came from `scripts/dump_openapi.py` and the token table
  from `scripts/generate-token-route-classes.mjs --flow`, both run with `env -i`,
  `ENVIRONMENT=development` and an unreachable database URL; run twice, both
  came out byte for byte the same, and no server, database or tenant was touched.
  - OpenAPI has 894 operations (892 -> 894), 2,855,559 bytes, SHA-256
    `7488450caf3d334a376ea0b36b900147e24b1a24a3ce841cfe579718f35c7a74`.
    The rename: 29 operations of `/api/v1/flows*` and `/api/v1/flow-steps*` /
    `/api/v1/flow-step-prompts*` are gone and their 29 counterparts are
    `/api/v1/methods*`, `/api/v1/method-steps*` and `/api/v1/method-step-prompts*`;
    `flowSteps`, `flowStepId` and `flowId` are `methodSteps`, `methodStepId` and
    `methodId`; the kind `flow` is `method` in every enum that had it. New with
    Methods: `GET /methods/{id}/used-by`, `draftMajorVersion`,
    `publishedMajorVersion` and `usedByCount` on the method rows, and
    `usedInSteps`/`usedInMethods`/`usedInEveryStep` on a prompt snippet. The one
    operation that is not Methods: `GET /apps/{slug}/frame` (Flow-App, main #2495).
    The old addresses are not in the schema: the backend rewrites them before
    routing for an older connector, and this one does not call them.
  - Token-route classes have 926 rows, 102,879 bytes, SHA-256
    `dc30463e176a21a8bfb673a27a7ea2aea655c224c657cceb01b1c37209776753`.
    `src/generated/tokenRouteClasses.ts` and `src/generated/listFilters.ts`
    are regenerated.

- **Tools (R9 of agent-first), 2026-11-19, not released.** The complete OpenAPI
  and token-route tables come from Flow `f866f787a8f7ff769cd24133b8d921cf479e4280`
  (branch `af-r9-tools`, PR #2489, main `4c1bfa5ad` merged in). Both fixtures are
  the output of that checkout's canonical exporters (`scripts/dump_openapi.py`,
  `scripts/dump_token_route_classes.py`) run with `env -i`,
  `ENVIRONMENT=development`, unreachable database URLs and `python -B -I`; the
  checkout was clean before and after, and no server, database or tenant was
  touched. Not Flow `main`: the Tools backend is not merged yet, so this pin is
  re-taken on main after the merge.
  - OpenAPI has 892 operations (853 -> 892, none removed), 2,843,788 bytes,
    SHA-256 `330134f7f379dc43c7f15d7dac8a8e142edad8a25b7bef0caf6259b0937bce32`.
    The Tools surface: the toolbox lifecycle (versions, restore, discard-draft,
    archive/unarchive, `GET /toolboxes/{id}`, `/toolboxes/deleted`,
    `/toolboxes/{id}/agents`), `GET /secrets/{id}/used-by`,
    `GET /tools/{id}/used-by`, `toolboxIds` on the agent bodies and rows, and on
    the rows `holds`/`usedBy`/`usedByCount`/`lastUsedAt` (secret) and
    `needsSecret`/`dryRunStale` (tool). The rest of the delta is from Flow main
    and was not in the previous pin: the Flow-App family (`/flow-apps`,
    `/platform/flow-app-*`, main #2488), `GET /data-tables/hidden*` (main #2472)
    and the `conversational` filter of `GET /agents`.
  - Token-route classes have 922 rows, 102,293 bytes, SHA-256
    `09021b4ddccdf15574b6cf4ef34593873ff95dc76d4f266eb4a0b466643fbd09`.
    `src/generated/tokenRouteClasses.ts` and `src/generated/listFilters.ts`
    are regenerated.

- **R7a, 2026-11-17.** The complete OpenAPI and token-route tables come from
  Flow `82580d70d41f33379b8dc690909fba9761e8e718`. Both fixtures match the
  output of that checkout’s canonical exporters byte for byte. The checkout
  was clean before and after capture. The export used an isolated Python
  process, explicit development settings and unreachable database URLs.
  Dotenv was disabled before the application import.
  - OpenAPI has 853 operations, 2,741,466 bytes, SHA-256
    `ebe9c0e0816d725444e352f0b54a4ba187da868518edf05de9449b1764b4bac7`.
    Every `CallableWorkflowItem` carries a required, nullable `ownerAgentId`.
    The callable route, callable row, run caller and workflow list use the
    **Run a workflow** label. The live mutation payloads, including
    `add_step.decisionBranchEdgeId`, come from `get_workflow_authoring_spec`.
  - Token-route classes have 883 rows, 96,765 bytes, SHA-256
    `ff0dc53ad969f15cfbbb3e57372f5bd7a2d39c11b892d0e011e56f1b65d14de8`.

- **Whole R4 capture on Flow `d5d618cd46228a3a13e02b49f2e28ac20e325f60`
  (2026-11-17), not released:** replaces the temporary MCP-main integration pin
  and the earlier selective R4 delta. Both canonical backend exporters ran
  directly through the shared task queue on that clean, frozen Flow checkout;
  HEAD and clean status were checked before and after. Both exports are
  byte-identical to the first whole R4 capture on `2c5bd4f4d` and the
  confirmation on `7f53a8edd`. The final lifecycle, badge and approval-authority
  fixes changed no OpenAPI or token-route contract. The working directory
  was an empty MCP-owned export directory, with no `.env` there or in the Flow
  root/backend. `env -i`, `ENVIRONMENT=development`, explicit dummy database
  and migration URLs at `127.0.0.1:1`, and `python -I -B` kept the export
  independent of ambient configuration. No server startup, database connection
  or tenant call; the exporters only import the app/table and serialize them.
  - `openapi.snapshot.json`: **2,741,105 bytes**, SHA-256
    `1341f55686eef5ba74d0a1ae7355d3bf150df5a4fc9e98dacc7a4e0e92b05364`.
    **849 -> 853 operations**, none removed. R4 adds
    `GET /knowledge/oversight/waiting` and `GET /library/summary`, `view` on
    both approval lists, request `origin`, `requestedByName`, `canDecide`,
    `canReject` and `version`, and run-row `ownerAgentId`/`currentStepName`.
    `canDecide` describes approval authority, `canReject` rejection authority;
    neither replaces the separate pending-status check. `NavigationItemResponse`
    also gains `overview`. The pending count stays personal; no `allPending`.
    From Flow main: database archive/unarchive routes, `archived` on its list,
    a restore `name` body, `archivedAt` replacing `status` in its row, and
    `status` removed from create/update bodies.
  - `token-route-classes.snapshot.json`: **96,765 bytes**, SHA-256
    `ff0dc53ad969f15cfbbb3e57372f5bd7a2d39c11b892d0e011e56f1b65d14de8`.
    **879 -> 883 rows** from the main pin (881 after the R4/main merge): the
    two R4 reads are `lezen`, the two database archive routes are `dicht`.
    `src/generated/tokenRouteClasses.ts` regenerated.
  - `src/generated/listFilters.ts` regenerated: `archived` on
    `list_table_databases`. Existing R4 approval views and run fields remain.

- **Capture on Flow `main` at `b16da7d0e` (2026-11-16, after the merge of #2458, Levenscyclus R3), not released; replaces the two entries below:**
  a WHOLE dump with the backend's own `scripts/dump_openapi.py` and
  `scripts/dump_token_route_classes.py`, run read-only on the checkout of that
  commit (`git status` empty under `backend/`; the checkout was read, nothing
  was written to it). Safety: `env -i` with only PATH/HOME/TMPDIR,
  `ENVIRONMENT=development` (an unset `ENVIRONMENT` counts as deployed and
  the settings then refuse the in-repo JWT default; the dev-only routes are
  pruned by the script itself),
  a database URL at a closed port, dotenv off
  (`Settings.model_config["env_file"] = None`), `python -B -I`, `src` verified
  to load from the checkout. No server, database or tenant.
  - `openapi.snapshot.json`: **2,727,230 bytes**, SHA-256
    `b211df1b80b9d007c24b3b6136645272608ea10f95d3fb201f43fdc5a5d4628b`.
    **849 operations.** Against the snapshot of the Levenscyclus capture on
    `6ddef5eac` (826): 23 added, none removed, one changed
    (`GET /data-tables` gained `databaseId`). Against the snapshot on `main`
    before this one, `783becc90` (791): 58 added, none removed, 24 changed.
    - From Levenscyclus R3 (35 added): `POST /{kind}/{entity_id}/archive` and
      `/unarchive` on fifteen kinds (30), `GET /trash`, `GET /trash/summary`,
      `DELETE /trash/{kind}/{item_id}`, `GET` and `PATCH
      /platform/trash-retention`. Changed: `archived` on fifteen list routes, an
      optional `RestoreEntityRequest` body (`name`) on nine restore routes;
      `status` left the update bodies of ten kinds and the list rows of those
      ten and of workflow.
    - From the Database entity (R0b, axonity-flow#2444, 20 added): `POST|GET
      /table-databases`, `/table-databases/{database_id}` with its versions,
      publication, restore and discard routes, and `GET /model/gaps` and
      `GET /model/overview`; `DataTableResponse` and `UpdateDataTableRequest` gained
      `databaseId`, `role` and `clearDatabase`; `CreateApprovalRequest.entityType`
      gained `table_database`. These are not Levenscyclus: see the PR text.
    - From the module Mail and the settings of #1826 (no new operation):
      `HttpSettingField` gained `group`, `humanOnly` and `choiceLabels`,
      `HttpSettingValueField` `choiceLabels`, `ModuleResponse`
      `retiredSecretKeys`, and `settingUsages` is carried by the answers of
      workflow rename/delete and secret rename/delete.
    - Also from Flow `main`: `POST /triggers` (the header form of the webhook door;
      `POST /triggers/{token}` stays as the legacy form), `GET /me/mcp-access`, `GET
      /oauth/requests/{request_handle}` and `POST
      /oauth/requests/{request_handle}/decision`; the last three and the two
      webhook forms are excluded in `test/denyList.ts` with the backend table's
      own reasons.
  - `token-route-classes.snapshot.json`: **96,287 bytes**, SHA-256
    `d0d4fbdf927136b53b632fe8d74d7f1ca0271868709dc01d4175c394a0721baf`;
    `src/generated/tokenRouteClasses.ts` regenerated from it. **879 rows**
    (821 before; 856 on the Levenscyclus capture).
  - `src/generated/listFilters.ts` regenerated: `databaseId` on `list_data_tables`.
    `node scripts/check-contract-drift.mjs --fresh <this dump>` answers
    "matches axonity-flow. 849 operations".

- **Levenscyclus R3 capture on backend `6ddef5eac` (2026-11-15), not released; replaced by the entry above:**
  a WHOLE dump with the backend's own `scripts/dump_openapi.py` and
  `scripts/dump_token_route_classes.py`, run read-only on a `git archive` of the
  CLEAN commit `6ddef5eacb4fe939b40b3949c612f4c02a197f67` (Flow
  `af-levenscyclus`, `git status` empty), using that worktree's venv. Safety:
  `env -i` with only PATH/HOME/TMPDIR and a database URL at a closed port,
  dotenv off (`Settings.model_config["env_file"] = None`), `python -B -I`, `src`
  verified to load from the archive. No server, database or tenant.
  - `openapi.snapshot.json`: **2,663,735 bytes**, SHA-256
    `7c933b014ab830a82a88a0dc3c09279cf4f1a38f67e743bcaac0cbe72d8814ad`.
    Against the snapshot on `main` (`6fd5753`): 788 -> 826 operations, 38 added,
    none removed, 24 with a different contract. Added: `POST
    /{kind}/{entity_id}/archive` and `/unarchive` on fifteen kinds (30), `GET
    /trash`, `GET /trash/summary`, `DELETE /trash/{kind}/{item_id}`, `GET` and
    `PATCH /platform/trash-retention`, and three that arrived from Flow `main`
    and not from Levenscyclus (`GET /me/mcp-access`, `GET
    /oauth/requests/{request_handle}`, `POST
    /oauth/requests/{request_handle}/decision`). Changed: `archived` on fifteen
    list routes, an optional `RestoreEntityRequest` body (`name`) on nine
    restore routes; `status` left the update bodies of ten kinds (the create
    bodies of six of them) and the list rows of those ten and of workflow.
  - `token-route-classes.snapshot.json`: **93,812 bytes**, SHA-256
    `252aaaa6e22537019de29c677fd4936872fe9dbb610c9e8e60f5e0ea7c6827bd`;
    `src/generated/tokenRouteClasses.ts` regenerated from it. 856 rows (812
    before). Archive and unarchive are `dicht` ("a delete by another name,
    without an approval step"), `GET /trash` and `GET /trash/summary` are
    `lezen`, `DELETE /trash/...` and both platform retention routes are `dicht`.
  - `src/generated/listFilters.ts` regenerated: `archived` on fifteen lists, and
    `status` left `list_data_tables`. `node scripts/check-contract-drift.mjs
    --fresh <this dump>` answers "matches axonity-flow. 826 operations".

- **R3 capture on backend `783becc90` (2026-11-15), not released; replaced by the entry above:** a WHOLE dump
  with the backend's own `scripts/dump_openapi.py` and
  `scripts/dump_token_route_classes.py`, run read-only on a `git archive` of the
  clean commit `783becc9055c0124ab9b37034deb116fd8a028ce` (Flow
  `feat/1826-r3`), with a venv of that same branch. Safety as for the R1
  capture below: `env -i`, dotenv off, a database URL at a closed port,
  `python -B -I`, `src` verified to load from the archive. No server, database
  or tenant. Replaces the R1 capture.
  - `openapi.snapshot.json`: **2,589,605 bytes**, SHA-256
    `1ddbe1a92754550c3f069d382061f2c70fcee97c5f02cc39a4c3572d5a21710c`.
    788 -> 791 operations, none removed, none of the 788 changed.
    From R3 of #1826: `ModuleResponse.source` is `core|platform` (default
    `platform`, was `legacy|platform`), `ModuleResponse.toolTypes: string[]`,
    `ModuleResponse.settingsPath`, `NavigationItem` became
    `NavigationItemResponse` (+ `section`, `order`; new
    `NavigationSectionResponse`), and `src__schemas__knowledge__TreeNode` is now
    `src__modules__cortex__schemas__knowledge__TreeNode`.
    From Flow `main` (team mcp-token, not R3): three operations
    (`GET /me/mcp-access`, `GET /oauth/requests/{request_handle}`,
    `POST /oauth/requests/{request_handle}/decision`) with their schemas, and
    `effectiveReads` / `readsReduced` on `CreatePersonalTokenResponse` and
    `PersonalTokenItem`. The three operations are excluded in `test/denyList.ts`
    with the backend table's own reasons; no tool covers them.
  - `token-route-classes.snapshot.json`: **88,331 bytes**, SHA-256
    `690f43462b29d127fe1d9d4af381c7e0ecef702a4b446864f0af70891e1591dd`;
    `src/generated/tokenRouteClasses.ts` regenerated from it. 821 rows (+9, all
    `dicht`, all from Flow `main`): the three operations above, four
    `/.well-known/*`, `GET /oauth/authorize` and `POST /oauth/token`.
  - `src/generated/listFilters.ts` regenerates unchanged.

- **R1 capture on backend `2f75397eb` (2026-11-14), not released; replaces the
  two R1 entries below:** a WHOLE dump with the backend's own
  `scripts/dump_openapi.py` and `scripts/dump_token_route_classes.py`, run
  read-only on a `git archive` of the CLEAN commit
  `2f75397eb454c238a502427cc92b32105b655c70` (Flow `feat/1826-insights-module`,
  B84 included), using that worktree's venv. Safety: `env -i` with only
  PATH/HOME/TMPDIR, dotenv off (`Settings.model_config["env_file"] = None`), a
  database URL at a closed port (importing the app opens no connection),
  `python -B -I`, `src` verified to load from the archive. No server, database
  or tenant. Re-dumped the same way on the clean final backend commit
  `9de1a8dcfb8d9dc4d28605f4b26b6938e1f3111d` (config import, S1): both files
  byte-identical, so the hashes below hold for it too. A later backend commit that
  touches the contract needs a re-record.
  - `openapi.snapshot.json`: **2,576,597 bytes**, SHA-256
    `fe53632e48730a16e87c21d96e27e29331d2acf4960ac783f35765b816668c74`
    (byte-identical to the dump of `5d2906b`: B84 changed no route or schema).
    Against the snapshot on `main` (`68ef764b9`): 772 -> 788 operations, 16 added,
    none removed, 6 with a different contract. Added: the eight module-settings
    operations (`GET/PATCH /modules/{module_id}/settings`, `.../settings/schema`,
    `.../settings/resolved`, `/me/settings/{module_id}` GET and PATCH, the two
    platform settings routes), `PUT /platform/modules/{module_id}/emergency-stop`,
    and seven token routes that arrived from Flow `main`, not from R1
    (`/me/tokens` x5, `POST /service-tokens/dismiss-expired`,
    `POST /service-tokens/{token_id}/dismiss`). No filtering, no exclusions
    of module endpoints. The five `/me/tokens` operations are in `test/denyList.ts`
    ("a token never manages tokens", the backend's own table).
  - `token-route-classes.snapshot.json`: **87,031 bytes**, SHA-256
    `e182a823024380740ee6e34239dd5f10f1d034d9de295491438713ec51657668`;
    `src/generated/tokenRouteClasses.ts` regenerated from it. 812 rows.
    B84: `PATCH /api/v1/modules/{module_id}/settings` is `actie_beheerder` (a
    personal token needs "Run actions" and a live administrator role); the role,
    personal and installation settings routes stay `dicht`. The reasons of six
    unrelated administration-settings routes read "administration settings"
    again (they had inherited the module-settings comment).
  - `src/generated/listFilters.ts` regenerates unchanged.

- **R1 refresh after B33/B44 (2026-11-12), not released:** canonical backend
  `scripts/dump_openapi.py` output, copied byte-for-byte. Settings disable dotenv
  before app imports; no server or database connection is needed. The backend's
  documented exporter excludes its development-only routers; MCP applies no
  additional path or schema filtering.
  Source: `team/bewijs/r1-mcp/openapi-after-b33.json`, **2,556,273 bytes**,
  SHA-256 `afcaec02d0f591bdfe4ffdb2d99f81178645936e35a917dad0f52d4de9cf9fbe`.
  Flow worktree `feat/1826-insights-module`, HEAD `753add54f6172ffe3237f6da4b2c758566340470`
  with uncommitted R1 work. Compared with the earlier R1 capture below: no
  operation added or removed; three settings PATCH operations gain the optional
  UI interface header, and conversation query parameters are reordered with the
  same names. Schema changes include module-owned component names, conversation
  composition, settings plan outcomes and configuration transport. This remains
  an intermediate capture: the final R1 source must be checked before release.
  Validation on this capture:105 tests across modules/conformance/exclusions/
  completeness passed; fresh contract drift reports780 identical operations;
  regenerated list-filter source is byte-identical. This is not release approval.


- **R1 module preparation (2026-11-12), not released:** the WHOLE real app
  OpenAPI export supplied by the Flow R1 coordinator was copied byte-for-byte;
  no paths or schemas were synthesized or filtered. Source file:
  `team/bewijs/r1-flow/openapi-r1-current.json` in the modules-1826 team records.
  Captured size: **2,551,764 bytes**; SHA-256:
  `3ee54670a8afc41f2f47d9b935798cd285d86f65a922909209a6ed943d93c6c0`.
  The immutable evidence copy is
  `team/bewijs/r1-mcp/openapi-r1-3ee54670a8afc41f2f47d9b935798cd285d86f65a922909209a6ed943d93c6c0.json`.
  Flow working tree: `feat/1826-insights-module`, HEAD
  `620d00e52dadddb874c86b0987131195c9fe5746` **with uncommitted R1 changes**;
  this is not a clean-commit export claim. The coordinator ran the app exporter;
  this MCP step did not rerun it or start a server.
  - 771 → 780 operations: 9 added (8 settings operations and the installation
    emergency-stop write), none removed; `GET /api/v1/modules` and `GET /api/v1/runs/todo`
    contracts changed.
  - The workspace module list now returns `Page_ModuleResponse_`; metadata
    includes `ownEnabled`, `emergencyStopped`, canonical settings and shell slots.
  - Validation against this exact capture is pending resource-gate release:
    conformance, exclusions, completeness, generated-filter freshness and
    `check-contract-drift.mjs --fresh`. A static JSON comparison is not a test pass.


- **Refresh from `main` at `68ef764b9`, replacing the entry below:** a WHOLE
  dump with `dump_openapi.py` (`build_openapi()` + `serialize()`) from a
  clean, read-only worktree of axonity-flow `main` at `68ef764b9`. 767 → 771
  operations: 4 added, none removed, 4 with a different contract; 7 component
  schemas added, none removed, 4 changed.
  - Added: `GET /agents/{agent_id}/runs` and
    `GET /workflows/{workflow_id}/ownership-preview` (axonity-flow#2363),
    `GET /agents/{agent_id}/publish-overview` and
    `POST /agents/{agent_id}/publish-release` (#2382), with the schemas
    `AgentPublishOverview`, `AgentPublishPart`, `AgentPublishReleaseRequest`,
    `AgentPublishReleaseResponse`, `PendingWorkflowResponse` and
    `WorkflowOwnershipPreview`, and `KnowledgeChangeItem` (#2385). The three reads are
    in `OPEN_FOR_DECISION_79` (`test/completeness.test.ts`). `publish-release`
    publishes, so `test/denyList.ts` forbids it. `test/exclusions.test.ts`
    now holds every write of the snapshot whose name says it publishes to the
    deny list, spelled any way: each path segment (with any `{parameter}`
    cut out) and operationId lowercased to letters only; a segment is caught
    when it contains `publish` or `release` or is `golive`, an operationId
    when it contains any of the three. A synonym such as `deploy` is not
    caught; the deny list's own rules hold those. The three that only ASK for an approval are named with their
    reason in `NOT_PUBLISHING`.
  - Changed: `POST /publish-approvals/release` and
    `GET /publish-approvals/release/{release_id}` say they answer with the
    caller's clearance (#2386); `request_publish_release` and
    `get_publish_release` say so too, held in `test/driftContract.test.ts`.
    `GET` and `PUT /screen-state/{screen}`: `screen` becomes the enum
    `agent-detail | agents` (#2363).
  - Changed schemas: `ReleaseMemberItem` gains `alsoUsedBy`, `archived`,
    `draftVersion`, `liveVersion` (#2382) and `knowledgeChanges` (#2385);
    `AgentListItem` gains `draftMajorVersion` and `AgentActivityResponse`
    gains `pendingOwned` and `pendingLeaving` (both #2363); `FindingItem` gains
    `analysis` (#2374).
  - `GET /agents/{agent_id}/runs` takes a `workflow_id` filter, so the
    derivation of "the three agent read-backs" in `test/countsTruth.test.ts`
    now also asks that the rows carry `linkSource`.
  `entity-contracts.tool-conditional_trigger.json` was re-recorded from the
  same `main`: the builtin validators gain six (#2374), and `contractVersion`
  of `tool` and `rulesVersion` move with them. `src/generated/listFilters.ts`
  regenerates unchanged. `check-contract-drift.mjs --fresh` exits 0. Same
  safety as the #106 entry (`env -i`, audit hook, `env_file = None`, `src`
  loaded from the worktree). No client name is in the snapshot.

- **Refresh after axonity-flow#2356, replaced by the entry above:** a WHOLE
  dump with `dump_openapi.py` (`build_openapi()` + `serialize()`) from a
  clean, read-only worktree of axonity-flow `main` at `8fa04373f`, which
  contains #2356 (`301fef22a`) and #2361 (the #2299 change the entry below
  took in from its branch). 767 → 767 operations; no operation's contract
  changed. What moved, all inside component schemas and one route
  description:
  - `UpdateMeasureRequest.status` and `UpdateQueryRequest.status`: a free
    string becomes the enum `active | archived` (and the query's field gains
    a description). So `query` joins the entities whose status can be
    `archived`; the guide's delete section names it, derived in
    `test/countsTruth.test.ts`.
  - `ConceptCreate`, `ConceptItem`, `ConceptLinkItem`, `ConceptLinkWrite`
    and `ConceptUpdate`: `refersTo` now lists every form, `query:` among
    them, where it said "one of four forms".
  - Descriptions that named a client or a stale behaviour, now neutral or
    current: `ReleaseApprovalSummary` ("a client's workspace"),
    `ValidateDocumentResponse` (both validation routes use the catalog) and
    `GET /api/v1/authoring/entity-contracts` (the persona is a field of the
    agent).
  `entity-contracts.tool-conditional_trigger.json` was re-recorded from the
  same `main`; only `rulesVersion` changed. `src/generated/listFilters.ts`
  regenerates unchanged. `check-contract-drift.mjs --fresh` exits 0. Same
  safety as the #106 entry (`env -i`, audit hook, `env_file = None`, `src`
  loaded from the worktree). No client name is left in the snapshot.

- **A file reference carries its stored `sha256` (axonity-flow#2299), replaced by the entry above:** a WHOLE dump with `dump_openapi.py` (`build_openapi()`
  + `serialize()`) from the branch `feat/2299-file-sha256` at `dee25e40a`, not
  merged yet — this snapshot and that PR are merged and rolled out together.
  A dump of the same branch at `3286b387e` (no schema or route changes after
  `dee25e40a`) is byte-identical to this file. A whole dump and not a splice, because nothing else moves: the snapshot it
  replaces is byte-identical to a dump of axonity-flow `main` at `25667eb8d`
  (the branch's merge-base), and the branch's dump differs from that in two
  component schemas and no operation. `RunInputFileResponse` gains `sha256`
  (required; its description says it is the hash stored with the bytes), and
  `ConnectorResponseMapping`'s description names the five-field reference.
  767 → 767 operations; `check-contract-drift.mjs --fresh <the branch's dump>`
  exits 0; `src/generated/listFilters.ts` regenerates unchanged.
  `test/driftContract.test.ts` derives the reference shape the guidance names
  from `RunInputFileResponse.required`. Both dumps came from `git archive`
  copies of the two commits, not from a working checkout. Same safety as the
  #106 entry below (`env -i`, audit hook before any backend import refusing
  `.env*` opens, socket connect/bind, subprocesses and shell calls;
  `env_file = None`; `src` verified to load from the copy).

- **Full refresh after axonity-flow#2176, replacing everything below:** a
  WHOLE dump with `dump_openapi.py` (`build_openapi()` + `serialize()`) from a
  clean, read-only worktree of axonity-flow `main` at `76d04404d` — not a
  splice. It replaces the per-schema and per-operation splices listed below
  (all of their branches are merged on `main`). 754 → 767 operations: 34
  added, 21 removed (the persona routes, gone with #2176), 3 with a different
  contract (`GET /conversations` gains `status`, `createdAfter`,
  `createdBefore`, `q`; `GET /runs` gains `include_platform`;
  `GET /knowledge/search` answers `SearchRunStarted` and drops `as_of`).
  Component schemas against the snapshot on `main`: 45 added, 15 removed, 68
  changed (60 against #106's, which had already updated 8; among them
  `CreateAgentRequest` / `UpdateAgentRequest`, which lose `learningMode`,
  `canOwnProcess`, `episodicMemoryEnabled`, `permissions` and `tags` and gain
  `persona`, `delegation`, `outputSchemaIds` and more). Of the 34 new
  operations, 23 are neither covered nor excluded and are listed in
  `OPEN_FOR_DECISION_79` (`test/completeness.test.ts`); the other 11 fall
  under existing rules. `src/generated/listFilters.ts` was regenerated
  (`filled_by` gains `source`). `npm run check:contract` against `76d04404d`
  exits 0. `entity-contracts.tool-conditional_trigger.json` is the recording
  from the same `main` (see the entry below), unchanged. Same safety as the
  entry below.

- **Secret kind `oauth2_refresh_token` (axonity-flow#2352, issue #2349), replaced by the entry above:** a WHOLE dump with `dump_openapi.py`
  (`build_openapi()` + `serialize()`) from a clean, read-only worktree of
  axonity-flow `main` at `76d04404d` (contains #2352, merged as `0fc1903cd`),
  spliced in PER SCHEMA: `ConnectorAuthConfig`, `CreateSecretRequest`,
  `CreateSecretResponse`, `GetSecretResponse`, `RevealSecretResponse`,
  `SecretListItem`, `UpdateSecretRequest` and `UpdateSecretResponse`. In each
  the only difference is `oauth2_refresh_token` appended to the secret-kind
  enum (`type` / `authType`). No operation changed for #2352.
  `entity-contracts.tool-conditional_trigger.json` was re-recorded whole from
  the route on the same `main` (`?kinds=tool,conditional_trigger`, through the
  ASGI app, auth dependency overridden; serialized with sorted keys like the
  file it replaces). Besides the new kind under a connector's `authConfig`,
  the recording carries what `main` serves today: `persona` is no longer a
  kind, three tool publish rules are enforced at `readiness` instead of
  `publish` plus a new `no_draft` rule, the executor variant's commands are
  `web_navigate`/`web_snapshot` (were `web_open`/`web_read_text`/`web_close`),
  and four more builtin validators are allowed.
  `test/driftContract.test.ts` pins that every secret-kind enum in this file
  is one list (a connector's kinds = the secret kinds plus `none`) and that
  the recording and this file agree on it.
  Left out on purpose, and still reported by `npm run check:contract` against
  `76d04404d`: 34 operations on `main` and not here, 21 `persona` operations
  here and gone from `main` (axonity-flow#2176 made the persona a field of
  the agent), 3 operations with a different contract (`GET /conversations`,
  `GET /knowledge/search`, `GET /runs`), and the other component-schema
  differences. Taking those in removes routes the persona tools still call;
  that is a decision for its own change, not this one.
  Safety: the backend's existing `venv/bin/python -B` under `env -i`, with an
  audit hook installed before any backend import that refuses opens of
  `.env*` paths, socket connect/bind, subprocesses and shell calls;
  `Settings.model_config["env_file"] = None` and `get_settings.cache_clear()`
  before the app is imported; `src` verified to load from the worktree. No
  database, tenant, network, dotenv or credential loading.

- **Completed week periods (#2330), on top of 1c/KPI below:**
  axonity-flow `499bb42353e36d0d089af455fcff9c05bbc2abf3`, from
  `backend/src/schemas/measure_query.py` (`PeriodPreset`) and
  `backend/src/domain/measure_periods.py` (`PERIOD_PRESETS`, `last_full_weeks`).
  Only `last_4_full_weeks`, `last_8_full_weeks`, `last_13_full_weeks` were
  added to the `period` enums of `MeasureQueryItem` and `TopRowsRequest`.
  The two source lists were extracted with Python `ast.parse`/`literal_eval`
  and verified equal, without importing backend code or loading dotenv.
  The presets mean 4, 8 or 13 completed Monday-to-Sunday weeks, ending on
  the Sunday before the current week's Monday (Europe/Brussels).
  The earlier `last_quarter` splice stays: #2330 is a parallel branch,
  not a replacement for #2328/#2329. Ship all three backend changes before
  using this connector's combined period vocabulary. No operation, default,
  request field or other schema changed; `lastFullWeeks` is private to the
  Analyst tool and is not an MCP query parameter.

- **Expected ranges and KPI comparisons, on top of the earlier splices:**
  axonity-flow#1783 release 1c (PR #2328), branch
  `feat/s9-1c-expected-range` at
  `9b7c0de0853b703ce0183fb8902afb217faae9b2`, plus the #2324 branch at
  `3a3c90b3c4e2651329bb689752472719d7266d8b`. These backend changes must
  ship with this connector update. Two real `build_openapi()` dumps, spliced
  **per field**, so unrelated backend arrivals stay outside this change:
  - From 1c: the new `MeasureRangeMethodPayload` schema;
    `MeasureDefinitionPayload.rangeMethod`; `MeasureQueryItem.expected` and
    `.period`; `MeasureQueryResult.expected`, `.series` and `.warnings`
    (including `expectedBasis`, `expectedReason` and scoped
    `power_undefined`); `TopRowsRequest.period` (`last_quarter`).
  - From #2324: `MeasureQueryItem.against`;
    `MeasureQueryResult.against`, `.delta`, `.changeKind`;
    `TopRowsRequest.start` and `.end`. The two dumps have identical period
    schemas. `measure.quantity` and group changes are free response objects,
    not invented typed schemas here.
  - No operation metadata changed for query/rows/formula-spec/validate or
    dashboard authoring. `CreateDashboardRequest`, `UpdateDashboardRequest`
    and `DashboardResponse` were checked against both dumps and are already
    identical: layout remains a free object, whose `periodPicker`,
    `against`, `sparkline` and `showExpected` rules live in the backend's
    `domain/dashboards.py`. No local typed layout or formula vocabulary.
  - Safety: the dumps used the existing backend `venv/bin/python -B`,
    with an audit hook installed **before backend imports** that rejects
    opens of `.env*` paths, socket connect/bind, subprocesses and shell calls.
    The process environment was cleared; `src.config.Settings.model_config`
    had `env_file = None` set and `get_settings.cache_clear()` called before
    importing `scripts.dump_openapi`. Then `serialize(build_openapi())`
    wrote only scratch JSON in this worktree. No database, tenant, network,
    dotenv or credential loading. The first attempt with the older `.venv`
    stopped on a missing `pgvector` import; no dependency was installed.
  Left out: unrelated `appliedFilters`/`comparisonSeries` schema arrivals,
  B1 findings/settings/monitoring, and every other operation/schema diff.

- **What moves a number, and periods to the last full month, on top of the
  above:** axonity-flow#1783 A2 (release 1b, branch `feat/s9-1b-measure-tree`
  at `d023816d9`, not merged yet — this snapshot and that PR are merged and
  rolled out together). Dumped with `dump_openapi.py --stdout` from that
  branch and spliced in PER OPERATION, not a full dump: the four operations
  of `/api/v1/measure-influences` and `GET /api/v1/measures/tree`, with the
  schemas they reach (`MeasureInfluenceWrite`, `MeasureInfluenceItem`,
  `MeasureInfluenceList`, `MeasureTree`, `TreeEdge`, `TreeGap`,
  `src__schemas__measure_influence__TreeNode`) and `OtherMeasure`;
  `MeasureDetail.influencedBy` / `.influences`; and the `period` enum of
  `MeasureQueryItem` and `TopRowsRequest` (`last_3_full_months`,
  `last_12_full_months`, `year_to_last_full_month`). The knowledge
  `TreeNode` keeps its name here: the branch's dump renames it
  `src__schemas__knowledge__TreeNode` only because a second `TreeNode`
  appeared, and nothing else of the knowledge routes changed. Left out on
  purpose: everything else that differs from `main` already and is not
  this change's.
- **A status is a measure and its limits, on top of the above:**
  axonity-flow#1783 A1a (PR axonity-flow#2297, branch
  `feat/s9-1a-status-limits` at `0814e7c04`, not merged yet — this snapshot
  and that PR are merged and rolled out together). Dumped with
  `dump_openapi.py --stdout` from that branch and spliced in PER SCHEMA, not a
  full dump: `MeasureDefinitionPayload` (`limits`; `target` and `watchMargin`
  kept only as refused with `legacy_field`), the new `MeasureLimitPayload`,
  `MeasureQueryItem` (`statusMeasure`) and `MeasureQueryResult` (`status`
  described, `statusFrom`). No route added or removed. Left out on purpose:
  `MeasureDesignResponse.measures`, which differs from `main` already and is
  not this change's.
- **Full refresh after axonity-flow#2104, replacing everything below:** a
  WHOLE dump with `dump_openapi.py` from a clean, read-only worktree of
  axonity-flow `main` at `c9f77464` (#2103 merged as #2104). 749 → 749
  operations: no route added or removed. `GET /api/v1/authoring/entity-contracts`
  and its `EntityContractsResponse` now come from `main`, identical to the
  branch dump they replace. What moved: `ConditionalTriggerIn` and
  `ConditionalTriggerUpdate`, whose `checkKind`/`checkConfig` now carry
  `x-refused` with where the value is authored instead (the workflow's trigger
  element, effective at publish). No new undecided operation, so
  `OPEN_FOR_DECISION_79` is unchanged. `entity-contracts.tool-conditional_trigger.json`
  was re-recorded from the route on `main` (`?kinds=tool,conditional_trigger`,
  through the ASGI app) and is byte-identical to the one it replaces;
  `test/driftContract.test.ts` replays it.
- **Full refresh (#73, #95), replaced by the entry above:** a WHOLE dump with
  `dump_openapi.py` from a clean checkout of axonity-flow `main` at
  `bbdc657a` — not a splice. 653 → 748 operations, none removed. Brings in,
  among the rest, `ConditionalTriggerIn` with `workflowId` required and the
  check fields documented as refused (axonity-flow `conditional_trigger_service`),
  `ConnectorResponseMapping.type` with `file` and `filename` (#2079), and
  `executor` in `CreateToolRequest.type`. The five routes #73 named were all
  already covered by tools. The 38 operations the refresh brought in that no
  tool covers and no rule excludes are listed in `OPEN_FOR_DECISION_79` in
  `test/completeness.test.ts` — deliberately NOT decided here; that is #79.
- **Queries, concept links and what fills a table, on top of the above:**
  axonity-flow#2010 (S1 queries, #2011; S6 concept links, #2016) and #2013
  (a table's filler), dumped with `dump_openapi.py` from axonity-flow `main`
  at `6dcfd64f` and consumed by axonity-mcp#90, #91, #92 and #93. Spliced in,
  not a full dump, PER OPERATION: every operation under `/api/v1/queries`
  (24), the three of `/api/v1/concept-links`, and `GET /api/v1/data-tables`
  (its new `filled_by` filter) — with the 18 schemas they reach that were not
  here yet (`QueryDetail`, `RhythmPayload`, `ConceptLinkItem` among them).
  Replaced whole, because the filler moved inside them: `CreateDataTableRequest`,
  `UpdateDataTableRequest`, `DataTableResponse`, `DataTableSummary` (no more
  `provenance` / `clearProvenance` / `isDynamic`; `filledBy`,
  `fillingQueryId`, `rhythm`, `clearFillingQuery`, `clearRhythm` instead)
  and `DataTableToolSummary`. 22 of the query operations are COVERED; the
  direct publish/unpublish pair falls under the standing rule. Left out on
  purpose: `PATCH`/`DELETE /api/v1/data-tables/{table_id}/rows/{row_id}`, the
  table editor's by-id road to the same row writes the match-based tools
  already make — #79's to decide, not this work's. After this,
  `npm run check:contract` against `6dcfd64f` lists 95 operations missing
  rather than 117, and no route under `/queries`, `/concept-links` or
  `/data-tables` with a different contract.
- **Applications and executors, on top of the above:** axonity-flow#1901
  (with #1965, #2009 and #2030), dumped with `dump_openapi.py` from
  axonity-flow `main` at `3ee90b58` — the build live on the sandbox — and
  consumed by axonity-mcp#86. Spliced in, not a full dump: every path under
  `/api/v1/applications` and `/api/v1/executors` (34 operations), the 21
  schemas they reference, and `application` (with `query`) in the
  `entityType` enum of `CreateApprovalRequest` and `PublishApprovalItem`.
  29 operations are COVERED; the direct publish/unpublish pair falls under the
  standing rule, and registering, revoking and setting an executor's
  applications from its own side are excluded with reasons in
  `test/denyList.ts`. Takes these out of #79's list.
- **Who may read what, and the knowledge graph, on top of the above:**
  axonity-flow#1918 (PR #1939), dumped with `dump_openapi.py` from
  axonity-flow `main` at `45d726fa` and consumed by axonity-mcp#88 (S1, S2,
  S5). Spliced in, not a full dump, and spliced PER OPERATION: the `GET`s of
  `/api/v1/audiences`, `/api/v1/roles` and `/api/v1/users/{user_id}/roles`,
  and every operation under `/api/v1/knowledge` except the settings
  (`/knowledge/settings`, `/knowledge/source-types*`, `PATCH
  /knowledge/sources/{id}`) — 40 operations, with the 65 schemas they reach
  (`ClearanceSchema` among them). Left out on purpose: the writes of audiences, roles
  and a colleague's roles, and the graph's settings. Those are #88's S3 and
  S4, which wait on a decision about what a token may administer; they arrive
  with that work. Also spliced, PER FIELD: `level` and `audienceIds` on the
  create/update requests of policy, skill, reference doc and data table, and
  `clearance` on the agent schemas and `PatchWorkflowRequest`. Per field
  because those schemas moved for other reasons too on `main` — notably a
  data table no longer takes `provenance` there (`filledBy`,
  `fillingQueryId`, `rhythm` instead), which is a change of its own and not
  taken here. 8 of the knowledge operations are COVERED; the rest are
  excluded with reasons in `test/denyList.ts`. Takes these out of #79's list.
- **Measures as one formula, phases 2 and 3, on top of the above:**
  axonity-flow#1908 (PRs #1940 and #1946), dumped with `dump_openapi.py` from
  axonity-flow `main` at `cf8d0c19` and consumed by axonity-mcp#83. Spliced
  in, not a full dump: no measure or data-table ROUTE changed shape, only the
  schemas behind them — `CalendarPayload` and `ReadFromEntry` (new), and
  `CreateDataTableRequest`, `UpdateDataTableRequest`, `DataTableResponse`,
  `DataTableSummary` (`dateTable`, `calendars`), `TableColumnPayload`
  (`unique`, axonity-flow#1941, taken because it sits in the same request),
  `FormulaLeaf` (`readFrom`, `window`), `MeasureDesignResponse` (the
  calendars), `MeasureDetail` / `MeasureSummary` (`formula`, `dependsOn`,
  `usedBy`, `dashboards`), `MeasureQueryItem` (`explain`, `useDraftChain`)
  and `MeasureQueryResult` (`parts`, `leaves`, `code`, `warnings`). After
  this, `npm run check:contract` against `cf8d0c19` reports no route under
  `/measures` or `/data-tables` with a different contract; what it still
  reports is #79's (applications, executors, config branches, platform
  administration, the two row routes, …) and two routes outside this work
  (`GET /conversations`, `GET /runs/{id}/items`).
- **Measures as one formula, on top of the above:** axonity-flow#1908 phase 1
  (PR #1934), dumped with `dump_openapi.py` from axonity-flow `main` at
  `a723cc38` and consumed by axonity-mcp#83. Spliced in, not a full dump:
  the three operations it adds (`GET /measures/formula-spec`,
  `GET /measures/formula-symbols`, `POST /measures/validate`), the changed
  `POST /measures/{id}/restore`, and the schemas they and the measure writes
  reference (`CreateMeasureRequest`, `UpdateMeasureRequest`,
  `MeasureDefinitionPayload`, `FormulaLeaf`, `FormulaProblem`,
  `ValidateFormulaRequest`, `ValidateFormulaResponse`). All three new
  operations are COVERED. The semantic-model splice below is now on `main`:
  every route under `/measures`, `/data-tables`, `/table-relationships`,
  `/dashboards`, `/concepts` and `/data-sources` matches `a723cc38` except
  the two `/data-tables/{id}/rows/{row_id}` writes, which are among the ~100
  routes still waiting for a decision in axonity-mcp#79 (applications,
  executors, config branches, platform administration, invoices, usage, …).
  **Regenerate in full from `main` when #79 is decided.**
- **Semantic model, on top of the above:** the contract of axonity-flow
  epic #1881 (S1 provenance on the table, S3 concepts, S4 retired
  `semanticKind`, S12 measure as an entity), dumped with `dump_openapi.py`
  from the LOCAL branch `semantic-model` at `5d801700` — not yet on
  axonity-flow `main`. Consumed by axonity-mcp#81. Spliced in, not a full
  dump: every existing path under `/data-sources`, `/data-tables`,
  `/measures`, `/concepts`, `/reference-docs` and `/publish-approvals` was
  replaced by that branch's version, the 24 operations the branch adds over
  `main` were added (`/concepts`, the `/measures` entity family,
  `POST /data-tables/{id}/refresh`), and the five `/data-sources/{id}/syncs`
  operations it removes were removed. 531 → 550 operations; every new one is
  COVERED. **Regenerate from axonity-flow `main` once the branch is merged**,
  and expect only the #79 arrivals as a difference.
- **Added on top of `484c1628`:** the 34 operations of axonity-flow#1849
  (dashboards on your own data) under `/api/v1/data-sources`,
  `/api/v1/table-relationships`, `/api/v1/dashboards` and `/api/v1/measures`,
  with the 36 component schemas they reference, copied verbatim from
  `dump_openapi.py` on axonity-flow `main` at `f61aeb43` and spliced in with
  the dump script's own formatting. Consumed by axonity-mcp#78; every one is
  COVERED. **Only these were taken.** A full dump at `f61aeb43` carries 602
  operations against this file's 497 — the other ~70 arrivals (config
  branches, platform models, invoices, usage, SSO, secret reveal/transfer,
  …) are a decision of their own, cover or exclude, and do not belong in a
  change about warehouses. No operation was removed, and no schema already
  here changed.
- **Added on top of `484c1628`:** `GET /api/v1/authoring/prompt-placement`
  and its `PromptPlacementResponse` (`{markdown, rulesVersion}`), copied
  verbatim from `app.openapi()` of axonity-flow#1829 (not yet on main), so the
  rest of the snapshot keeps its `484c1628` provenance; the entry is written
  with the dump script's own formatting (sorted keys,
  `ensure_ascii=False`, trailing newline) so the next regeneration replaces it
  as an ordinary diff. `axonity_conventions` reads it on every call to append
  this deploy's prompt-placement rules. Until axonity-flow ships it,
  `npm run check:contract` lists it under "gone from axonity-flow" — expected.
- **Added on top of `484c1628`:** `GET /api/v1/authoring/semantic-knowledge`
  and its `AuthoringRulesResponse` (`{markdown, rulesVersion}`), copied
  verbatim from `app.openapi()` of axonity-flow `worktree-dashboards` at
  `9dd8feac` (not yet on main), in the dump script's own formatting, the same
  way as the placement route above. `axonity_semantic_conventions` reads it.
  Until axonity-flow ships it, `npm run check:contract` lists it under "gone
  from axonity-flow" — expected.
- Generated from **axonity-flow `main`** at commit `484c1628` — the validator
  contract reaching the OpenAPI (axonity-flow#1515, on top of #1514's standard
  call), consumed here by axonity-mcp#73. The surface moves **490 → 495
  operations** and no operation was removed. All five arrivals are COVERED;
  none of them touches a boundary `denyList.ts` keeps shut, so there was
  nothing to exclude:
  - `GET /conditional-triggers` — every conditional start in the tenant, where
    the connector could only ask per workflow. Richer rows than the per-workflow
    route: the workflow's name, whether the schedule is paused, and how many
    ticks are waiting. That last number should be one, and more than one means
    the schedule forked (axonity-flow#1278) — a fault that otherwise surfaces
    only as a workflow running three times an interval.
    → `list_tenant_conditional_triggers`.
  - `GET /data-tables/{id}/rows` — the paged, filtered reader. `read_data_table`
    answers with EVERY row, and the reasoning that put paging on
    `list_data_tables` (a library grows by authoring; a tenant's reference data
    has no ceiling) bites harder one level down where the rows are.
    → `list_data_table_rows`.
  - `GET /workflows/{id}/components` — what a workflow is made of, composed over
    two hops: what the document names, and what each agent then actually
    receives. The connector could only ask the REVERSE (`list_workflows_using`).
    The guide's own "Reproducing a setup" told an agent to walk this by hand.
    → `list_workflow_components`, and the guide now starts that step with it.
  - `POST /workflows/{id}/components/duplicate` — give this workflow its own
    copy of a shared component. Not a breach of "recreate, never copy ids":
    that rule is about carrying an id across TENANTS, and this is one tenant
    with the backend rewriting the references.
    → `duplicate_workflow_component`.
  - `POST /company/discard-draft` — company was the twelfth versioned entity and
    the last without one (axonity-flow#1388), so its draft was the only draft in
    the tenant nobody could walk back. → `discard_company_draft`.

  **One guard had to move.** `StepSchema.properties.type` no longer enums the
  nine step types; it is a bare string. That is the backend reaching the same
  conclusion this connector did — the transport is permissive, the spec is the
  authority — but `conformance.test.ts` was reading that enum as the ALPHABET
  for its "the connector states no vocabulary of its own" sweep. An empty
  alphabet matches nothing, so the sweep would have passed on every text
  forever. The `.toBe(9)` tripwire fired exactly as designed, and the step types
  now sit written-out beside the trigger types and rule kinds, with the caveat
  those already carry: a value added on the backend is invisible to the list,
  which can make it miss an accusation but never invent one.
- Previously **`4a6357fc`** — epic
  axonity-flow#1217 (*a table is a library element you design yourself*, PR
  #1231) plus its two follow-ups #1234 (core entity wiring) and #1235 (the
  authoring API), consumed here by axonity-mcp#63. The surface moves
  **444 → 490 operations**, and only half the arrivals are the ones that were
  asked for — a snapshot is a dump, not a selection:
  - **24 `/api/v1/data-tables/**` routes.** The entity family, the eleven
    version routes spelled exactly as an output schema's, three row writes
    (`POST`/`PATCH`/`DELETE .../rows`) and `GET .../tools`. All covered, except
    the two direct-publish routes, which the standing `direct version publish`
    rule already forbade — publishing is a human decision, here as everywhere.
  - **22 that came with them**, from epics that landed in the same span:
    seven `/api/v1/platform/workspaces*` (platform administration), five
    `/api/v1/users*` (member administration and a password-reset link), four
    `/api/v1/auth/*` (outside the tenant API by construction), two
    `/task-queue` stop routes (already covered by the operator-act rule),
    `GET /runs/{id}/outline/items`, and the three
    `/workflows/{id}/reference-docs` link routes from axonity-flow#1061.
    The last four are COVERED — the outline continuation and the doc-link trio
    are the connector's business, and this file used to say the doc link "does
    not exist". The rest are excluded with reasons in `test/denyList.ts`.
  - No operation was removed.
- Previously **`0efc4681`** — epic
  axonity-flow#1027/#1028, *a process owns its own interface*. **No route
  moved**; the surface stays at 444 operations. What changed is inside the
  authoring contract, and it is the kind of change a pass-through connector
  never breaks on:
  - `WorkflowStartContract` gained **`inputs`** — what the PROCESS needs to
    start, declared once and carried by every start. A start's own `parameters`
    are now what it declares ON TOP, and the process-level name wins where the
    two overlap. Older documents still declare on the invocation trigger and
    both are read.
  - The mutation vocabulary gained `set_workflow_inputs` and lost
    `attach_output_schema` / `detach_output_schema`. **Nothing here needed
    changing for that** — the connector states no vocabulary of its own and
    reads it from `GET /workflows/operations` (#8/#32/#44). This is that
    decision paying its way.
- Previously **`77526bff`** — epic axonity-flow#1006 (tools live in toolboxes),
  consumed by axonity-mcp#54. The
  route count moves 437 → 444: seven toolbox routes plus
  `PUT /tools/{id}/toolbox`, and `GET /conversation-attachments/{id}/text` is
  gone (#1000 removed it unused). Also arriving in the same span, not yet
  consumed here: `GET /runs/{id}/outline`, four `/cron-schedules` routes and two
  `/task-queue` release routes.
- The two toolbox routes the #54 issue text does not list are covered anyway,
  because the backend grew them after the issue was written:
  `PUT /toolboxes/{id}/auth` (a shared credential — it gets the connector
  credential guard) and `GET /toolboxes/{id}/dependent-tools` (which tools that
  credential is holding up).
- This supersedes the `ae0923b6` refresh from #53, and carries it: no operation
  had moved there, but four component schemas had (`ChannelReplyRequest` gained
  a required `sender`, and three service-token models changed). None is
  reachable from this connector — `channel-reply` is uncovered and service
  tokens are deny-listed in `test/exclusions.test.ts` — and it was refreshed
  anyway, because the conformance test pins enums to this file and a snapshot
  that is "stale but only in the parts we do not use" is how it goes stale in
  the parts we do.
- The authoring surface itself comes from epic axonity-flow#961 (the nine
  stories consumed by axonity-mcp#45), plus #964 and #978, dumped at `7dcdad92`.
- **#964** is why the catalogue now carries three vocabularies for a value's
  type: `parameterTypes` (a trigger parameter's / constant's `type`),
  `outputKinds` (a step output's / input's `kind` — narrower, *different key*)
  and `schemaFieldKinds` (inside a field's `schema`, which wins where present).
  The first cut of those models gave a trigger parameter a `kind`, which every
  reader ignores; this connector copied it and had to correct it in #47.
- **#978** prunes nine `/_test/*` dev routes that the previous dump wrongly
  included, so the route count moves 446 → 437 with nothing real removed.
- Note what the snapshot still does NOT carry, because it is the reason #45
  exists: `StepSchema.type` enums all nine step types while the validator
  accepts seven, and the trigger types, schedule-rule shapes and three value
  vocabularies live only in the runtime answer of
  `GET /workflows/operations`. The transport schema is permissive; the
  validator is the authority. A conformance check pinned to this file cannot
  see below that line — which is exactly why every tool description and the
  authoring guide read those vocabularies from the server instead.
  (Previously `b564532d`, then `002d1921` — epic #791 (the publish gate tells
  the truth) plus #792/#795: `POST /tools/{id}/dry-run` and
  `POST /publish-approvals/bulk`. Before that `93fda3c4` — PR #780, the backend
  half of epic axonity-flow#764 (stories B1–B8), which changed the authoring
  contract itself: `add_step` accepts a complete step, `add_edge` accepts
  `from`/`to` and honours a caller id, payload models became `extra="forbid"`,
  mutation responses carry `systemAdjustments`, and
  `POST /workflows/{id}/validate` was added alongside `catalogChecked`. Before
  that `0c301308` and `c7fe5421`.)
- Deterministic output (sorted keys, dev/test routes pruned): regenerating on
  the same backend commit produces a byte-identical file.

## Regenerate (after any authoring-surface change on the backend)

```bash
# in a checkout of axonity-flow, on the target commit:
python backend/scripts/dump_openapi.py -o <this-repo>/test/fixtures/openapi.snapshot.json
```

Then run `npm test` here. If the conformance test now fails, the backend
contract moved — reconcile the MCP tools / conventions enums with the new
schema before shipping. See `docs/MCP-AUTHORING-CONTRACT.md` in axonity-flow for
the full contract rationale (story #722, Option 1).

- **Contract refresh to Flow `4e81ea3b9` (PR #2953, R10 error policy per start), 2026-12-07.**
  Regenerated from a clean checkout of Flow `origin/main` with its own
  `scripts/dump_openapi.py` and `deploy_contract_service.compute_contract(app)`
  (`ENVIRONMENT=development`): `openapi.snapshot.json` (969 operations),
  `backend-contract.snapshot.json` (985 mounted routes, contract hash
  `b5e6b4059d1b`) and `routeShapes.ts`. `tokenRouteClasses.ts` and
  `listFilters.ts` came out unchanged. `npm run check:contract` against that
  checkout reports no drift; `backendContractCompatibility.test.ts` hides 0 tools.
