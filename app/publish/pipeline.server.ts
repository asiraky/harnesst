/**
 * The publish pipeline (issue #225) — the ONE way a change goes live.
 *
 * Publish takes every saved draft through check → build → commit → version → deploy as a single
 * `publish` job, recording each step on the workspace task's `steps` (the publish panel renders
 * the full stepper, the header control derives its one-liner from the running step). Nothing
 * broken ever lands: the build runs BEFORE the commit, and a failed build leaves no commit, no
 * release, no deploy, and every draft still saved.
 *
 * One build, not two (§3.2): the build step produces real images under provisional tags
 * (`harnesst/publish-<taskId>:…`). After the commit lands and Releases are cut, the images are
 * promoted to the commit's runtime tags and each touched member's Release gets its `imageRef`,
 * so the queued deploys (`rebuild: false`) skip their own build. Untouched members (the team is
 * the deployment unit — everyone deploys) get a Release with no imageRef and build at deploy
 * time, which docker layer caching keeps cheap.
 *
 * The commit is a compare-and-swap fast-forward onto the default branch (§3.1), anchored on the
 * head sha the build pass captured: an external push anywhere in the build→commit window makes
 * the ref update non-fast-forward, and the pipeline rebuilds against the new head and retries
 * the commit exactly once before failing with a clear message. Nothing unbuilt ever lands.
 *
 * The pipeline itself finishes when every member's deploy is QUEUED (the deploys run on the
 * same worker that is running this publish job, so waiting on them here would deadlock). Each
 * queued deploy substep records
 * its deploymentId; the publish state route re-reads those rows and presents the deploy step as
 * still running/failed until every agent is actually live — the record says what the pipeline
 * did, the presentation says what is true now.
 *
 * Error policy (carried over from the queued-publish runner it replaces): every step failure is
 * the TASK's outcome — fail the task, do not rethrow, let the job complete (`maxAttempts: 1`).
 * Only failures loading the project/task themselves rethrow as genuine queue errors.
 *
 * GitHub/docker/runtime dependencies are injectable so unit tests run with zero I/O.
 */
import type { ArtifactProvenance } from "~/deploy/artifact-provenance.server";
import { discardConversationCheckoutsForProject } from "~/assistant/checkout-sync.server";
import type { DataStore, PipelineStep, Project, WorkspaceTask } from "~/data/ports";
import { ensureReleasesForCommit, queueDeploy } from "~/deploy/controller.server";
import { listTeamEnvNames } from "~/deploy/environments.server";
import {
  promoteProvisionalImage,
  removeProvisionalImages,
} from "~/deploy/eve-image.server";
import {
  findOrphanedDrafts,
  inferBuildRoots,
  normalizeOpenRouterPackageDrafts,
  orphanedDraftsMessage,
  type CheckBuildFn,
  type ListRepoPathsFn,
  type PublishFile,
} from "~/drafts/drafts.server";
import { orgResolverAgentName } from "~/eve/agentModule";
import { detectAgentRoots, hasTeamLayout, TEAM_ROOT } from "~/eve/parse";
import { cleanupSubagentOverrides } from "~/models/agent-model-config.server";
import { syncProjectAgents } from "~/db/queries.server";
import { getAgentSource, invalidateRepoSource, warmAgentSource } from "~/github/cached.server";
import { fetchAgentSource, readAgentFile } from "~/github/repo.server";
import { LOCK_PATH, overlayLock } from "~/marketplace/lock";
import {
  platformFileProblems,
  platformFilesMessage,
  platformPathsUnderCheck,
  recordedPlatformHashes,
} from "~/marketplace/platform";
import {
  commitToDefaultBranch,
  getBranchHead,
  NonFastForwardError,
} from "~/github/write.server";
import { enqueue } from "~/jobs/queue.server";
import { concurrencyFromEnv, mapWithConcurrency } from "~/lib/concurrency";
import { isAssistantConfigPath } from "~/project/guard.server";
import { initialPublishSteps } from "~/publish/publish-panel";
import { getRuntime } from "~/seams/index.server";
import {
  completeTask,
  createTask,
  failTask,
  findRunningTask,
  setTaskJob,
  updateTaskSteps,
} from "~/tasks/tasks.server";

import { MODEL_RESET_TASK_LABEL } from "~/models/reset-progress";
import { draftSnapshotFingerprint } from "~/publish/draft-snapshot";

export interface PublishPayload {
  projectId: string;
  taskId: string;
  resetDraftFingerprint?: string;
  createdBy?: string | null;
  /** The user's one-time environment answer (§2.8 rule 3) — absent unless the panel had to ask. */
  envName?: string | null;
  [key: string]: unknown;
}

/** Injected GitHub/docker/runtime seams (production defaults below); keeps unit tests off I/O. */
export interface PublishPipelineDeps {
  checkBuild: CheckBuildFn;
  listRepoPaths: ListRepoPathsFn;
  normalizeDrafts: typeof normalizeOpenRouterPackageDrafts;
  getBranchHead: typeof getBranchHead;
  commitToDefaultBranch: typeof commitToDefaultBranch;
  fetchAgentSource: typeof fetchAgentSource;
  /** One file's bytes off the branch — the platform-file gate's only read (issue #254). */
  readRepoFile: typeof readAgentFile;
  detectAgentRoots: typeof detectAgentRoots;
  syncProjectAgents: typeof syncProjectAgents;
  invalidateRepoSource: typeof invalidateRepoSource;
  warmAgentSource: typeof warmAgentSource;
  ensureReleasesForCommit: typeof ensureReleasesForCommit;
  queueDeploy: typeof queueDeploy;
  listTeamEnvNames: (projectId: string, store: DataStore) => Promise<string[]>;
  promoteImage: typeof promoteProvisionalImage;
  removeProvisionalImages: typeof removeProvisionalImages;
  discardConversationCheckouts: typeof discardConversationCheckoutsForProject;
  enqueueJob: typeof enqueue;
  /** Post-commit pruning of model overrides whose target the change-set deleted (issue #344). */
  cleanupSubagentOverrides: typeof cleanupSubagentOverrides;
  /**
   * Queues upgrades for the team's installed provisioners (e.g. new ledger migrations). Runs
   * after success and must never fail or delay the publish.
   */
  scheduleUpgrades: (projectId: string) => Promise<unknown>;
  /**
   * Max member builds in flight inside the build step (issue #375). Defaults to
   * HARNESST_PUBLISH_BUILD_CONCURRENCY (2 if unset); 1 restores serial builds.
   */
  buildConcurrency?: number;
}

