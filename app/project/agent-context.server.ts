/**
 * Active-agent resolution for project routes (Teams, PRD §7.9; hierarchy M5.8). Member
 * context is a URL level — `/repos/:id/agents/:name/...` — with its own tab row; repo-level
 * pages have no member segment. Single-agent repos are teams of one: the levels collapse,
 * `active` is simply the only member, and no `/agents/...` path ever appears.
 */
import { data, redirect } from "react-router";
import { stripSingleFetchDetails } from "~/auth/return-to";

import type { Agent, DataStore } from "~/data/ports";
import {
  listAgents,
  syncProjectAgents,
  withPreservedNames,
} from "~/db/queries.server";
import { detectAgentRoots, hasTeamLayout } from "~/eve/parse";
import { fetchAgentSource } from "~/github/repo.server";
import { getRuntime } from "~/seams/index.server";

export interface AgentContext {
  /** The project's full roster, by name. */
  roster: Agent[];
  /** The member the current request operates on. */
  active: Agent | null;
  /** True when the repo uses the `agents/<member>/agent` team layout. */
  isTeam: boolean;
}

/** Member-only routes use this to turn a stale empty-team member URL into a safe repo landing. */
export function requireActiveAgent(
  active: Agent | null,
  projectId: string,
): asserts active is Agent {
  if (!active) throw redirect(`/repos/${projectId}`);
}

/** A repo listing; `truncated` when GitHub left entries out. */
interface RepoTree {
  paths: string[];
  truncated?: boolean;
}

/** The default branch as it is right now, past the cache. Null when it can't be read. */
async function readCurrentTree(
  projectId: string,
  store: DataStore,
): Promise<RepoTree | null> {
  const project = await store.projects.findById(projectId);
  if (!project?.repoInstallationId || !project.repoOwner || !project.repoName) return null;
  try {
    return await fetchAgentSource(project.repoInstallationId, {
      owner: project.repoOwner,
      repo: project.repoName,
    });
  } catch (error) {
    console.warn("[roster] couldn't re-read the repo before removing a member:", error);
    return null;
  }
}

/**
 * Reconcile the stored roster with a repo tree, and return the roster as it then stands (the same
 * array when nothing changed).
 *
 * Removing a member deletes its environments, secrets and recorded events for good, and the tree in
 * hand may be a stale cache entry, an old commit or a truncated listing. So a removal is only acted
 * on once a fresh, complete read of the default branch shows it too.
 */
export async function syncRosterFromTree(
  projectId: string,
  current: { roster: Agent[]; isTeam: boolean },
  tree: RepoTree,
  store: DataStore = getRuntime().data,
  readTree: typeof readCurrentTree = readCurrentTree,
): Promise<Agent[]> {
  const { roster, isTeam } = current;
  const detect = (paths: string[]) => {
    const detected = withPreservedNames(roster, detectAgentRoots(paths));
    return {
      detected,
      allowEmpty: isTeam && hasTeamLayout(paths) && detected.length === 0,
    };
  };

  let { detected, allowEmpty } = detect(tree.paths);
  if (!allowEmpty && detected.length === 0) return roster;

  // Nobody looked missing, so this call removes nobody: not even a member another sync registered
  // from a newer tree since `roster` was read.
  let mayRemove: ReadonlySet<string> = new Set();
  const names = new Set(detected.map((d) => d.name));
  // A pending rename whose new directory landed moves its row in place; that isn't a removal.
  const losesMember = roster.some(
    (a) => !names.has(a.name) && !(a.pendingName && names.has(a.pendingName)),
  );
  if (losesMember) {
    const fresh = await readTree(projectId, store);
    if (!fresh) return roster;
    ({ detected, allowEmpty } = detect(fresh.paths));
    if (!allowEmpty && detected.length === 0) return roster;
    if (!fresh.truncated) mayRemove = new Set(roster.map((a) => a.id));
  }

  const known = new Set(roster.map((a) => `${a.name}:${a.root}`));
  const nothingNew = detected.every((d) => known.has(`${d.name}:${d.root}`));
  if (nothingNew && (mayRemove.size === 0 || detected.length === roster.length)) return roster;

  return syncProjectAgents(projectId, detected, store, undefined, {
    allowEmpty,
    mayRemove,
  });
}

/** Resolve the roster + active member from a member name/id (or a form's `agent` field). */
export async function resolveAgentContext(
  projectId: string,
  agentName: string | null,
  store?: DataStore,
): Promise<AgentContext> {
  const dataStore = store ?? getRuntime().data;
  const [project, roster] = await Promise.all([
    dataStore.projects.findById(projectId),
    listAgents(projectId, dataStore),
  ]);
  if (!project) throw data("Project not found.", { status: 404 });
  const isTeam = project.layout === "team";
  if (roster.length === 0) {
    if (isTeam) return { roster, active: null, isTeam: true };
    throw data("Project has no agents — reconnect the repository.", { status: 500 });
  }
  const active = roster.find((a) => a.name === agentName || a.id === agentName) ?? roster[0];
  return { roster, active, isTeam };
}

/**
 * Resolve context after reconciling the stored roster with the caller's repo tree, so external
 * pushes/webhook misses do not leave harnesst classifying a team-layout repo as a single-agent repo.
 */
export async function resolveSyncedAgentContext(
  projectId: string,
  agentName: string | null,
  paths: string[],
  store?: DataStore,
): Promise<AgentContext> {
  const ctx = await resolveAgentContext(projectId, agentName, store);
  const roster = await syncRosterFromTree(projectId, ctx, { paths }, store);
  return roster === ctx.roster ? ctx : resolveAgentContext(projectId, agentName, store);
}

/** The member selector for a route: the `:agentName` path segment (auto URL-decoded). */
export function agentFromParams(params: { agentName?: string }): string | null {
  return params.agentName ?? null;
}

/**
 * Legacy `?agent=<name>` links (pre-M5.8) 301 into the member path, preserving the tab and
 * any other query params. Call at the top of repo-level loaders; null when nothing to do.
 */
export function agentParamRedirect(
  request: Request,
  projectId: string,
): Response | null {
  const url = new URL(request.url);
  const agent = url.searchParams.get("agent");
  if (!agent) return null;
  stripSingleFetchDetails(url);
  url.searchParams.delete("agent");
  const tab = url.pathname.replace(/^\/repos\/[^/]+\/?/, "");
  return redirect(
    `/repos/${projectId}/agents/${encodeURIComponent(agent)}${tab ? `/${tab}` : ""}${url.search}`,
    301,
  );
}

/** The member name a repo path implies ("agents/<m>/agent/…" → "<m>"), or null. */
export function memberFromPath(path: string): string | null {
  const m = path.match(/^agents\/([^/]+)\//);
  return m ? m[1] : null;
}
