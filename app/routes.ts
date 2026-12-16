import {
  type RouteConfig,
  index,
  layout,
  route,
} from "@react-router/dev/routes";

/**
 * The repository hierarchy is two-level (M5.8): repo pages at /repos/:projectId/..., a team
 * member's pages at /repos/:projectId/agents/:agentName/... Single-agent repos collapse to
 * the repo level. One module serves both levels via a second registration with an explicit
 * id (React Router requires unique ids; params.agentName distinguishes at runtime).
 */
const memberRoute = (tail: string, file: string, id: string) =>
  route(`repos/:projectId/agents/:agentName${tail}`, file, { id });

/**
 * A declared subagent is its own eve agent root (issue #344), so it gets the SAME page modules
 * one level (or more) down: `…/sub/:subPath<tail>`, where `subPath` is the chain of subagent
 * directory names joined by `~` (`researcher~fact-checker`). One registration under the member
 * level and one under the repo level, mirroring `memberRoute`; `sub` is a static segment, so
 * ranking against the dynamic siblings is unambiguous. `params.subPath` distinguishes at runtime,
 * and only the pages a subagent can actually serve are registered — there is no nested
 * deployment or runs tab to click into a dead end.
 */
const subagentRoutes = (tail: string, file: string, id: string) => [
  route(`repos/:projectId/sub/:subPath${tail}`, file, { id: `sub-${id}` }),
  route(`repos/:projectId/agents/:agentName/sub/:subPath${tail}`, file, {
    id: `member-sub-${id}`,
  }),
];