function defaultDeps(): PublishPipelineDeps {
  return {
    checkBuild: async (req) => {
      const target = getRuntime().deployTarget;
      return target.checkBuild ? target.checkBuild(req) : { ok: true, skipped: true };
    },
    // On any failure, fall back to an empty tree so the orphan check degrades to roster +
    // drafts rather than blocking a publish on a GitHub hiccup.
    listRepoPaths: async ({ installationId, owner, repo }) => {
      try {
        const source = await getAgentSource(installationId, { owner, repo });
        return source.paths;
      } catch {
        return [];
      }
    },
    normalizeDrafts: normalizeOpenRouterPackageDrafts,
    getBranchHead,
    commitToDefaultBranch,
    fetchAgentSource,
    readRepoFile: readAgentFile,
    detectAgentRoots,
    syncProjectAgents,
    invalidateRepoSource,
    warmAgentSource,
    ensureReleasesForCommit,
    queueDeploy,
    listTeamEnvNames: (projectId, store) => listTeamEnvNames(projectId, { store }),
    promoteImage: promoteProvisionalImage,
    removeProvisionalImages,
    discardConversationCheckouts: discardConversationCheckoutsForProject,
    enqueueJob: enqueue,
    cleanupSubagentOverrides,
    scheduleUpgrades: async (projectId) =>
      (await import("~/provisioners/registry.server")).scheduleProvisionerUpgrades(projectId),
  };
}

// The step shape lives in the pure panel module (one source of truth: the panel renders the
// same five steps as a pending stepper before the first poll returns). Re-exported so pipeline
// callers/tests keep importing it from here.
export { initialPublishSteps };

const ASSISTANT_ONLY_REASON = "This change only affects the assistant's configuration";

const CAS_FAILED_MESSAGE =
  "Someone else changed this repository while we were publishing. Try publishing again.";

/** The Overview result view for a completed publish task. */
export function publishResultUrl(projectId: string, taskId: string): string {
  return `/repos/${projectId}?publish=${encodeURIComponent(taskId)}`;
}

/** The outcome of a publish whose process died mid-run (boot reconciliation / rerun guard). */
export const PUBLISH_INTERRUPTED_MESSAGE =
  "harnesst restarted while this publish was running. Nothing you saved was lost — publish again.";

/**
 * The `workspace_tasks_running_subject_uq` partial unique violation: another request created the
 * running publish task between our dedupe read and our insert. Walks `cause` like
 * isVersionLabelCollision so wrapped driver errors still match.
 */
function isRunningPublishCollision(err: unknown): boolean {
  for (let e: unknown = err; e instanceof Error; e = e.cause) {
    const pg = e as Error & { code?: string; constraint_name?: string };
    if (pg.code === "23505" && pg.constraint_name === "workspace_tasks_running_subject_uq") {
      return true;
    }
  }
  return false;
}

/**
 * Trigger a publish (§2.9: one per project at a time): dedupe on the running `publish` task,
 * create the task with the full step shape visible from the start, enqueue the `publish` job
 * (`maxAttempts: 1` — a failed pipeline is the task's outcome, never an auto-retry), and link
 * the job onto the task. Returns the existing running task when one is already in flight —
 * the find is racy on its own, so the running-subject partial unique index is the real gate
 * and an insert collision resolves to "already running" too.
 */
export async function startPublish(
  input: {
    projectId: string;
    originUrl: string;
    createdBy?: string | null;
    /** The user's environment answer, when the panel had to ask (§2.8 rule 3). */
    envName?: string | null;
    /** Automatic resets may publish only their validated draft snapshot. */
    resetDraftFingerprint?: string;
  },
  store: DataStore = getRuntime().data,
): Promise<{ taskId: string; alreadyRunning: boolean }> {
  const running = await findRunningTask(input.projectId, "publish", store);
  if (running) {
    if (input.resetDraftFingerprint) {
      throw new Error("Another publish is running. Wait for it to finish, then retry the reset.");
    }
    return { taskId: running.id, alreadyRunning: true };
  }

  const drafts = await store.drafts.listByProject(input.projectId);
  if (input.resetDraftFingerprint && draftSnapshotFingerprint(drafts) !== input.resetDraftFingerprint) {
    throw new Error("Saved changes changed while preparing the reset. Nothing was published; review the changes and retry.");
  }
  if (drafts.length === 0) throw new Error("Nothing to publish — no saved changes.");

  let task: WorkspaceTask;
  try {
    task = await createTask(
      {
        projectId: input.projectId,
        kind: "publish",
        subjectKey: "publish",
        label: input.resetDraftFingerprint ? MODEL_RESET_TASK_LABEL : `Publishing ${drafts.length} change${drafts.length === 1 ? "" : "s"}`,
        originUrl: input.originUrl,
        steps: initialPublishSteps(),
        createdBy: input.createdBy,
      },
      store,
    );
  } catch (error) {
    if (isRunningPublishCollision(error)) {
      const winner = await findRunningTask(input.projectId, "publish", store);
      if (winner) {
        if (input.resetDraftFingerprint) {
          throw new Error("Another publish started while preparing the reset. Wait for it to finish, then retry.");
        }
        return { taskId: winner.id, alreadyRunning: true };
      }
    }
    throw error;
  }
  const jobId = await enqueue(
    "publish",
    {
      projectId: input.projectId,
      taskId: task.id,
      createdBy: input.createdBy ?? null,
      envName: input.envName ?? null,
      ...(input.resetDraftFingerprint ? { resetDraftFingerprint: input.resetDraftFingerprint } : {}),
    } satisfies PublishPayload,
    { maxAttempts: 1 },
    store,
  );
  await setTaskJob(task.id, jobId, store);
  return { taskId: task.id, alreadyRunning: false };
}

