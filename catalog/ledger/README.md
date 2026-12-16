# Ledger team prototype

The ledger application runs in Supabase. Its Marketplace bundle installs the member tools and wake channel plus operator deployment assets. Start with [the account and authentication walkthrough](TEAM-SETUP.md) for the prepared harnesst team. The standalone local Postgres bridge below is only a diagnostic harness; it is not the team’s configured service.

## Run locally

Requires Node 22.18+ (native TypeScript stripping), npm and Docker Compose. From the harnesst checkout:

```sh
npm ci
npm run ledger:up
npm run ledger:dev
```

Open **http://localhost:55430**. The database persists across restarts. `npm run ledger:down` stops its container without deleting data. Ports are dedicated to this prototype: UI 55430, authenticated container API 55431, Postgres 55432. The harnesst application's database is untouched.

The playground runs real authorization, transactions, evidence checks, approval queues, outbox claims and redelivery. **It simulates product code, tests and deployments.** Every manual evidence action labels itself simulated. Simulated inboxes claim wakes and wait for you to act; they do not run an LLM. Outbox retries run every second locally, with the same one-minute minimum backoff and 30-minute claim lease as the hosted adapter.

### Approval testing

The diagnostic UI cannot approve gates. Human decisions are made in HARNESST, which holds the ledger's approvals key, as described in [TEAM-SETUP.md](TEAM-SETUP.md). `npm run ledger:test` verifies SQL behavior, including the approvals API, against disposable databases. It does not claim a live Supabase deployment has passed.

## Real team in harnesst

The catalog now contains **Ledger Intake**, **Ledger Architect**, **Ledger Infra**, **Ledger Implementer**, **Ledger**, and **Cloudflare**. Use this checkout's fixture catalog when testing unreleased templates. Install the four agent templates into a team; intake and architect contain a researcher subagent, intake contains the planner, and implementer contains QA and reviewer subagents. All bundles and skills can also be installed independently using the matrix from PLAN-TEAM.

For inspectable local output, run:

```sh
npm run ledger:team
```

This uses harnesst's actual catalog composer and install planner. Output is under `.local/team/agents/<role>/`, with an `agent/` root, package manifest, lock entries, sandbox add-ons and member `.env` files. It is ignored by git. These are normal eve projects; harnesst supplies notification tools, model configuration and deployment plumbing when installed through its UI. The materialized files alone do not provide Front of House or model credentials.

Credentials are minted once into `.local/actors.json` (mode 0600). Do not commit it. Install these secrets:

| Secret | Local value | Scope |
| --- | --- | --- |
| `LEDGER_URL` | Host processes: `http://localhost:55431`; Docker: `http://host.docker.internal:55431` | Shared |
| `LEDGER_ANON_KEY` | `local` (the local bridge has no Supabase gateway; actor keys still authenticate every RPC) | Shared |
| `LEDGER_ACTOR_KEY` | The corresponding role's `actor_key` | Member |
| `LEDGER_WAKE_TOKEN` | The corresponding role's `wake_token` | Member |

On Linux, add `host.docker.internal:host-gateway` to the agent container's hosts if it is not already provided. Port 55431 exposes **only actor-authenticated RPCs**, not the operator playground. Port 55430 remains bound to loopback with Host/Origin checks. Keep the prototype on a trusted development machine; the local Postgres password is deliberately a development value.

Configure normal model credentials and, for real product work, the GitHub App and scoped Cloudflare credentials through harnesst. Set the ledger project's `repo` and docs to your test product repository. Greet each deployed member once: its first ledger tool call compares `EVE_PUBLIC_ORIGIN` to its stored wake URL and registers the current endpoint. Alternatively use **Connect real agents** in the playground. The delivery worker must be able to reach that URL.

Give each member a 15-minute harnesst schedule: “Read ledger-list-items with mine=true. Inspect unfinished items with no activity in the last hour; resume only work allowed by the ledger.” Schedules are harnesst configuration, not a marketplace template type. The intake, architect, infra and implementer templates already contain the role instructions and ledger grounding.

Real GitHub and Cloudflare calls require your test repository/account credentials. The no-credentials playground does not claim to have run real agents or deployed a product.

## Hosted Supabase

Follow [TEAM-SETUP.md](TEAM-SETUP.md) for migrations, approvals and recovery. Production uses Supabase PostgREST, pg_net and pg_cron. There is no HARNESST ledger route and no hosted dependency on the diagnostic Node bridge.

## GitHub and deployment integration

Copy `examples/ledger.yml` into the **product** repo's `.github/workflows/ledger.yml` and `examples/github-ledger.mjs` into `.github/scripts/ledger.mjs`. Add `LEDGER_URL`, `LEDGER_ANON_KEY`, and the **github system actor's** `LEDGER_ACTOR_KEY` as repository secrets.

The workflow runs only trusted default-branch code with its secrets; it never checks out PR code. Same-repository branches use `ledger/<uuid>-<slug>`: the parent issue branch targets the default branch and each ticket branch targets its parent issue branch. PR events record head/branch/PR artifacts. A merged ticket PR closes the ticket only when its base is the parent issue branch. The workflow never merges. After merge approval HARNESST squash-merges the issue PR with its own GitHub App, passing the approved head SHA to GitHub's merge API; the workflow observes the merge (the PR's closed event, or the scheduled/manual sweep of this repository's `ready-to-merge` items), dispatches `ledger-deploy` and records the confirmed merge. Agents never merge into or push to the default branch: see [TEAM-SETUP.md](TEAM-SETUP.md) for the recommended rulesets and branch protection, which allow only developers and HARNESST's App to push. Your production deploy pipeline must run from the confirmed merge or the `ledger-deploy` dispatch.

