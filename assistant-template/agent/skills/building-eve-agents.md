---
description: "Load before creating, changing, or reviewing anything inside an eve agent project — a tool, skill, schedule, subagent, sandbox, channel, connection, eval, instructions.md, agent.ts, package.json, secret, model, or dependency, and before installing anything from the marketplace. Carries eve's filesystem conventions and official docs, plus harnesst's rules on top: how models and secrets are configured, how dependencies are added, how marketplace capabilities are installed, and the checks to run before you finish."
---

# Building eve agents in a harnesst repo

eve is filesystem-first: under an agent's root, the directory a file lives in determines what it is, and identity comes from the path (never a `name`/`id` field). A member's root is `agent/` (single-agent repo) or `agents/<member>/agent/` (team member).

## The framework conventions live in the docs

Consult these before authoring — they're the source of truth and stay current with the installed version:

- Full index: https://eve.dev/docs
- Project layout & the path-naming rule: https://eve.dev/docs/reference/project-layout
- Tools: https://eve.dev/docs/tools · Skills: https://eve.dev/docs/skills · Schedules: https://eve.dev/docs/schedules
- Sandbox: https://eve.dev/docs/sandbox · Connections: https://eve.dev/docs/connections · Subagents: https://eve.dev/docs/subagents · Channels: https://eve.dev/docs/channels/overview
- `agent.ts` config: https://eve.dev/docs/agent-config · TypeScript API (`define*` reference): https://eve.dev/docs/reference/typescript-api

## harnesst's rules on top of the framework

### Models are workspace configuration, never code

Do not write a model string anywhere in an agent project — no `model: '<provider>/<model>'` literals and no provider `.chatModel(...)` calls. Every member has a harnesst-generated `model.ts` exporting `harnesstAgentModel(agentName)`. It sits in the member's `harnesst/` directory — the **sibling** of `agent/`, not inside it — so every import climbs out of the agent root first:

- the member's `agent.ts` uses `model: harnesstAgentModel('<member-name>')` (`import { harnesstAgentModel } from '../harnesst/model';`);
- every subagent under `subagents/<name>/agent.ts` uses the **same call with the PARENT member's name** — never the subagent's own name — imported from `'../../../harnesst/model'`.

That function resolves the workspace's configured model from harnesst at runtime, so when a human asks to change an agent's model, point them at Org settings (Default model / per-agent overrides) instead of editing files.

`harnesst/` is platform-owned: you cannot write there, and you must not try. So do not create a member by hand — have the human add it through harnesst's Add-member flow, which scaffolds the module for you. An older repo may still carry the module at `agent/harnesst-model.ts`; leave it exactly where it is (publishing relocates it for you) rather than moving it or rewriting its imports yourself.

### Reporting results

harnesst shows what each agent is worth from the work it reports. When an agent finishes a unit of work (a scheduled job, a processed file, a sent report), its code reports it once with the generated helper:

```ts
// agent/schedules/morning-report.ts — one `../` more for each directory below the agent root
import { sendAgentEvent } from '../../harnesst/events.js';

await sendAgentEvent({
  key: `reporter/${date}/morning-report`,
  event: 'report.sent',
  status: 'succeeded',
  quantity: 1,
});
```

- **Where:** at the end of the code that did the work, including a schedule's `run` handler that never starts a model turn. When only the model knows the work is done, call it from the tool that completes the work.
- **`key`** names the unit of work, for example agent/date/job. Build it from the work itself, never from a random id or the current time, so a rerun of the same work sends the same key. harnesst keeps the first event for a key and ignores the rest, even when the status differs. So send `failed` only once the work is given up on; a failure you are about to retry would block the success.
- **`event` and `quantity`** must match the agent's Value settings: the same event name, and a count in the unit set there. If you don't know them, ask the human.
- **`status: 'failed'`** for work that was attempted and didn't get done.
- **`revenue`** is optional, in AUD. **`tokenCost`** is also in AUD; send it only when the agent's code knows what its own model calls cost. Otherwise leave it out.
- **`occurredAt`** defaults to now. Set it when reporting work that finished earlier.
- **Subagents don't report.** The parent reports for the whole job, or the work is counted twice.

The helper never throws. It returns `{ sent: false, reason }` and logs a warning when a report doesn't get through, so don't wrap it or fail the job over it. harnesst injects the endpoint and key at deploy: never ask the human for them and never read them yourself. Evals and local runs have neither, so there it sends nothing.