export default [
  // Front of House is home (FOH PRD §2.6): the three-pane operate surface at `/`, with the
  // agent/session panes as children (D14 URLs). Sign-in when unauthenticated.
  layout("routes/foh.tsx", [
    index("routes/foh._index.tsx"),
    // Static "activity" outranks the dynamic :agentId sibling in RR7 route ranking.
    route("t/:projectId/activity", "routes/foh.activity.tsx"),
    route("t/:projectId/:agentId", "routes/foh.agent.tsx", [
      index("routes/foh.agent._index.tsx"),
      route("s/:sessionId", "routes/foh.session.tsx"),
    ]),
    // A ledger gate's approval: the link the team's proxy agent posts (harnesst approvals).
    route("approvals/:id", "routes/approvals.$id.tsx"),
  ]),
  // FOH resource routes: the streaming turn + stop for one repo's sessions, and the global
  // inbox badge/flyout endpoint (D12 polling).
  route("api/foh/inbox", "routes/api.foh.inbox.ts"),
  route("api/approvals/:id", "routes/api.approvals.$id.ts"),
  // Channel park (WS1): a channel-homed agent files its `input.requested` question here. Bearer
  // (HARNESST_TEAM_TOKEN) auth, no browser session — kept above the :projectId routes so the
  // static segment can't be swallowed by them.
  route("api/foh/park", "routes/api.foh.park.ts"),
  // Artifact publish (#290): an agent files an image it produced. Same bearer story as park, and
  // likewise kept above the :projectId routes so the static segment can't be swallowed.
  route("api/foh/artifacts", "routes/api.foh.artifacts.ts"),
  // Team artifacts: a teammate lists and fetches what any agent in the repo published. Same
  // bearer and static-segment placement as the publish route above.
  route("api/foh/team-artifacts", "routes/api.foh.team-artifacts.ts"),
  // Agent-initiated conversations (#288 3c): the baked notify-user tool posts here. Same
  // bearer auth and the same static-segment placement rule as the park route above.
  route("api/foh/notify", "routes/api.foh.notify.ts"),
  route("api/foh/:projectId/stream", "routes/api.foh.stream.ts"),
  route("api/foh/:projectId/stop", "routes/api.foh.stop.ts"),
  route("api/foh/:projectId/read", "routes/api.foh.read.ts"),
  // Archive / undo for one FOH session (#278). Reversible; never destructive.
  route("api/foh/:projectId/archive", "routes/api.foh.archive.ts"),
  // The bytes behind an artifact card (#290) — browser-session auth, out-of-scope is 404. The
  // optional version segment (#292) is what keeps the response honestly `immutable`: an artifact's
  // bytes change when the agent republishes its name, a single version's never do.
  route(
    "api/foh/:projectId/artifact/:artifactId/:versionId?",
    "routes/api.foh.artifact.ts",
  ),
  // An artifact's source text / file listing for the panel's source view — same auth as the raw
  // route, always `text/plain` or JSON. The static `source` segment outranks the raw route's
  // dynamic `:versionId`, and version ids are 12-char nanoids, never the word `source`.
  route(
    "api/foh/:projectId/artifact/:artifactId/source/:versionId?",
    "routes/api.foh.artifact-source.ts",
  ),
  // The bytes behind a file the user attached to a chat message — the conversation's own
  // visibility applies, out-of-scope is 404, content-addressed so immutable.
  route(
    "api/chat/uploads/:projectId/:sessionId/:sha",
    "routes/api.chat.uploads.ts",
  ),
  // Mints a short-lived preview capability for one HTML artifact (#291). POST, because minting is a
  // side effect and this loader-shaped surface is prefetched on hover.
  route(
    "api/foh/:projectId/artifact-preview",
    "routes/api.foh.artifact-preview.ts",
  ),
  // Sandboxed HTML artifact bytes (#291). Its own top-level path, not under /api/foh/, for two
  // reasons: the token authenticates it instead of the browser session (so it does not belong with
  // the cookie-guarded family), and the page's own relative URLs resolve against this prefix — a
  // short, stable one keeps a bundle's `assets/app.css` inside its own artifact. The splat is the
  // bundle-relative path; empty means the entry document.
  route(
    "artifacts/preview/:token/:artifactId/*",
    "routes/artifacts.preview.$token.$artifactId.$.ts",
  ),
  // Public artifact share links (#370): `/a/<token>`, token-only — no id segment, so the URL
  // reveals nothing but the capability itself. Same top-level-path reasoning as the preview above;
  // the splat is the page-bundle member path, empty for the entry document or a single file.
  route("a/:token/*", "routes/a.$token.$.ts"),
  // Marketing surface. The landing lives inside the FOH index route (host split, D11:
  // MARKETING_HOST serves it; every other host serves FOH). Case studies + sitemap +
  // robots stay pathname-routed with per-host behavior in their loaders.
  route("sitemap.xml", "routes/sitemap[.]xml.tsx"),
  route("robots.txt", "routes/robots[.]txt.tsx"),
  // Marketing case studies — index + one page per vertical.
  route("case-studies", "routes/case-studies.tsx"),
  route("case-studies/:slug", "routes/case-studies.$slug.tsx"),
  // Build — every back-of-house page shares one pathless layout whose loader feeds the sidebar
  // (routes/build.tsx). Resource routes are registered outside it: they render nothing.
  layout("routes/build.tsx", [
    // The setup wizard: everything an install still needs (secrets, ledger, publish, GitHub Apps,
    // connections, approvals), derived from current state for one repo.
    route("repos/:projectId/setup", "routes/projects.$projectId.setup.tsx"),
    route("dashboard", "routes/dashboard.tsx"),
    // Usage (issue #418): org → connection / repository → agent → run → model call.
    route("usage", "routes/usage.tsx"),
    route("usage/connections/:connectionId", "routes/usage.connections.$connectionId.tsx"),
    route("usage/repos/:projectId", "routes/usage.repos.$projectId.tsx"),
    route(
      "usage/repos/:projectId/agents/:agentName",
      "routes/usage.repos.$projectId.agents.$agentName.tsx",
    ),
    route(
      "usage/repos/:projectId/runs/:runId",
      "routes/usage.repos.$projectId.runs.$runId.tsx",
    ),
    route(
      "usage/repos/:projectId/runs/:runId/calls/:seq",
      "routes/usage.repos.$projectId.runs.$runId.calls.$seq.tsx",
    ),
    // Org chart and value dashboards (issue #435). Open to every workspace member.
    route("org-chart", "routes/org-chart.tsx"),
    route("org-chart/people/:nodeId", "routes/org-chart.people.$nodeId.tsx"),
    route("org-chart/agents/:agentId", "routes/org-chart.agents.$agentId.tsx", [
      index("routes/org-chart.agents.$agentId.overview.tsx"),
      route("events", "routes/org-chart.agents.$agentId.events.tsx"),
      route("value", "routes/org-chart.agents.$agentId.value.tsx"),
      route("connection", "routes/org-chart.agents.$agentId.connection.tsx"),
    ]),
    // Recruit — the marketplace (PRD §7.8, M6). Browse (index.json) + a template detail page.
    route("marketplace", "routes/marketplace.tsx"),
    route("marketplace/:type/:id", "routes/marketplace.$type.$id.tsx"),
    // Team templates install every roster agent at once — static, so it wins over `:type`.
    route(
      "marketplace/team/:id/install",
      "routes/marketplace.team.$id.install.tsx",
    ),
    route(
      "marketplace/:type/:id/install",
      "routes/marketplace.$type.$id.install.tsx",
    ),
    // Workspace settings — one page, four tabs. The settings module is registered once per tab
    // (like `memberRoute`), so each tab's forms post to their own URL.
    route("settings", "routes/settings.tsx", { id: "settings-general" }),
    route("settings/connections", "routes/settings.tsx", {
      id: "settings-connections",
    }),
    route("settings/audit", "routes/settings.tsx", { id: "settings-audit" }),
    // Shared workspaces (issue #56): the members/invite page, the multi-workspace chooser +
    // switch endpoint, and the shell switcher's data route.
    route("settings/members", "routes/settings.members.tsx"),
    route("org/settings", "routes/shims.org.tsx", { id: "shim-org-settings" }),
    route("org/members", "routes/shims.org.tsx", { id: "shim-org-members" }),
    route("workspaces", "routes/workspaces.tsx"),
    route("connect", "routes/connect.tsx"),
    route(
      "github/installations/callback",
      "routes/github.installations.callback.tsx",
    ),
    // The product noun is REPOSITORY (one connected GitHub repo = a single agent or a team).
    // Param stays :projectId — internal identifiers didn't churn with the URL rename.
    route("repos/:projectId", "routes/projects.$projectId.tsx"),
    memberRoute("", "routes/projects.$projectId.tsx", "member-overview"),
    ...subagentRoutes("", "routes/projects.$projectId.tsx", "overview"),
    route(
      "repos/:projectId/deployment",
      "routes/projects.$projectId.deployments.tsx",
    ),
    memberRoute(
      "/deployment",
      "routes/projects.$projectId.deployments.tsx",
      "member-deployment",
    ),
    route(
      "repos/:projectId/settings",
      "routes/projects.$projectId.settings.tsx",
    ),
    memberRoute(
      "/settings",
      "routes/projects.$projectId.settings.tsx",
      "member-settings",
    ),
    // Value settings (#435) belong to one agent: a member, or the single agent of its repo.
    route(
      "repos/:projectId/settings/value",
      "routes/projects.$projectId.settings.value.tsx",
    ),
    memberRoute(
      "/settings/value",
      "routes/projects.$projectId.settings.value.tsx",
      "member-settings-value",
    ),
    ...subagentRoutes(
      "/settings",
      "routes/projects.$projectId.settings.tsx",
      "settings",
    ),
    // The Playground is gone: talking to an agent happens in Chat (front of house). Old
    // bookmarks land on that agent's Chat page instead of a 404.
    route("repos/:projectId/playground", "routes/legacy.playground.tsx"),
    memberRoute(
      "/playground",
      "routes/legacy.playground.tsx",
      "member-playground",
    ),
    // Archived FOH conversations (#278) — repo-scoped, back-of-house only, and deliberately NOT a
    // section tab: it is reached from the FOH session list's "N archived" link and from one row on
    // the Settings tab. Single registration; there is no member-level twin.
    route(
      "repos/:projectId/sessions/archived",
      "routes/projects.$projectId.sessions.archived.tsx",
    ),
    route("repos/:projectId/runs", "routes/projects.$projectId.runs.tsx"),
    // Published artifacts + public share-link management (#370). Back of house: the only place a
    // background (session-less) publish surfaces, and where links are revoked or rotated.
    route(
      "repos/:projectId/artifacts",
      "routes/projects.$projectId.artifacts.tsx",
    ),
    memberRoute("/runs", "routes/projects.$projectId.runs.tsx", "member-runs"),
    route(
      "repos/:projectId/runs/:runId",
      "routes/projects.$projectId.runs.$runId.tsx",
    ),
    memberRoute(
      "/runs/:runId",
      "routes/projects.$projectId.runs.$runId.tsx",
      "member-run",
    ),
    route(
      "repos/:projectId/assistant",
      "routes/projects.$projectId.assistant.tsx",
    ),
    route(
      "repos/:projectId/assistant/config",
      "routes/projects.$projectId.assistant.config.tsx",
    ),
    // The assistant is project-level now; the old member-level tab 301s to the repo-level page.
    memberRoute(
      "/assistant",
      "routes/shims.member-assistant.tsx",
      "member-assistant",
    ),
    route(
      "repos/:projectId/resources/:category",
      "routes/projects.$projectId.resources.$category.tsx",
    ),
    memberRoute(
      "/resources/:category",
      "routes/projects.$projectId.resources.$category.tsx",
      "member-resources",
    ),
    ...subagentRoutes(
      "/resources/:category",
      "routes/projects.$projectId.resources.$category.tsx",
      "resources",
    ),
    route("repos/:projectId/edit", "routes/projects.$projectId.edit.tsx"),
    memberRoute("/edit", "routes/projects.$projectId.edit.tsx", "member-edit"),
    ...subagentRoutes("/edit", "routes/projects.$projectId.edit.tsx", "edit"),
    route(
      "repos/:projectId/edit/instructions",
      "routes/projects.$projectId.edit.instructions.tsx",
    ),
    memberRoute(
      "/edit/instructions",
      "routes/projects.$projectId.edit.instructions.tsx",
      "member-edit-instructions",
    ),
    ...subagentRoutes(
      "/edit/instructions",
      "routes/projects.$projectId.edit.instructions.tsx",
      "edit-instructions",
    ),
    route(
      "repos/:projectId/edit/schedule",
      "routes/projects.$projectId.edit.schedule.tsx",
    ),
    memberRoute(
      "/edit/schedule",
      "routes/projects.$projectId.edit.schedule.tsx",
      "member-edit-schedule",
    ),
    // The model moved inline onto the overview; the old edit-agent page redirects there.
    route("repos/:projectId/edit/agent", "routes/legacy.edit-agent.tsx"),
    // Pre-M5.8 tab URLs — 301 into the new hierarchy (Changes/Versions → Deployment,
    // Secrets → Settings, ?agent= → /agents/:name).
    route("repos/:projectId/changes", "routes/shims.repo-tabs.tsx", {
      id: "shim-changes",
    }),
    route("repos/:projectId/deployments", "routes/shims.repo-tabs.tsx", {
      id: "shim-deployments",
    }),
    route("repos/:projectId/secrets", "routes/shims.repo-tabs.tsx", {
      id: "shim-secrets",
    }),
    // The Publish control + panel (AppShell header, issue #225): GET returns the project's
    // publish state (saved changes, live version, running/failed pipeline) — or one file's diff
    // via `?diff=`. POST intents: publish, publish-head, discard, discard-all.
    route("repos/:projectId/publish", "routes/api.publish.tsx"),
    // Workspace task-progress indicator (issue #142): running + recent terminal publish tasks
    // for this project. GET polls the list; POST intent=dismiss clears a terminal row.
    route("repos/:projectId/tasks", "routes/api.tasks.tsx"),
    // Per-agent GitHub App Manifest flow (issue #26): submit the manifest to GitHub, then
    // GitHub redirects back to the callback with a single-use code to convert.
    route("github/apps/new", "routes/github.apps.new.tsx"),
    route("github/apps/callback", "routes/github.apps.callback.tsx"),
    route("discord/connect", "routes/discord.connect.tsx"),
    route("discord/callback", "routes/discord.callback.tsx"),
    // Install-time auth-brokered connections (issue #30): harnesst brokers Google OAuth against the
    // operator's shared client. connect signs state + redirects to consent; callback exchanges the
    // code and seals the grant. The grant is injected as env at deploy so eve self-refreshes tokens.
    route("google/connect", "routes/google.connect.tsx"),
    route("google/callback", "routes/google.callback.tsx"),
    // Provider-generic connection broker (issue #163): one connect/callback pair for every
    // registered provider; /google/* stay as aliases for redirect-URI back-compat.
    route(
      "connections/:provider/connect",
      "routes/connections.$provider.connect.tsx",
    ),
    route(
      "connections/:provider/callback",
      "routes/connections.$provider.callback.tsx",
    ),
    // Post-consent resource picker (issue #166): a capability provider whose account spans several
    // provider-side resources (Xero organisations) picks the one this connection targets.
    route(
      "connections/:provider/resource",
      "routes/connections.$provider.resource.tsx",
    ),
    // Legacy URLs from before the repositories rename — 301 into /repos/.
    route("projects/:projectId/*", "routes/legacy.projects.tsx", {
      id: "legacy-projects-splat",
    }),
    route("projects/:projectId", "routes/legacy.projects.tsx", {
      id: "legacy-projects",
    }),
    route(
      "accept-invitation/:invitationId",
      "routes/accept-invitation.$invitationId.tsx",
    ),
  ]),
  // Build-side resource routes (JSON/streams/webhooks) — outside the layout: nothing to render.
  route("api/workspaces", "routes/api.workspaces.tsx"),
  // Assistant streaming turn: the page POSTs here and reads an NDJSON stream of the turn.
  route(
    "api/repos/:projectId/assistant/stream",
    "routes/api.projects.$projectId.assistant.stream.ts",
  ),
  // In-place marketplace install (agent + team pages): catalog listing and per-target installs
  // for the "Add from marketplace" dialog, which links into the wizard with the target chosen.
  route(
    "api/repos/:projectId/marketplace",
    "routes/api.projects.$projectId.marketplace.ts",
  ),
  route("api/github/webhook", "routes/api.github.webhook.tsx"),
  // One-click Discord channel (issue #32): harnesst's shared app. The relay is the app's single
  // Interactions Endpoint URL; connect/callback run the OAuth authorize + guild-command
  // registration; send is the control-plane proxy the discord-send-message tool calls.
  route("api/discord/interactions", "routes/api.discord.interactions.ts"),
  route("api/discord/send", "routes/api.discord.send.ts"),
  // Instance token broker (issue #167): instances of access-token-broker providers (rotating
  // refresh grants) fetch fresh access tokens here with their HARNESST_TEAM_TOKEN.
  route("api/connections/token", "routes/api.connections.token.ts"),
  // Brokered capabilities (issue #166): capability providers' whitelisted operations. Instances
  // POST typed inputs with their HARNESST_TEAM_TOKEN; harnesst validates and executes with the
  // control-plane-held credential — the grant never reaches the container.
  route(
    "api/capabilities/:provider/:operation",
    "routes/api.capabilities.$provider.$operation.ts",
  ),
  route("api/ingest/runs", "routes/api.ingest.runs.tsx"),
  // Agent value events (#435): one agent reports one thing it did, with its own key.
  route("api/events", "routes/api.events.ts"),
  // Pushed run reporting (WS2): every harnesst-built image's baked `agent/hooks/harnesst-runs.ts`
  // POSTs each turn's events here with the same delegation bearer the team relay uses. Distinct
  // from /api/ingest/runs, which is the BYO-instance path with its own ingest token.
  route("api/agent/runs", "routes/api.agent.runs.ts"),
  // Hosted MCP Streamable HTTP transport. Bearer API keys are verified per stateless request.
  route("api/mcp", "routes/api.mcp.ts"),
  // Teammate delegation relay: a team member's ask-teammate tool POSTs here (Bearer token).
  route("api/team/ask", "routes/api.team.ask.ts"),
  // Shared repo-backed assets: agents CRUD only under assets/ with the same deployment bearer.
  route("api/assets", "routes/api.assets.ts"),
  // Credential deposit (issue #364): the Vercel issuer's provision tool drops a teammate's
  // project-scoped token here with the same deployment bearer; authz is the caller's committed
  // lock carrying the issuer install, and the value goes straight into the sealed secret store.
  route("api/secrets/deposit", "routes/api.secrets.deposit.ts"),
  // Built-in assistant callback API. The assistant instance's baked-in
  // tools + boot entrypoint call GET|POST /api/assistant/<action> with a Bearer assistant token.
  route("api/assistant/:action", "routes/api.assistant.$action.ts"),
  route("api/models", "routes/api.models.tsx"),
  // harnesst model gateway (issue #28): a deployed agent / the assistant set to a codex/<conn>/<slug>
  // model reaches this route (Bearer edng_ token) to run on the org's connected Codex subscription.
  route("api/gateway/v1/chat/completions", "routes/api.gateway.chat.ts"),
  // Runtime model resolution: a deployed agent's generated harnesst-model.ts asks (same Bearer
  // edng_ token) which model the workspace wants it on — per-agent override, else the default.
  route("api/gateway/v1/model-config", "routes/api.gateway.model-config.ts"),
  // Connect an OpenAI Codex subscription via device-code OAuth (Org settings dialog fetcher).
  route("api/connections/codex", "routes/api.connections.codex.ts"),
  // Better Auth's documented React Router resource route. The splat forwards every
  // /api/auth/* request to the single server auth instance.
  route("api/auth/*", "routes/api.auth.$.ts"),
  route("login", "routes/login.tsx"),
  route("signup", "routes/signup.tsx"),
  route("forgot-password", "routes/forgot-password.tsx"),
  route("reset-password", "routes/reset-password.tsx"),
] satisfies RouteConfig;