/**
 * What one pipeline run did — the workspace task's steps are the user-facing record; this is
 * the programmatic summary for callers that await the run (the MCP publish tool audits the
 * commit sha, release ids, and deployment ids from it).
 */
export interface PublishOutcome {
  taskId: string;
  status: "succeeded" | "failed";
  /** Which step failed, when failed. */
  failedStep?: PipelineStep["key"];
  /** The failed step's error, when failed. */
  error?: string;
  /** The published commit — set once the commit step lands, even if a later step fails. */
  commitSha: string | null;
  releaseIds: string[];
  deploymentIds: string[];
}

/**
 * Run a publish synchronously (the MCP `publish_changes` path): same dedupe and task record as
 * startPublish, but the pipeline runs in-request and the caller gets the full outcome. Throws
 * for a publish already in flight or nothing saved; pipeline failures come back as a `failed`
 * outcome, exactly as the UI sees them.
 */
export async function publishNow(
  input: {
    projectId: string;
    originUrl: string;
    createdBy?: string | null;
    envName?: string | null;
  },
  deps: PublishPipelineDeps = defaultDeps(),
  store: DataStore = getRuntime().data,
): Promise<PublishOutcome> {
  const running = await findRunningTask(input.projectId, "publish", store);
  if (running) {
    throw new Error("A publish is already running for this project.");
  }
  const drafts = await store.drafts.listByProject(input.projectId);
  if (drafts.length === 0) throw new Error("Nothing to publish — no saved changes.");

  let task: WorkspaceTask;
  try {
    task = await createTask(
      {
        projectId: input.projectId,
        kind: "publish",
        subjectKey: "publish",
        label: `Publishing ${drafts.length} change${drafts.length === 1 ? "" : "s"}`,
        originUrl: input.originUrl,
        steps: initialPublishSteps(),
        createdBy: input.createdBy,
      },
      store,
    );
  } catch (error) {
    if (isRunningPublishCollision(error)) {
      throw new Error("A publish is already running for this project.");
    }
    throw error;
  }
  return runPublish(
    {
      projectId: input.projectId,
      taskId: task.id,
      createdBy: input.createdBy ?? null,
      envName: input.envName ?? null,
    },
    deps,
    store,
  );
}

/** A project narrowed to the connected-repo fields the pipeline needs. */
type ConnectedProject = Project & {
  repoInstallationId: string;
  repoOwner: string;
  repoName: string;
};

/** Thrown by env resolution when §2.8 needs an answer the payload didn't carry. */
class EnvironmentChoiceError extends Error {}

/**
 * §2.8 — never ask which environment more than once. Resolution order: the persisted
 * `liveEnvironmentName` (when it still names a real env — a Deployment-tab rename can strand
 * it, in which case we fall through and re-resolve); else the payload's one-time answer; else
 * the project's only env name. Anything resolved here is persisted so it is never asked again.
 */
async function resolveLiveEnvironment(
  project: ConnectedProject,
  requested: string | null,
  deps: PublishPipelineDeps,
  store: DataStore,
  installingFirstMember = false,
): Promise<string> {
  const names = await deps.listTeamEnvNames(project.id, store);
  // Empty teams gain default environments when their first published roster is synced.
  if (names.length === 0 && installingFirstMember) names.push("default");
  if (project.liveEnvironmentName && names.includes(project.liveEnvironmentName)) {
    return project.liveEnvironmentName;
  }
  const persist = async (name: string): Promise<string> => {
    await store.projects.setLiveEnvironmentName(project.id, name);
    return name;
  };
  if (requested) {
    if (!names.includes(requested)) {
      throw new Error(`This project has no environment named "${requested}".`);
    }
    return persist(requested);
  }
  if (names.length === 1) return persist(names[0]);
  if (names.length === 0) {
    throw new Error("This project has no environments to deploy into.");
  }
  throw new EnvironmentChoiceError(
    "This project has more than one environment — choose which one Publish deploys to.",
  );
}

/** One configuration target a published change-set deleted outright (issue #344). */
export interface RemovedModelTarget {
  /** The member's roster name — the fallback key for its override rows. */
  agentName: string;
  /** The member's agent root, e.g. `agent` or `agents/planner/agent`. */
  root: string;
  /** `/`-joined declared-subagent segments; `""` when the whole member was removed. */
  subagentPath: string;
}

/** `agent/subagents/a/subagents/b` → `a/b`; null when the directory is not a subagent root. */
function subagentPathForDir(root: string, dir: string): string | null {
  const segments = dir.slice(root.length + 1).split("/");
  if (segments.length === 0 || segments.length % 2 !== 0) return null;
  const path: string[] = [];
  for (let i = 0; i < segments.length; i += 2) {
    if (segments[i] !== "subagents" || !segments[i + 1]) return null;
    path.push(segments[i + 1]);
  }
  return path.join("/");
}

/**
 * The targets this change-set deletes OUTRIGHT: a declared subagent directory (at any depth)
 * whose every published file is gone, and a member whose whole root is gone. Deliberately
 * computed from what actually lands — a deletion is only irreversible once it is committed, so
 * the override rows survive every pre-publish stage/undo of the same files.
 *
 * Descendants are dropped: pruning is by prefix, so the shallowest removed root covers them.
 */
