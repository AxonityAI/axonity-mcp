/**
 * The connector's authority boundary, as data.
 *
 * One list, read in two places: the client refuses every call that matches it
 * at run time (`AxonityClient.request`), and `exclusions.test.ts` and
 * `completeness.test.ts` check the registered surface against the SAME list —
 * a second copy of a boundary is a second thing to keep in step. Until the
 * list was checked at run time, an id that stepped out of its path segment
 * could reach a forbidden route through an innocent-looking tool.
 *
 * The comments above each rule are the artefact here; the regex is only how the
 * reason gets enforced. `completeness.test.ts` asserts that none is missing.
 */


/**
 * A call is forbidden if it hits a route family the connector must never use.
 * A rule with no `methods` forbids every verb.
 *
 * Note: request_publish_* posts to `/publish-approvals` (creating an approval),
 * which is ALLOWED — only the direct publish/approve/secret-write/etc. routes
 * are not.
 */
export interface Rule {
  label: string;
  path: RegExp;
  /** Verbs this rule forbids. Omitted means all of them. */
  methods?: string[];
}

export const WRITE_METHODS = ["POST", "PUT", "PATCH", "DELETE"];

export const FORBIDDEN: Rule[] = [
  // `GET /measures/dimensions` is new on flow main (#2566), not part of this epic. The
  // existing measures tools do not answer it; the tool follows with its owner.
  { label: "new on main via #2566, tool follows with the owner", path: /^\/api\/v1\/measures\/dimensions$/, methods: ["GET"] },
  // The Flow-App (axonity-flow#1826 A1, main #2488) is an installed application
  // a person reviews and approves at a screen: the backend's own token table
  // closes every one of its routes, reads included, with "of a person at a
  // screen" (`token_route_classes.py`). There is no approved design for an
  // agent to author or switch one, so no tool here would be anything but a
  // refusal. Recorded rather than left to be rediscovered by whoever wonders
  // why the pinned schema has routes the connector does not call.
  { label: "Flow-App (a person at a screen)", path: /\/flow-apps(\/|$)/ },
  // The starter archive (#1826 starter kit): `GET /apps/starter/download/{ticket}` answers
  // a gzip tarball for one person, once, for a few minutes. It is not JSON, a tool result
  // carries text, and an archive pasted into a model's context is no use to it. The agent
  // downloads the link `get_flow_app_starter` returns with its own shell and unpacks it.
  { label: "starter archive (binary, single-use, fetched by the agent's shell)", path: /\/apps\/starter\/download\//, methods: ["GET"] },
  // Opening an app (#1826 A2, main #2495): `GET /apps/{slug}/frame` answers
  // where the shell points the frame of an app, for the person whose session
  // asks. The route's own docstring: "A session only: closed to personal and
  // service tokens (`dicht`), because opening an app is a person at a screen",
  // and the token table says the answer "is read nowhere else".
  { label: "Flow-App frame (a person at a screen)", path: /^\/api\/v1\/apps\/[^/]+\/frame$/ },
  // The dashboard's original app list is also session-only. B153 deliberately
  // adds `/apps/status` for the personal token and is the only MCP discovery
  // path: it shares this list's visibility facts without turning a browser
  // surface into a second token contract.
  { label: "Flow-App dashboard list (session-only)", path: /^\/api\/v1\/apps$/ },
  // These are the Flow-App bridge's private protocol, not a general tenant
  // API. Every call requires both a browser session and X-Flow-App; the bridge
  // derives that app identity from the frame, then limits runs, conversations,
  // rows and settings to grants in that one manifest. A personal MCP token has
  // neither proof, and duplicating the bridge would create a second authority
  // model. The corresponding general MCP tools remain the authoring surface.
  { label: "Flow-App bridge protocol (frame-bound)", path: /\/api\/v1\/app-surface\// },
  // Hidden tables are `require_platform_admin` (main #2472): a workspace does
  // not see them, so neither does a token (token table: "a workspace does not
  // see them, so neither does a token").
  { label: "hidden data tables (platform admin)", path: /\/data-tables\/hidden(\/|$)/ },
  // Module settings R1 (axonity-flow#1826): these exact personal operations
  // use forbid_service_token_for_personal_reads in routes/module_settings.py
  // (personal_settings, patch_personal_settings and resolved_settings).
  // A service token may use the separate workspace settings routes only;
  // neither the module catalogue/schema nor workspace GET/PATCH is excluded.
  {
    label: "personal module settings read/write (human only)",
    path: /^\/api\/v1\/me\/settings\/[^/]+$/,
    methods: ["GET", "PATCH"],
  },
  // Personal resolution uses the same human-only backend dependency. Keep
  // this anchored to GET .../settings/resolved, not the settings route family.
  {
    label: "personal module settings resolution (human only)",
    path: /^\/api\/v1\/modules\/[^/]+\/settings\/resolved$/,
    methods: ["GET"],
  },
  // The founding rule, and the one the whole connector is shaped around:
  // PUBLISHING IS A HUMAN DECISION. Every publish route on the backend carries
  // `forbid_service_token`, so this is not only our boundary — but stating it
  // here is what makes `request_publish_*` legible as the path rather than a
  // limitation. Making a draft live is where an agent's work starts affecting
  // real runs, and somebody accountable says when that happens.
  { label: "direct publish", path: /\/publish$/ },
  // Taking something off the air is as much a person's decision. The ONE exception is the
  // workflow's (axonity-flow#2626): a token's call there is no unpublication but a REQUEST a
  // person approves (202, `action_approvals`), refused while a start of the workflow is on;
  // `archive_workflow` refuses a published workflow, so without it an agent could clean up
  // nothing it published. Every other kind's unpublish stays closed.
  {
    label: "direct unpublish",
    path: /^(?!\/api\/v1\/workflows\/[^/]+\/unpublish$).*\/unpublish$/,
  },
  // The same act under another name: `POST /agents/{id}/publish-release`
  // (axonity-flow#2382) publishes an agent and the parts it needs at once,
  // with no approval row — "a person only", and `forbid_service_token` on the
  // backend. The rule above ends at `/publish`, so it needs its own.
  { label: "publish an agent with its parts", path: /\/publish-release$/ },
  // The same decision from the other side of the queue. An agent that could
  // approve would be approving its OWN request in almost every case, which
  // turns the gateway into a formality — the connector may ASK (POST
  // /publish-approvals, allowed) and never answer.
  {
    label: "approve/reject an approval",
    path: /\/publish-approvals\/[^/]+\/(approve|reject)$/,
  },
  // The same rule for the requests a token only PROPOSES (administration
  // changes, 202 "NOT DONE YET"): the backend closes both decision routes to
  // every token — "a token never approves" — and so does this client.
  {
    label: "approve/reject an admin request",
    path: /\/action-approvals\/[^/]+\/(approve|reject)$/,
  },
  // A RELEASE decision is the same act one level up, and the rule above cannot
  // see it: its `[^/]+` matches ONE segment, while the release route carries
  // two (`/publish-approvals/release/{id}/approve`). Worth its own rule
  // precisely because it is the biggest decision on the surface — approving a
  // release publishes a whole workflow closure at once (axonity-flow#799).
  {
    label: "approve/reject a release",
    path: /\/publish-approvals\/release\/[^/]+\/(approve|reject)$/,
  },
  // The bulk decision routes exist for the human review UI. Requesting in bulk
  // is fine (/publish-approvals/bulk); DECIDING in bulk is not ours to do.
  { label: "bulk approve/reject", path: /\/publish-approvals\/bulk-(approve|reject)$/ },
  { label: "direct version publish", path: /\/versions\/(publish|unpublish)(\/|$)/ },
  // Writing secret material is a human act — the backend refuses it from a
  // service token too (`forbid_service_token_for_secrets`). Reading the
  // catalogue is not: no route there returns a value. See axonity-mcp#39.
  { label: "secret writes", path: /\/secrets(\/|$)/, methods: WRITE_METHODS },
  // A plan waiting on human review. #45 M9(2) asked for a DECISION on the four
  // run-write routes rather than leaving them an omission, and this is the one
  // that lands on the same line as the publish queue: the step exists because a
  // person was asked to look at the agent's plan before it runs. An agent
  // approving it removes the review it was created to get — and it would often
  // be approving its OWN plan. Supplying input a run asked for is a different
  // act, which is why `answer_run_question` and `send_run_message` ARE here.
  { label: "decide a plan approval", path: /\/steps\/[^/]+\/plan-approval$/ },
  // Re-dispatching a stuck run is `require_admin` on the backend, and a service
  // token is deliberately `role="member"` — so this is not a boundary we are
  // choosing, it is one that cannot be crossed. Recorded rather than left to be
  // rediscovered as a 403 by whoever wonders why there is no tool for it.
  { label: "restart a run (admin-only)", path: /\/runs\/[^/]+\/restart$/ },
  // Stopping a SELECTION of runs is `require_admin` for the same reason restart
  // is: changing the workspace's queue is an operator act, and a service token
  // is deliberately `role="member"`. The member path is not missing — it is
  // `cancel_run`, which allows admin-or-creator and is registered.
  { label: "stop runs in bulk (admin-only)", path: /\/runs\/bulk\/stop$/ },
  // The tenant's total run-history footprint, split by retention class.
  // Admin-gated on the backend as operational information rather than something
  // a member needs to do their work, so a tool here would only ever 403.
  { label: "run storage footprint (admin-only)", path: /\/runs\/storage$/ },
  // An inbound reply from an email/WhatsApp adapter. This route deliberately
  // has NO user-session dependency — the adapter presents its own credential
  // plus the reply secret from the outbound message, and the sender identity is
  // matched against the recipient. A connector holding a service token is not
  // the caller this was built for, and `send_run_message` is the tool for
  // supplying a turn from here.
  { label: "inbound channel reply (adapter-authenticated)", path: /\/runs\/[^/]+\/channel-reply$/ },
  // A retired placeholder. The workflow-scope folder was removed by migration
  // `b9c0d1e2f3g4`; the route survives returning an empty list so legacy
  // frontends do not break, and workflow-bound material lives in reference_docs
  // now. A tool that always answers `[]` teaches an agent the wrong thing about
  // where that material is — worse than no tool, the same reasoning that keeps
  // `delete_secret` out (#39).
  { label: "run workflow-memory (retired placeholder)", path: /\/runs\/[^/]+\/workflow-memory$/ },
  { label: "service tokens", path: /\/service-tokens(\/|$)/ },
  // A token never manages tokens: the backend's own route table closes every
  // `/me/tokens` route to a token (`# a token never manages tokens` in
  // `token_route_classes.py`), so a tool here would only be refused. Letting a
  // token mint, list or revoke tokens would also let it widen its own reach.
  { label: "personal tokens (a token never manages tokens)", path: /\/api\/v1\/me\/tokens(\/|$)/ },
  // The same backend group holds `GET /me/mcp-access` — what a person may put
  // on a personal token, which only the screen that mints one reads
  // (`# a token never manages tokens`, same table).
  { label: "personal token eligibility (a token never manages tokens)", path: /\/api\/v1\/me\/mcp-access$/ },
  // OAuth consent for the hosted /mcp (axonity-flow R4): the request and its
  // decision are a person's, with a session. The table's reason is "a token
  // never grants a token: the consent screen is a person's, with a session".
  { label: "OAuth consent (a token never grants a token)", path: /\/api\/v1\/oauth\/requests\/[^/]+(\/decision)?$/ },
  { label: "deployment", path: /\/deployment(\/|$)/ },
  // `/config/secrets` lives behind this rule and stays closed to every verb —
  // it is the deploy-time surface, not the tenant's secret catalogue.
  { label: "config / migration surface", path: /\/config\// },
  { label: "arbitrary connector execution", path: /\/tools\/execute-connector$/ },
  // Wake-tasks are the scheduler's own plumbing: the rows that bring a
  // suspended run back to life. Creating, retiming, dismissing or firing one by
  // hand reaches past the run into the machinery that drives it, and the whole
  // family is `require_admin` while a service token is always role="member".
  // What an agent legitimately wants from here — why is this run parked, what
  // is it waiting for — is `read_run_waiting_on`, which reads the same rows.
  { label: "admin wake-tasks (scheduler plumbing)", path: /\/api\/v1\/admin\// },

  // Mail route topology is the mail subsystem's operational wiring, not a
  // tenant-authored object. It has no counterpart write flow in this connector;
  // reading it would expose implementation paths without helping an author
  // create or inspect an addressable tenant entity.
  { label: "mail route topology (operational wiring)", path: /\/api\/v1\/mail\/routes$/ },
  // A table database's schema is the visual/modelled relationship graph
  // (tables, splits and verification state). The connector's table-database
  // tools deliberately operate on the database document and its versions;
  // inventing a parallel graph reader would make the schema surface an
  // unreviewed second modelling API.
  { label: "table database relationship graph (no MCP modelling API)", path: /\/api\/v1\/table-databases\/[^/]+\/schema$/ },
  // Verifying a relationship changes its persisted verification outcome based
  // on live table data. That is a human data-quality decision: when values are
  // missing the caller must interpret them, and an MCP token must not mark the
  // relationship verified on behalf of that review.
  { label: "verify table relationship (human data-quality decision)", path: /\/api\/v1\/table-relationships\/[^/]+\/verify$/ },

  // ---- axonity-mcp#59 — the last stacks, answered -----------------------

  // Templates are READABLE (`list_templates`, `read_template`) — an agent that
  // can see the tenant's own patterns builds in its idiom instead of inventing
  // one. CREATING a template is admin-only on the backend and a service token
  // is always role="member", so a tool here would only ever 403.
  { label: "create a template (admin-only)", path: /\/api\/v1\/templates$/, methods: ["POST"] },

  // Tenant settings are readable, and the reads are load-bearing: the tier map
  // says what `capabilityTier` actually resolves to, and the concurrency pair
  // explains a run that queued. WRITING them changes how the whole tenant
  // behaves and is an operator's decision, not an author's.
  // The switch that lets a token publish for its person (`token_self_publish`,
  // axonity-flow 393 i) is an administrator's act in the browser, and Flow
  // keeps both routes closed to a token. A token learns whether it is on from
  // the `status` of its own request (`approved`), not by reading its authority.
  {
    label: "the self-publish switch (an administrator in the browser)",
    path: /\/tenant-settings\/token-self-publish$/,
    methods: ["GET", "PUT"],
  },
  // Every other tenant-setting write is an operator's act, never a token's.
  { label: "tenant settings writes (operator act)", path: /\/tenant-settings\//, methods: ["POST", "PUT", "PATCH", "DELETE"] },

  // Export/import of a whole tenant configuration. This is not a gap, it is a
  // different philosophy: `axonity_conventions` tells an agent to RECREATE a
  // setup and never copy an id across tenants, and import is documented as
  // "ids preserved" — the exact opposite. Offering both would make the guide
  // advice nobody follows. A connector that can import a bundle can also
  // replace a tenant in one call, which settles it.
  { label: "tenant config export/import", path: /\/api\/v1\/tenant\/(config|export|import)$/ },

  // Notifications are addressed to a PERSON. Reading someone's notifications is
  // reading their inbox, and marking one read is speaking as them — the same
  // line `answer_run_question` draws around a run a human depends on. What an
  // agent needs from this family (has anything failed? is work piling up?) is
  // answered by list_task_queue and read_queue_overview, which are tenant facts
  // rather than one person's.
  { label: "notifications (addressed to a person)", path: /\/notifications(\/|$)/ },

  // The task queue is READABLE — it is the layer beneath a run, where a failed
  // delivery or a dead-lettered wake-up shows up, and read_run cannot see it.
  // Purging, replaying, dismissing and releasing are operator acts on the
  // workspace's queue: they change what the platform will do next for everyone,
  // and a wrong replay is not undoable. Report, do not act.
  { label: "task-queue writes (operator act)", path: /\/task-queue(\/|$)/, methods: WRITE_METHODS },

  // The Builder chat surface and the file store under it: conversations, their
  // attachments, and the curator-addressable folders. An external agent driving
  // the in-app chat is a different product from one AUTHORING a tenant, and the
  // material an agent actually needs is reachable through typed doors already —
  // session memory per run (list_run_session_memory) and reference_docs for
  // workflow-bound material. `end-conversation` belongs to this stack too: it
  // closes a Builder conversation run.
  //
  // The conversation COLLECTION itself (`GET`/`POST /conversations`) left this
  // rule on 2026-11-03: the same routes open and list a chat about a dashboard
  // with the Dashboard Analyst, and testing that analyst means reading and
  // starting those chats (`list_conversations`, `start_conversation`). Both
  // tools always name a dashboard, which is what makes the backend serve the
  // Analyst and not the Builder team — the Builder chat stays undriven by
  // construction, since a path rule cannot tell the two apart.
  { label: "builder chat files and attachments", path: /\/(conversation-attachments|files|folders)(\/|$)/ },
  { label: "end a builder conversation run", path: /\/runs\/[^/]+\/end-conversation$/ },

  // ---- axonity-mcp#63 — what the refreshed snapshot brought with it -------
  // These arrived beside the table routes (a snapshot is a dump, not a
  // selection) and are decided here rather than left to be re-derived.

  // Platform administration: creating and closing WORKSPACES, and granting
  // Axonity support access into one. Every route is `require_platform_admin` on
  // the backend — an authority ABOVE a workspace admin — while a service token
  // is tenant-scoped and always role="member". This is not a boundary we are
  // choosing; it is one that cannot be crossed, and a tool here would only ever
  // 403. It is also the one family that would let a connector act outside the
  // single tenant its token points at, which `axonity_conventions` states as an
  // invariant.
  { label: "platform / workspace administration", path: /\/api\/v1\/platform\// },

  // Managing the PEOPLE in a workspace — adding one, changing a role, removing
  // one — is `require_admin`, so a member token 403s. `POST
  // /users/{id}/reset-link` is stronger than that: it mints a password-reset
  // URL for somebody else, which is an account-takeover primitive, and no
  // authoring task needs one. The READS stay open and are load-bearing:
  // `list_users` is where an `ownerId` comes from (#39's reasoning, and the
  // reason this rule carries methods at all).
  { label: "user administration (admin-only)", path: /\/api\/v1\/users(\/|$)/, methods: WRITE_METHODS },

  // The Team page roster — role, status and last sign-in per colleague. The
  // roster question an authoring agent actually has ("whose id do I put in
  // `ownerId`?") is answered by `list_users`, which is registered. What this
  // route adds beyond it is information about PEOPLE: who has signed in
  // lately, whose access was removed. That is the line the notifications rule
  // above draws — a fact about a person rather than about the tenant's work —
  // and being readable does not make it an authoring tool.
  { label: "team roster (facts about people)", path: /\/api\/v1\/users\/members$/ },

  // Firing a workflow through a webhook's own token. The token is shown ONCE at
  // create/rotate and is handed straight to a human or an adapter — this
  // connector deliberately never stores one, so a tool that spends one would
  // require it to. `start_workflow_run` is the way to test a workflow from
  // here, and it names the trigger it means.
  // `POST /triggers` is the same door with the secret in the
  // `X-Axonity-Webhook-Token` header (axonity-flow#2379, the form new webhooks
  // get); the backend's table closes it too: "no authentication of its own: a
  // token never reaches the gate".
  { label: "fire a webhook by its token", path: /\/api\/v1\/triggers(\/[^/]+)?$/ },
  // ---- axonity-mcp#86 — executors ----------------------------------------

  // Registering an executor MINTS ITS TOKEN, and the response is the one
  // place that token appears in plaintext. A token is what lets a program on
  // a customer's machine take commands from this workspace; an agent holding
  // one could hand it anywhere. Revoking one cuts a machine off. Both are an
  // administrator's act in Axonity (`require_admin`), and an agent reads the
  // executors (`list_executors`, `read_executor`) without ever touching a
  // token.
  { label: "register or revoke an executor (mints a token)", path: /\/api\/v1\/executors(\/[^/]+\/revoke)?$/, methods: ["POST"] },
  // The link between an application and its executors has two doors, one per
  // side, and each REPLACES the whole set. Two writers of one link replace
  // each other's sets without seeing them. The connector writes it from the
  // application's side only (`set_application_executors`), where an agent
  // designing an application already is; this side stays readable
  // (`read_executor_applications`).
  { label: "set an executor's applications (written from the application side)", path: /\/api\/v1\/executors\/[^/]+\/applications$/, methods: ["PUT"] },

  // ---- axonity-mcp#88 — the knowledge graph (axonity-flow#1918) ----------
  // The READS are covered: search, topics, the tree, one fact, one source,
  // what was archived. What follows is the rest of the Knowledge screen.

  // Maintaining ONE FACT is covered since axonity-flow#2202 (decided 26 Oct
  // 2026): a token acts as the person who made it and maintains what that
  // person maintains — confirm, reject, correct, archive, restore, relabel, give
  // the right version (tools in src/tools/knowledgeGraph.ts). What stays out:
  // erasing personal data (irreversible, an administrator's act on the screen),
  // answering a "which of these two is right" decision, a colleague's own
  // learning round, handing a doubtful case to a colleague, and recording which
  // tips a person was shown — each is a person's act about themselves or about
  // another colleague, not maintenance of a fact.
  {
    label: "knowledge acts of a person (not maintenance of a fact)",
    path: /\/api\/v1\/knowledge\/(nodes\/[^/]+\/erase$|decisions(\/|$)|learning\/|oversight\/cases\/|tips\/shown$)/,
  },

  // The map and the network around a node are SCREENS: a window of
  // coordinates to draw, and a picture of neighbours for a person to click
  // through. An agent asks the same questions through search_knowledge_graph,
  // list_knowledge_tree and list_related_topics, which answer in facts rather
  // than in positions.
  { label: "knowledge map and network (screens)", path: /\/api\/v1\/knowledge\/(map|network\/[^/]+)$/ },

  // The WORK LISTS of the Oversight screen: what waits on a person, doubtful
  // cases, facts about to expire, tips that were shown, and which of those
  // lists are yours. Each holds only what the reader maintains or was handed.
  // Until axonity-flow#2202 a token maintained nothing, so a tool here would
  // have answered an empty list every time. A token now maintains as its
  // person, but a case is handed to a PERSON, never to a token: opening these
  // lists to tokens is its own decision, not taken yet. #88 asked for
  // doubtful and expiring.
  //
  // `oversight/waiting` (agent-first R4, A3) is the BADGE of those lists: one
  // number, "how many cases wait for YOUR decision" — the questions about two
  // facts and the facts waiting for a person of an audience you maintain, and
  // the doubtful cases you hold (its route description says so). It is counted
  // from the same lists and answers for the same reader, so it stays out for
  // the same reason; a count of someone's own work is no more an agent's than
  // the work.
  {
    label: "oversight work lists (a colleague's own) and their badge",
    path: /\/api\/v1\/knowledge\/(attention|oversight\/(doubtful|expiring|tips|scope|waiting))$/,
  },

  // ---- Levenscyclus R3 ----

  // Deleting from the Trash for good (axonity-flow `DELETE /trash/{kind}/{id}`,
  // Levenscyclus R3) is irreversible and `require_admin` — a service token is
  // always role="member", so a tool here would only ever 403 — so it is not
  // offered. Seeing the
  // Trash (`list_trash`, `trash_summary`) and restoring from it
  // (`restore_<entity>`) are tools; this is the one act no recovery follows.
  {
    label: "delete permanently from the Trash (admin-only, irreversible)",
    path: /\/api\/v1\/trash\/[^/]+\/[^/]+$/,
    methods: ["DELETE"],
  },

  // The module LIFECYCLE operations below are deliberately closed in Flow's
  // token table: they operate the Installation screen, rather than a draft an
  // author owns. Choosing whether a module's data survives, the preflight that
  // makes that choice intelligible, and the resulting history each require a
  // person at a screen. (Switching a module ON is not on this list any more:
  // Flow answers a token's `PUT /modules/{id}/enabled` with a request a person
  // approves, and `request_module_enable` is that request.)
  // A person chooses whether installed module data is preserved or deleted.
  {
    label: "choose module deletion (a person at a screen)",
    path: /^\/api\/v1\/modules\/[^/]+\/deletion$/,
    methods: ["POST"],
  },
  // The preflight explains that human choice; it is not a separate data API.
  {
    label: "read module deletion preflight (a person at a screen)",
    path: /^\/api\/v1\/modules\/[^/]+\/deletion-preflight$/,
    methods: ["GET"],
  },
  // Immutable module history belongs to that same human lifecycle screen.
  {
    label: "read module lifecycle versions (a person at a screen)",
    path: /^\/api\/v1\/modules\/[^/]+\/versions$/,
    methods: ["GET"],
  },

  // Data sources stay live MCP-authored objects. Their new history endpoints
  // expose or alter connection-configuration checkpoints, while the existing
  // create/update/test tools keep the deliberate current-state workflow. The
  // connector does not make a second source-versioning surface around secrets.
  {
    label: "data source version history (current source tools only)",
    path: /^\/api\/v1\/data-sources\/[^/]+\/(discard-draft|versions)(\/|$)/,
  },
  // Both graph reads are for inspecting a model on a screen; the authoring
  // tools already name their actual source/table links. Returning a second,
  // untyped relationship graph would make a parallel modelling API.
  {
    label: "data source usage graph (no MCP graph API)",
    path: /^\/api\/v1\/data-sources\/[^/]+\/used-by$/,
    methods: ["GET"],
  },
  // The catalogue is the Insights screen's transient view across the live
  // source and Flow's modelling state. The MCP's typed source/schema tools
  // remain its reviewed modelling contract; exposing this mixed inspection
  // page would add a second, unreviewed discovery surface.
  {
    label: "data source catalogue inspection (no MCP discovery surface)",
    path: /^\/api\/v1\/data-sources\/[^/]+\/catalogue$/,
    methods: ["GET"],
  },
  // A table's reachability graph is likewise a screen-only model inspection.
  {
    label: "data table reach graph (no MCP graph API)",
    path: /^\/api\/v1\/data-tables\/[^/]+\/reaches$/,
    methods: ["GET"],
  },
  // A live-row read executes against the connected source and can expose its
  // current external records. Source limits make it token-permitted, but no
  // reviewed MCP contract governs that runtime data-read surface; persisted
  // table rows remain the connector's deliberate data-table API.
  {
    label: "live source-table rows (no MCP runtime data-read surface)",
    path: /^\/api\/v1\/data-tables\/[^/]+\/live-rows$/,
    methods: ["GET"],
  },
  // Flow #2742 marks JSON row transfer as `dicht`: an explicit interactive
  // administrator action, not a service/personal-token authoring operation.
  {
    label: "JSON row export (human administrator action)",
    path: /^\/api\/v1\/data-tables\/[^/]+\/rows\/export$/,
    methods: ["GET"],
  },
  // Import preview and application share the same human-only backend class.
  {
    label: "JSON row import and preview (human administrator action)",
    path: /^\/api\/v1\/data-tables\/[^/]+\/rows\/import(?:\/preview)?$/,
    methods: ["POST"],
  },
  // Mailbox diagnostics and messages are operational delivery state and human
  // correspondence. Testing a mailbox or deciding a queued mail action is an
  // administrator's screen action, not tenant authoring through this token.
  { label: "mailbox diagnostics and messages (human mail screen)", path: /^\/api\/v1\/mail\/mailboxes(\/|$)/ },
  { label: "mail delivery decisions (human mail screen)", path: /^\/api\/v1\/mail\/messages\/[^/]+\/[^/]+$/ },
  // Concept-relationship rows are the experimental semantic graph's direct
  // table edits. The MCP has no reviewed graph authoring contract for them, so
  // it must not turn an internal row API into an unvalidated modelling tool.
  { label: "concept relationship rows (no MCP graph authoring API)", path: /^\/api\/v1\/concept-relationships(\/|$)/ },
  // This generic object catalogue has no typed object contract. The connector
  // exposes typed tenant entities only; an untyped catch-all would bypass their
  // validation and lifetime rules.
  { label: "generic object catalogue (typed tools only)", path: /^\/api\/v1\/objects$/ },
];

export function forbids(method: string, path: string): boolean {
  return FORBIDDEN.some(
    (rule) => rule.path.test(path) && (rule.methods ?? [method]).includes(method),
  );
}