The product's preview/production pipeline should create a GitHub Deployment with this payload:

```json
{"ledger_item_id":"ITEM_UUID","head_sha":"ORIGINAL_PR_HEAD_SHA"}
```

On success, set its deployment status `environment_url` to the actual URL. Use environment `production` for production and another name for preview. The original PR head is essential: a squash merge commit has a different SHA. A successful preview attaches a SHA-bound preview URL; production attaches deployment evidence and moves a confirmed merged item to deployed. Stale deployment events are refused. Deployments without ledger payloads are ignored. Failed Actions runs remain visible and can be rerun; the adapter retries optimistic-concurrency conflicts with a fresh read while preserving the original binding.

The infra agent owns provisioning and adapting the product's build/deploy workflow; this generic prototype does not assume one framework or invent a Cloudflare account.

## Contracts and intentional plan corrections

- `triage` and `breakdown` are owned by intake, `design` by the architect. Intake sends non-trivial work to design and trivial work straight to breakdown; breakdown needs at least one ticket and build cannot hand to QA while tickets are open. The only human gate is `merge-approval` on the parent issue.
- `triage` is owned by intake. Workflow `next` is a destination-to-requirements map; returning to build does not require a pass. Workflow structure is checked by SQL, rather than claiming a SQL CHECK runs Zod.
- Each parent issue has one PR from its issue branch; each ticket has its own PR into that branch. A new head SHA on the parent invalidates earlier evidence.
- Human merge approval moves to `ready-to-merge`; HARNESST then merges at the approved head, only GitHub confirms `merged`, and deployment evidence is required for `deployed`.
- A human's change request made in conversation is recorded by intake with `ledger-request-changes`: the same rejection as Reject in HARNESST, with the requester's name and words. Intake cannot approve.
- All item mutations use explicit versions, including artifacts/head updates. Tools never share an implicit version cache across concurrent turns. Head observations older than the current timestamp are harmless no-ops.
- One writer per issue and role. Every agent write carries its eve session id; the ledger accepts it only from the session holding that issue's lease (tickets share their parent's). A free lease goes to the first writing session or the wake channel's claim; a wake for leased work waits and is redelivered when the holder releases at turn end or its lease expires. The channel renews every minute from a process timer, so long silent model work keeps the lease; expiry (10 minutes by default, `lease_ttl_seconds`) only happens when the process stops renewing, or when neither the session nor GitHub activity on the issue (pushes, PRs, merges, credited to the agent owning the issue's stage) has touched the issue for `lease_max_idle_seconds` (3 hours by default): a heartbeat proves the process is alive, not that the turn is getting anywhere, so after that the lease runs out and a waiting wake takes the issue over. Until another session takes over, the old one may continue. A wake session that was taken over gets `LEASE_LOST` and is refused on that issue for good; a chat session only waits for the issue to be free. Leases do **not** stop a session pushing to GitHub; external side effects are still not exactly-once. `ledger-get-item` shows each role's lease on the issue (`leases`), so agents read who is working on it rather than inferring it from earlier events. Its events are the latest 30 with long text cut; `ledger-get-events` reads full payloads and older history. Notification wakes have a separate completion RPC.
- Tickets record `blocked_by` sibling tickets. The implementer works them in dependency order; there is no automatic scheduler.
- In build, intake (the human proxy) replans an issue's tickets with `ledger-replan-tickets` (`replan_tickets`): it creates tickets and edits open tickets' title, spec and `blocked_by` in one transaction with a note, refusing cycles, tickets from other issues and spec changes to tickets that already have code. It wakes nobody; when the implementer blocked for the change, intake resolves the block saying what changed.
- The Cloudflare bundle vendors all fourteen upstream skills with license and commit provenance. Wrangler uses harnesst's credential path. MCP OAuth remains optional and is not added to core.
- Migrations, workflow, local harness and GitHub examples live here; marketplace bundles materialize only agent runtime files.

To update vendored skills, check out the desired `cloudflare/skills` revision and run `node catalog/ledger/vendor-cloudflare.mjs /path/to/checkout`, review changes, bump affected template/bundle versions, and run `npm run catalog:index && npm run catalog:validate`.

## Skill sources

The agents' Skill sections come from https://github.com/mattpocock/skills at commit `c55ee46073ed923f86ce59a5eb3b6d895095d1b7` (MIT). The text is kept as upstream wrote it, except lines about how a skill is invoked (slash commands, the Skill tool, `/setup-matt-pocock-skills`, sub-agents, the tracker). Those lines name the HARNESST mechanism instead: an instructions section, `load_skill`, a named subagent or the ledger.

| Agent | Skills |
| --- | --- |
| Intake | grill-with-docs, grilling, domain-modeling (with CONTEXT-FORMAT and ADR-FORMAT), to-spec |
| Intake planner subagent | to-tickets, without step 4 (nobody approves the breakdown) |
| Architect | the same as intake, plus the `codebase-design` skill template, which is unmodified |
| Implementer | implement, tdd (with tests.md and mocking.md), plus `codebase-design` |
| Implementer reviewer subagent | code-review; its standards and spec leaves are generic and briefed by the reviewer |