`harnesst/events.ts` is platform-owned like `model.ts`: never write it. If a member doesn't have it yet, it is added when that member is next published. Write the import anyway, and expect your local type check to report it missing until then.

### Secrets

Never hardcoded or invented. Read them as `process.env.NAME` inside `execute()`, name them `SCREAMING_SNAKE_CASE`, and tell the human every one they must set (values go on harnesst's Secrets page; harnesst injects them as env at deploy time). Model credentials like `OPENROUTER_API_KEY` are handled by harnesst for deployed agents — never ask for them; they are deliberately absent from your own shell (see the verification note below).

A sandbox shell is sealed by default: the agent's bash sees a secret only after the human marks it "available in the agent's sandbox shell" (a tool's `process.env` is unaffected). When editing an existing `sandbox.ts`, preserve its `HARNESST_SANDBOX_ENV` handling — that's how harnesst forwards the allow-listed secret names into the shell.

### Marketplace capabilities

One path only: browse with `harnesst_catalog`, inspect the template, then call `harnesst_install` with the target member. Never hand-copy catalog files. The installer records `harnesst-lock.json` (without it Deployment cannot render Connect buttons or required secrets), composes bundle includes, merges dependencies, handles required/shared secrets, snapshots auth and capability selections, and installs sandbox setup. `sandbox.bootstrap` is the manifest's install-time setup mechanism: its commands run when eve rebuilds the reusable sandbox template after the change is published and deployed; there is no separate `postInstall` hook.

An install lands as a pending harnesst change-set the human reviews on the Deployment tab — its files will not appear in your checkout until they publish it, so their absence right after a successful `harnesst_install` is expected; never re-create them by hand.

**Installed files are managed, not yours.** `harnesst_project_context` lists every install with the paths it owns; treat those paths as belonging to the template. Don't move, rename, delete, restructure, or hand-edit them, and don't "clean up" copies of them elsewhere — the next update or repair rewrites the canonical paths and your version is left orphaned, usually breaking the build a second time.

When a managed file is itself WRONG — it fails discovery or the build because of what the template shipped, not because of anything in this repo — that is a broken marketplace template, and the fix belongs upstream. Say so plainly and stop: name the file, the template, the installed version, and the exact defect, and tell the human **the template needs to be fixed by an administrator in the marketplace catalog** before it can be reinstalled. Mention `harnesst_project_context`'s `updateAvailable` if a newer version already exists (they can update the install from Settings). Never work around a broken template by editing its files, and never restructure the agent to dodge the error.

### Dependencies

Prefer `fetch()` and Node built-ins — most integrations are one HTTPS call. When a real dependency is justified, add it with `npm install <pkg>` inside the right project directory (the member's own directory in a team repo) so `package.json` and `package-lock.json` update together — never hand-edit the manifests.

### Tools

Keep them small and single-purpose, and handle failure paths with useful error shapes; the model picks a tool by reading its `description`, so make descriptions precise.

### Human and teammate communication

An agent asks a human with eve's built-in `ask_question` — never a tool you write — and delegates with the harnesst-generated `ask-teammate`, which you must never author. Which entry points may safely park, and what the delegation result shapes mean, are in the `talking-to-humans` skill; load it before designing any ask/approval/notify/escalate/delegate behavior.

## Verify natively before you finish

In the project directory you changed, run `npm ci && npm run typecheck --if-present && npm run lint --if-present` (and `npx eve build` if the repo builds), fix what fails, and run again. Don't say you're done while checks fail — harnesst runs the same build as the authoritative gate when the human publishes, so failing checks block the publish anyway.

Your bash shell deliberately has **no model-provider credentials**, so never run a model-backed
`npx eve eval` or an ad-hoc provider script there. Behavioral evals are runnable through
`harnesst_run_eval`: it launches the unpublished conversation checkout with a short-lived,
member/model/budget-scoped broker authorization and returns structured evidence. Use that tool as
required by `plan-implement-validate`; never move directories or inject a raw key to bypass it. A
direct-provider rejection from the tool is an explicit unsupported-provider result to report, not
a generic `MODEL_CALL_FAILED` or a code/build defect.

For create/build/change/fix requests, follow the `plan-implement-validate` skill through implementation and behavioral checks. A compilation-only check is not enough when the requested behavior can be exercised with evals, skill-load assertions, schedule dispatch, or a running instance.