export function removedModelTargets(
  agents: { name: string; root: string; kind: string }[],
  repoPaths: string[],
  files: PublishFile[],
): RemovedModelTarget[] {
  const deleted = new Set(
    files.filter((f) => f.content === null).map((f) => f.path),
  );
  if (deleted.size === 0) return [];
  const surviving = [
    ...repoPaths.filter((p) => !deleted.has(p)),
    ...files.filter((f) => f.content !== null).map((f) => f.path),
  ];
  const gone = (prefix: string) => !surviving.some((p) => p.startsWith(prefix));
  const targets: RemovedModelTarget[] = [];
  for (const agent of agents) {
    if (agent.kind !== "member") continue;
    // The member's whole directory (the team root, not just the agent root, so a removed
    // member's package.json counts) — its subagent rows go with it.
    const memberPrefix = agent.root.startsWith(`${TEAM_ROOT}/`)
      ? `${agent.root.slice(0, agent.root.lastIndexOf("/"))}/`
      : `${agent.root}/`;
    if (gone(memberPrefix)) {
      targets.push({ agentName: agent.name, root: agent.root, subagentPath: "" });
      continue;
    }
    const roots = new Set<string>();
    for (const path of deleted) {
      if (!path.startsWith(`${agent.root}/subagents/`)) continue;
      const segments = path.split("/");
      // Every `subagents/<name>` level this deletion sits under is a candidate root.
      for (let i = agent.root.split("/").length + 2; i <= segments.length - 1; i += 2) {
        const dir = segments.slice(0, i).join("/");
        const subagentPath = subagentPathForDir(agent.root, dir);
        if (subagentPath !== null && gone(`${dir}/`)) roots.add(subagentPath);
      }
    }
    for (const subagentPath of roots) {
      const shadowed = [...roots].some(
        (other) => other !== subagentPath && subagentPath.startsWith(`${other}/`),
      );
      if (!shadowed) {
        targets.push({ agentName: agent.name, root: agent.root, subagentPath });
      }
    }
  }
  return targets;
}

/** The commit message, matching the old change-set titles (§2.6: history quality unchanged). */
function commitMessage(files: PublishFile[]): string {
  if (files.length === 1) {
    return `${files[0].content === null ? "Remove" : "Update"} ${files[0].path}`;
  }
  return `Update ${files.length} agent files`;
}

export async function runPublish(
  payload: PublishPayload,
  deps: PublishPipelineDeps = defaultDeps(),
  store: DataStore = getRuntime().data,
): Promise<PublishOutcome> {
  const { taskId, createdBy } = payload;

  // Infrastructure reads — a failure here is a real queue error (rethrow).
  const project = await store.projects.findById(payload.projectId);
  if (!project || !project.repoInstallationId || !project.repoOwner || !project.repoName) {
    throw new Error(`publish: project ${payload.projectId} has no connected repo`);
  }
  const connected = project as ConnectedProject;
  // The publish has already succeeded: an upgrade problem is logged and surfaces in Setup.
  const scheduleUpgrades = async () => {
    try {
      await deps.scheduleUpgrades(connected.id);
    } catch (error) {
      console.warn(
        "[publish] couldn't schedule provisioner upgrades:",
        error instanceof Error ? error.message : error,
      );
    }
  };
  const task = await store.workspaceTasks.findById(taskId);
  if (!task) throw new Error(`publish: task ${taskId} not found`);
  // Success and failure both link to this publish's own result in the panel.
  const resultUrl = publishResultUrl(connected.id, taskId);

  const repo = { owner: connected.repoOwner, repo: connected.repoName };
  const installationId = connected.repoInstallationId;
  const drafts = await store.drafts.listByProject(connected.id);
  const agents = await store.agents.listByProject(connected.id);

  // The programmatic summary returned to callers that await the run. Mutated in place as the
  // pipeline progresses so every early return carries whatever had already happened.
  const outcome: PublishOutcome = {
    taskId,
    status: "failed",
    commitSha: null,
    releaseIds: [],
    deploymentIds: [],
  };

  // Rerun guard: a publish task runs exactly ONCE. If this task already carries progress (or
  // resolved), a restart re-delivered its job — rerunning would clobber the real history, and a
  // crash after the commit would re-read zero drafts and misreport a landed publish as "nothing
  // to publish" (or land a duplicate commit). Fail it cleanly instead; boot reconciliation
  // (worker.server.ts) normally settles these before the queue ever re-delivers.
  if (task.status !== "running" || (task.steps ?? []).some((s) => s.status !== "pending")) {
    if (task.status === "running") {
      await failTask(taskId, PUBLISH_INTERRUPTED_MESSAGE, store, { resultUrl });
    }
    outcome.error = PUBLISH_INTERRUPTED_MESSAGE;
    return outcome;
  }

  // ── Step bookkeeping: ONE array, updated in place and re-persisted after every transition. ──
  const steps = initialPublishSteps();
  const step = (key: PipelineStep["key"]): PipelineStep =>
    steps.find((s) => s.key === key)!;
  // Saves are whole-snapshot writes of `steps`, so overlapping saves (parallel member builds,
  // issue #375) could persist a STALE snapshot last. Chain them: each save writes after the
  // previous one lands. A failed write still rejects at its own call site, without poisoning
  // the chain for later saves.
  let saveChain: Promise<unknown> = Promise.resolve();
  const save = () => {
    const write = saveChain.then(() => updateTaskSteps(taskId, steps, store));
    saveChain = write.catch(() => {});
    return write;
  };
  /** Flip a step to running and stamp its start time (issue #375: the panel's elapsed timers).
   *  A CAS retry re-begins commit/build — restamp, the retry pass is what the timer should show. */
  const begin = (key: PipelineStep["key"]): PipelineStep => {
    const s = step(key);
    s.status = "running";
    s.startedAt = new Date().toISOString();
    delete s.finishedAt;
    return s;
  };
  const succeed = async (key: PipelineStep["key"]) => {
    const s = step(key);
    s.status = "succeeded";
    s.finishedAt = new Date().toISOString();
    delete s.detail;
    await save();
  };
  /** A step failure is the task's outcome: mark the step, fail the task, never rethrow. */
  const failAt = async (key: PipelineStep["key"], error: string) => {
    const s = step(key);
    s.status = "failed";
    s.error = error;
    s.finishedAt = new Date().toISOString();
    delete s.detail;
    await save();
    await failTask(taskId, error, store, { resultUrl });
    outcome.status = "failed";
    outcome.failedStep = key;
    outcome.error = error;
  };

  if (payload.resetDraftFingerprint && draftSnapshotFingerprint(drafts) !== payload.resetDraftFingerprint) {
    await failAt("check", "Saved changes changed after the reset was requested. Nothing was published; review the changes and retry.");
    return outcome;
  }

  if (drafts.length === 0) {
    await failAt("check", "Nothing to publish — no saved changes.");
    return outcome;
  }

  // Assistant-config-only change-sets (§3.3): nothing to compile, version, or deploy — the
  // commit lands the config and an assistant restart picks it up. The skipped steps stay
  // visible with their reason (an absent step reads as a bug).
  const assistantConfigOnly = drafts.every((d) => isAssistantConfigPath(d.path));
  // The lock counts for the RESTART trigger (issue #274: installs change the assistant's
  // installed skills) but never for assistant-config-ONLY — a lock change rides an install's
  // real file writes, which still need build/version/deploy.
  const touchesAssistantConfig = drafts.some(
    (d) => isAssistantConfigPath(d.path) || d.path === LOCK_PATH,
  );
  if (assistantConfigOnly) {
    for (const key of ["build", "version", "deploy"] as const) {
      step(key).status = "skipped";
      step(key).reason = ASSISTANT_ONLY_REASON;
    }
  }
  await save();

  // Provisional tags from the LAST build pass, keyed by root — what promotion reads. Every tag
  // ever created lands in cleanupTags for the finally (a CAS retry rebuilds, superseding the
  // first pass's tags; promotion must never see those).
  let provisional = new Map<string | undefined, { tag: string; provenance?: ArtifactProvenance }>();
  const cleanupTags: string[] = [];

  // The head the current build pass was based on — the commit's CAS anchor (§3.1). Captured at
  // the START of each build pass and passed to commitToDefaultBranch as the expected head, so an
  // external push ANYWHERE in the minutes-long build→commit window is a NonFastForwardError,
  // never a silently-unbuilt tree landing on the default branch.
  let baseHeadSha: string | null = null;

  /**
   * The build step (§3.2): one build per member root the change-set touches, at most
   * `buildConcurrency` in flight at once (issue #375; per-task docker tag namespaces keep the
   * builds independent, and docker serializes shared-layer cache writes itself). Pins the built
   * tree to the head sha it captures, which the commit then CASes on. Rerunnable: a CAS retry
   * calls it again, capturing the moved head. Returns false after failing the task.
   */
  const runBuildStep = async (files: PublishFile[]): Promise<boolean> => {
    const buildStep = step("build");
    // The data port returns internal rows too. Only roster members are runnable Eve projects; the
    // built-in assistant has its own image lifecycle and its `.harnesst/assistant` config was
    // already excluded by inferBuildRoots.
    const buildAgents = agents.filter((agent) => agent.kind === "member");
    const buildRoots = inferBuildRoots(buildAgents, drafts);
    const labelFor = (root: string): string =>
      agents.find((a) => a.root === root)?.name ??
      root.match(/^agents\/([^/]+)\//)?.[1] ??
      "the repository";
    begin("build");
    const subs = buildRoots.map((root) => ({
      label: labelFor(root),
      status: "pending" as const,
    })) as NonNullable<PipelineStep["substeps"]>;
    buildStep.substeps = subs;
    provisional = new Map();
    await save();
    const headSha = await deps.getBranchHead(installationId, repo, connected.defaultBranch);
    baseHeadSha = headSha;

    // Under parallel builds "which one is running" is a set, so the step detail is a completion
    // counter; the per-root substeps carry the live statuses.
    let done = 0;
    const updateDetail = () => {
      buildStep.detail =
        buildRoots.length > 1 ? `${done} of ${buildRoots.length}` : subs[0]?.label;
    };
    updateDetail();
    await save();

    /** One root's build; returns a failure description or null. Never throws on a failed build. */
    const buildOne = async (
      agentRoot: string,
      i: number,
    ): Promise<{ root: string; output: string } | null> => {
      const sub = subs[i];
      sub.status = "running";
      sub.startedAt = new Date().toISOString();
      await save();
      const result = await deps.checkBuild({
        projectId: connected.id,
        repo,
        // Pinned to the captured head, not the branch name: the built tree must be exactly
        // what the CAS commit lands on.
        ref: headSha,
        installationId,
        overlay: files,
        agentRoot,
        taskId,
        // Promoted images must match what a deploy-time build would produce: team members
        // (root under agents/) get the generated ask-teammate tool baked in (D2).
        injectTeammateTool: !!agentRoot && agentRoot !== "agent",
      });
      done++;
      updateDetail();
      sub.finishedAt = new Date().toISOString();
      if (!result.ok) {
        sub.status = "failed";
        sub.error = result.output;
        await save();
        return { root: agentRoot, output: result.output };
      }
      sub.status = "succeeded";
      if (result.provisionalTag) {
        provisional.set(agentRoot, { tag: result.provisionalTag, provenance: result.provenance });
        cleanupTags.push(result.provisionalTag);
      }
      await save();
      return null;
    };

    const limit =
      deps.buildConcurrency ??
      concurrencyFromEnv(process.env.HARNESST_PUBLISH_BUILD_CONCURRENCY, 2);
    // Settled results, not fail-fast: one root's failure must not abandon a sibling's in-flight
    // docker build (its provisional tag would leak past the finally's cleanupTags).
    const settled = await mapWithConcurrency(buildRoots, limit, buildOne);
    const failures = settled.flatMap((r, i) => {
      if (r.status === "rejected") {
        // checkBuild threw (infra error, not a build failure) — record it on the substep too.
        const sub = subs[i];
        sub.status = "failed";
        sub.error = r.reason instanceof Error ? r.reason.message : String(r.reason);
        sub.finishedAt = new Date().toISOString();
        return [{ root: buildRoots[i], output: sub.error }];
      }
      return r.value ? [r.value] : [];
    });
    if (failures.length > 0) {
      const scopeOf = (root: string) =>
        buildRoots.length > 1 && root ? ` (\`${root}\`)` : "";
      const message =
        failures.length === 1
          ? `The build failed${scopeOf(failures[0].root)} — nothing was published, and your changes are still saved. Fix this and publish again:\n\n${failures[0].output}`
          : `${failures.length} builds failed — nothing was published, and your changes are still saved. Fix these and publish again:\n\n${failures
              .map((f) => `\`${f.root || "the repository"}\`:\n\n${f.output}`)
              .join("\n\n")}`;
      await failAt("build", message);
      return false;
    }
    buildStep.status = "succeeded";
    buildStep.finishedAt = new Date().toISOString();
    delete buildStep.detail;
    await save();
    return true;
  };

  try {
    // ── check ─────────────────────────────────────────────────────────────────────────────
    begin("check");
    await save();
    let files: PublishFile[];
    let envName: string | null = null;
    // The published tree as it stood BEFORE this change-set — reused after the commit to tell a
    // deletion that emptied a subagent directory from one that only pruned part of it.
    let repoPaths: string[] = [];
    // Set when the CAS retry could not re-read that snapshot: the prune then reads a tree that no
    // longer describes the branch it committed onto, so it is skipped instead of guessing.
    let repoPathsStale = false;
    try {
      repoPaths = await deps.listRepoPaths({
        installationId,
        owner: connected.repoOwner,
        repo: connected.repoName,
      });
      // Orphan gate (issue #67): a draft stranded under a member root nothing backs would
      // reach the build as a package.json with no agent code and fail opaquely.
      const orphaned = findOrphanedDrafts(agents, repoPaths, drafts);
      if (orphaned.length > 0) {
        await failAt("check", orphanedDraftsMessage(orphaned));
        return outcome;
      }
      // Platform-file gate (issue #254): `harnesst/` code is the marketplace installer's to write,
      // and publish is the last place that can prove it still is. Every platform file the published
      // tree will carry has to hash to the sha256 its install recorded, and a platform file no
      // install owns fails just as hard — a hand-"fixed" one works right up until the next update
      // overwrites it, which is the failure this whole issue exists to make impossible.
      //
      // Runs BEFORE the coherence pass on purpose: the pass is harnesst's own code repairing the
      // change-set (it relocates the generated model module, a platform path nothing owns), and the
      // gate is about what humans and installs did, not what we do to their change-set.
      //
      // Costs nothing on a repo with no platform files — no lock read, no file reads — which is
      // every repo until it takes a `harnesst/`-shipping template.
      //
      // The gate only sees what `fetchAgentSource` reads, so that filter admits both platform
      // roots — repo-root `harnesst/**` and `agents/<m>/harnesst/**`. Narrow it and a
      // single-agent repo's platform files go back to being checked only while they are drafts.
      const platformPaths = platformPathsUnderCheck(repoPaths, drafts);
      if (platformPaths.length > 0) {
        // The lock the published tree will have: the staged one when this change-set rewrites it
        // (an install stages its platform files and its lock entry together, so the recorded
        // hashes must come from the same change-set), else the branch's.
        const stagedLock = drafts.some((d) => d.path === LOCK_PATH);
        const recorded = recordedPlatformHashes(
          overlayLock(
            stagedLock ? null : await deps.readRepoFile(installationId, repo, LOCK_PATH),
            drafts,
          ),
        );
        // Drafts win over the branch — the change-set is what is about to land. Deletions never
        // reach here (platformPathsUnderCheck drops them).
        const resolved = await Promise.all(
          platformPaths.map(async (path) => {
            const draft = drafts.find((d) => d.path === path);
            return [
              path,
              draft ? draft.content : await deps.readRepoFile(installationId, repo, path),
            ] as const;
          }),
        );
        const problems = platformFileProblems(platformPaths, recorded, new Map(resolved));
        if (problems.length > 0) {
          await failAt("check", platformFilesMessage(problems));
          return outcome;
        }
      }
      // Coherence pass (§2.4): harnesst never publishes an incoherent change-set.
      files = await deps.normalizeDrafts({
        project: connected,
        files: drafts.map((d) => ({ path: d.path, content: d.content })),
      });
      // Resolve the live environment up front (§2.8) so an unanswerable ambiguity fails in
      // seconds, not after minutes of building. Config-only publishes deploy nothing.
      if (!assistantConfigOnly) {
        envName = await resolveLiveEnvironment(
          connected,
          payload.envName ?? null,
          deps,
          store,
          connected.layout === "team" &&
            !agents.some((agent) => agent.kind === "member") &&
            files.some((file) => file.content !== null && /^agents\/[^/]+\/agent\/agent\.ts$/.test(file.path)),
        );
      }
    } catch (error) {
      await failAt("check", error instanceof Error ? error.message : String(error));
      return outcome;
    }
    await succeed("check");

    // ── build ─────────────────────────────────────────────────────────────────────────────
    if (!assistantConfigOnly && !(await runBuildStep(files))) return outcome;

    // ── commit ────────────────────────────────────────────────────────────────────────────
    begin("commit");
    await save();
    const message = commitMessage(files);
    let sha: string;
    try {
      // Config-only publishes never ran a build — capture the CAS anchor now.
      if (baseHeadSha === null) {
        baseHeadSha = await deps.getBranchHead(installationId, repo, connected.defaultBranch);
      }
      const commit = () =>
        deps.commitToDefaultBranch(installationId, repo, {
          branch: connected.defaultBranch,
          // Read at call time: the CAS retry below refreshes it before recommitting.
          expectedHeadSha: baseHeadSha!,
          files,
          message,
        });
      try {
        sha = (await commit()).sha;
      } catch (error) {
        if (!(error instanceof NonFastForwardError)) throw error;
        // CAS miss (§3.1): the head moved since the build's anchor. Set the commit step back to
        // pending — only one step is ever active (§4.3), and a failed rebuild must not strand a
        // spinning commit in a failed task — then rebuild against the new head and retry the
        // commit exactly once.
        const commitStep = step("commit");
        commitStep.status = "pending";
        commitStep.detail = "The repository changed — rebuilding and retrying";
        await save();
        if (assistantConfigOnly) {
          baseHeadSha = await deps.getBranchHead(installationId, repo, connected.defaultBranch);
        } else if (!(await runBuildStep(files))) {
          delete commitStep.detail;
          await save();
          return outcome;
        }
        // The head moved, so the pre-change tree snapshot taken during `check` no longer describes
        // what this commit lands on — and the post-commit override prune reads exactly that
        // snapshot to decide whether a target still exists (issue #344). Refresh it against the
        // new base; if the read fails, mark it stale and skip the prune rather than pruning a
        // target the other commit just added. Never fails the publish: the commit is the point.
        try {
          repoPaths = await deps.listRepoPaths({
            installationId,
            owner: connected.repoOwner,
            repo: connected.repoName,
          });
        } catch (refreshError) {
          repoPathsStale = true;
          console.warn(
            "[publish] couldn't refresh the repo tree after a CAS retry; skipping override prune:",
            refreshError,
          );
        }
        begin("commit");
        delete commitStep.detail;
        await save();
        try {
          sha = (await commit()).sha;
        } catch (retryError) {
          if (retryError instanceof NonFastForwardError) {
            await failAt("commit", CAS_FAILED_MESSAGE);
            return outcome;
          }
          throw retryError;
        }
      }
    } catch (error) {
      await failAt("commit", error instanceof Error ? error.message : String(error));
      return outcome;
    }
    outcome.commitSha = sha;

    // Only after the commit succeeds: the published drafts now live on the default branch.
    // Guarded per row by the updatedAt captured at pipeline start — a save that landed on the
    // same path DURING the build/commit window was not published and must stay saved.
    await store.drafts.deletePublished(
      connected.id,
      drafts.map((d) => ({ path: d.path, updatedAt: d.updatedAt })),
    );
    // Any conversation whose staged drafts were included has just been published — drop the
    // project's checkout link rows so the next assistant turn re-syncs against the new head.
    // Assistant-staged drafts are the authorless ones (§2.7: human saves always carry a user
    // id); a publish containing none touched no conversation's work, and discarding then would
    // re-stage work the user had deliberately discarded.
    if (drafts.some((d) => d.createdBy === null)) {
      try {
        await deps.discardConversationCheckouts(connected.id);
      } catch (error) {
        console.warn("[publish] committed but couldn't discard conversation checkouts:", error);
      }
    }
    await succeed("commit");

    // Now — and only now — a deletion is irreversible: prune the model overrides whose target
    // this change-set removed (issue #344). Best-effort: an orphaned override row must never
    // turn a landed publish into a failed one.
    try {
      for (const target of repoPathsStale
        ? []
        : removedModelTargets(agents, repoPaths, files)) {
        // Override rows are keyed by the name the MEMBER's module resolves itself by, which a
        // rename can leave different from the roster name — prune both. Read at the PRE-COMMIT
        // anchor: this commit is what deleted the module, so the branch head no longer has it
        // (issue #344), and that is true for a removed member exactly as it is for a subagent.
        const names = new Set([target.agentName]);
        const module = await deps.readRepoFile(
          installationId,
          { ...repo, ref: baseHeadSha ?? undefined },
          `${target.root}/agent.ts`,
        );
        const resolver = module ? orgResolverAgentName(module) : null;
        if (resolver) names.add(resolver);
        for (const agentName of names) {
          await deps.cleanupSubagentOverrides(
            connected.orgId,
            connected.id,
            agentName,
            target.subagentPath,
          );
        }
      }
    } catch (error) {
      console.warn("[publish] committed but couldn't prune model overrides:", error);
    }

    // A published set touching the assistant's config restarts its instance so the entrypoint
    // re-fetches the bundle (direct commits fire no webhook — this is the only trigger).
    if (touchesAssistantConfig) {
      await deps.enqueueJob("assistant_restart", { projectId: connected.id }, undefined, store);
    }

    if (assistantConfigOnly) {
      await completeTask(taskId, { resultUrl }, store);
      outcome.status = "succeeded";
      await scheduleUpgrades();
      return outcome;
    }

    // ── version ───────────────────────────────────────────────────────────────────────────
    begin("version");
    await save();
    let releases: Awaited<ReturnType<typeof ensureReleasesForCommit>>;
    let roster: (typeof agents)[number][];
    try {
      // Roster sync is best-effort (warn-only): a landed commit must still cut releases even
      // if the tree read hiccups.
      try {
        const source = await deps.fetchAgentSource(installationId, { ...repo, ref: sha });
        const detected = deps.detectAgentRoots(source.paths);
        await deps.syncProjectAgents(connected.id, detected, undefined, undefined, {
          allowEmpty:
            connected.layout === "team" &&
            hasTeamLayout(source.paths) &&
            detected.length === 0,
          // This commit's tree speaks for the members there were before it. One registered since
          // came from a later commit, and an incomplete listing speaks for nobody.
          mayRemove: new Set(source.truncated ? [] : agents.map((a) => a.id)),
        });
        deps.invalidateRepoSource(installationId, repo);
        // Restore the branch NAME in the warmed cache ref, never the sha.
        deps.warmAgentSource(installationId, repo, {
          ...source,
          ref: connected.defaultBranch,
        });
      } catch (error) {
        console.warn("[publish] committed but couldn't sync roster:", error);
      }
      releases = await deps.ensureReleasesForCommit(
        { projectId: connected.id, gitSha: sha, changelog: message, createdBy },
        store,
      );

      // Promote the publish build's images (§3.2) so the deploys below skip their own build.
      // Verification failures stop publication: a replacement build must never conceal a
      // mismatch between the tree we checked, the commit, and the artifact we promoted.
      roster = (await store.agents.listByProject(connected.id)).filter(
        (a) => a.kind === "member",
      );
      for (const [root, artifact] of provisional) {
        const member = roster.find((a) => a.root === (root ?? "agent"));
        const release =
          member && releases.find((r) => r.release.agentId === member.id)?.release;
        if (!release) continue;
        try {
          if (!artifact.provenance) {
            throw new Error("Artifact verification failed: the build did not record source provenance.");
          }
          const built = await deps.promoteImage({
            provisionalTag: artifact.tag,
            provenance: artifact.provenance,
            repo,
            installationId,
            injectTeammateTool: member.root !== "agent",
            projectId: connected.id,
            gitSha: sha,
            agentRoot: member.root,
          });
          if (!built.provenance) {
            throw new Error("Artifact verification failed: promotion did not record verified provenance.");
          }
          await store.releases.setImageRef(release.id, built.imageRef, built.provenance);
        } catch (error) {
          throw new Error(`Could not verify and promote the build for ${member.name}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    } catch (error) {
      await failAt("version", error instanceof Error ? error.message : String(error));
      return outcome;
    }
    outcome.releaseIds = releases.map((r) => r.release.id);
    // Succeed with the team version label as the step's detail — the success panel's
    // "Live · vN" headline reads it off the steps (one source of truth). Labels can differ
    // per member; use the first, as the version history does.
    const versionStep = step("version");
    versionStep.status = "succeeded";
    versionStep.finishedAt = new Date().toISOString();
    versionStep.detail = releases[0]?.release.version;
    await save();

    // ── deploy ────────────────────────────────────────────────────────────────────────────
    // Queue one deploy per roster member into the live env (the team is the deployment unit).
    // rebuild: false — promoted Releases reuse their image; the rest build in the deploy job.
    // Queuing is this step's own work (§3.3); whether each agent actually comes up is its
    // deployment row's story, so every queued substep records its deploymentId and the publish
    // state route re-reads those rows until each agent is live or failed (§3.2: report
    // deploy-time work honestly, never pretend the team was already up).
    const deployStep = begin("deploy");
    const deploySubs = roster.map((a) => ({
      label: a.name,
      status: "pending" as const,
    })) as NonNullable<PipelineStep["substeps"]>;
    deployStep.substeps = deploySubs;
    await save();
    let queued = 0;
    for (const [i, agent] of roster.entries()) {
      const sub = deploySubs[i];
      sub.status = "running";
      sub.startedAt = new Date().toISOString();
      await save();
      const release = releases.find((r) => r.release.agentId === agent.id)?.release;
      const envs = await store.environments.listByAgent(agent.id);
      const env = envs.find((e) => e.name === envName);
      if (!release || !env) {
        sub.status = "failed";
        sub.error = !release
          ? `No version was created for ${agent.name}.`
          : `${agent.name} has no "${envName}" environment.`;
        sub.finishedAt = new Date().toISOString();
        await save();
        continue;
      }
      try {
        const dep = await deps.queueDeploy(
          { environmentId: env.id, releaseId: release.id, rebuild: false, createdBy },
          store,
        );
        outcome.deploymentIds.push(dep.id);
        sub.status = "succeeded";
        sub.deploymentId = dep.id;
        queued++;
      } catch (error) {
        // e.g. the env already has a deploy in flight (deployments_env_inflight_uq).
        sub.status = "failed";
        sub.error = error instanceof Error ? error.message : String(error);
      }
      sub.finishedAt = new Date().toISOString();
      await save();
    }
    const failedMembers = deploySubs.filter((s) => s.status === "failed");
    if (failedMembers.length > 0) {
      // The per-member errors always win over any aggregate guess — a "no environment"
      // message when every member's real failure was just recorded would misdirect the user.
      await failAt(
        "deploy",
        `Couldn't start ${failedMembers.map((s) => s.label).join(", ")}:\n\n${failedMembers
          .map((s) => s.error)
          .filter(Boolean)
          .join("\n")}`,
      );
      return outcome;
    }
    if (queued === 0) {
      await failAt("deploy", "This team has no agents to deploy.");
      return outcome;
    }
    deployStep.status = "succeeded";
    deployStep.finishedAt = new Date().toISOString();
    await save();
    await completeTask(taskId, { resultUrl }, store);
    outcome.status = "succeeded";
    await scheduleUpgrades();
    return outcome;
  } catch (error) {
    // Unexpected failure outside the per-step handlers: still the task's outcome, never a
    // stranded running task or a queue retry. Anchor the failure to the running step, else the
    // first still-pending one — never rewrite a step that already succeeded (a post-completion
    // hiccup must not repaint a landed pipeline as failed at "check").
    const message = error instanceof Error ? error.message : String(error);
    const anchor =
      steps.find((s) => s.status === "running") ?? steps.find((s) => s.status === "pending");
    if (anchor) {
      await failAt(anchor.key, message);
    } else {
      await failTask(taskId, message, store, { resultUrl });
      outcome.status = "failed";
      outcome.error = message;
    }
    return outcome;
  } finally {
    // Provisional tags never outlive the publish (§7): promoted images keep their real tags.
    if (cleanupTags.length > 0) {
      await deps.removeProvisionalImages(cleanupTags).catch(() => {});
    }
  }
}
