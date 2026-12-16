/**
 * Settings — configuration that isn't the agent's repo-backed behavior (M5.8).
 *
 * Two levels share this module (route ids `settings` + `member-settings`):
 *  - MEMBER sections (team members at /agents/:name/settings; included for single-agent
 *    repos): Model (saved into agent.ts like any edit), Secrets (per-member + per-
 *    environment, write-only values), Marketplace installs, and the member danger zone
 *    (remove agent — saves the deletion of its directory for the next publish).
 *  - REPO sections (team repos at /repos/:id/settings; appended for single-agent repos):
 *    Marketplace installs, General (the GitHub connection), Run ingestion tokens, and the repo
 *    danger zone — Delete repository, a FULL harnesst-side teardown (instances stopped and
 *    destroyed, every row cascaded). The GitHub repository itself is never touched.
 *
 * A third level exists at `/sub/:subPath/settings` (issue #344): a declared SUBAGENT configures
 * its own model and nothing else. Secrets, deployment, marketplace installs, rename and every
 * danger action belong to the member that deploys it, so that level renders the Model section
 * plus an explanation of the boundary, linking to the member's own Settings — no dead sections.
 */
import { getSessionAuth, sessionLoader } from "~/auth/session.server";
import {
  AlertTriangle,
  Archive,
  Boxes,
  Cpu,
  FolderGit2,
  KeyRound,
  Pencil,
  Settings2,
} from "lucide-react";
import { useMemo, useState } from "react";
import {
  data,
  Form,
  Link,
  redirect,
  useFetcher,
  useNavigation,
  useLocation,
  useSearchParams,
  useSubmit,
  type ActionFunctionArgs,
  type LoaderFunctionArgs,
} from "react-router";
import semver from "semver";

import { ConfirmDialog } from "~/components/confirm-dialog";
import { usePublishHref } from "~/components/publish";
import { EmptyTeamState } from "~/components/empty-team-state";
import { LocalizedDate } from "~/components/localized-values";
import { ModelSelection } from "~/components/model-select";
import type { WorkspaceTask } from "~/components/workspace-tasks";
import {
  AgentNav,
  AppShell,
  PageHeader,
  SectionHeader,
  type NavLevel,
} from "~/components/shell";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Card, CardContent } from "~/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import type { Environment } from "~/data/ports";
import { deleteRepository } from "~/deploy/repository.server";
import {
  agentForPath,
  listAgentEnvironments,
  renameProject,
} from "~/db/queries.server";
import {
  createIngestToken,
  listIngestTokens,
} from "~/observability/store.server";
import { listDrafts, stageDeletions, stageDraft } from "~/drafts/drafts.server";
import {
  EMPTY_TEAM_MARKER,
  subagentRootFor,
  subagentDirNames,
} from "~/eve/parse";
import { selectedCapabilityGroupIds } from "~/capabilities/enablement";
import {
  orgResolverAgentName,
  readModel,
  readReasoningEffort,
  usesOrgModelResolver,
} from "~/eve/agentModule";
import { getAgentSource } from "~/github/cached.server";
import { fetchAgentSource, readAgentFile } from "~/github/repo.server";
import { contextPath, subagentContextPath } from "~/lib/paths";
import { slugifyProjectName } from "~/lib/project-slug";
import {
  catalogProviderEvidence,
  catalogLocator,
  findInstallAtTarget,
  installedFilePath,
  packageJsonPathForRoot,
  planInstall,
  planUninstall,
} from "~/marketplace/install.server";
import {
  findInstall,
  findTemplateProvider,
  missingOwnedFiles,
  overlayLock,
  providerExplanation,
  renameMember,
  selectedGroupIds,
  serializeLock,
  type CatalogProviderEvidence,
} from "~/marketplace/lock";
import { slugifyResourceName } from "~/eve/templates";
import {
  resolveInstalledTemplate,
  type ResolvedTemplate,
} from "~/marketplace/compose.server";
import type { TemplateType } from "~/marketplace/manifest";
import {
  installIsCurrent,
  matchTeamRoster,
  planTeamUpdate,
  type TeamUpdateMemberInput,
} from "~/marketplace/team-install.server";
import {
  resolveAgentModel,
  resolveTargetModel,
  listAgentModelOverrides,
} from "~/models/agent-model-config.server";
import { ModelResetControl } from "~/components/model-reset-control";
import { selectResetTask } from "~/models/reset-progress";
import {
  resetModelsToWorkspaceDefault,
  type ModelResetTarget,
} from "~/models/reset-model.server";
import { stageModelChange } from "~/models/stage-model.server";
import { ownsWorkspaceModelReference } from "~/models/union.server";
import { getWorkspaceAssistantSelection } from "~/org/workspace.server";
import { isReasoningEffort, type ReasoningEffort } from "~/models/reasoning";
import {
  agentFromParams,
  agentParamRedirect,
  requireActiveAgent,
  resolveAgentContext,
  resolveSyncedAgentContext,
} from "~/project/agent-context.server";
import {
  resolveConfigTarget,
  resolveRouteTarget,
  subagentSegmentsFromParams,
} from "~/project/config-target.server";
import { requireProject, requireRepo } from "~/project/guard.server";
import type { ConnectedProject } from "~/project/guard.server";
import { getRuntime } from "~/seams/index.server";
import {
  listAgentSecretRows,
  listAttachments,
  listDismissedRequirements,
  listSharedAttachments,
  listSharedSecrets,
  type SecretRow,
} from "~/seams/oss/secret-store";
import {
  computeRequiredSecrets,
  handleSecretIntent,
  lockSecretsForMember,
  type RequiredSecretComputed,
  type SecretIntentInput,
} from "~/project/secrets.server";
import { LEDGER_KEYS } from "~/marketplace/provisioning";
import { SecretsCard } from "~/components/secrets-card";
import { SharedSecretsSection } from "~/components/shared-secrets-section";
import { TeamLinksSection } from "~/components/team-links-section";
import { AgentSettingsTabs } from "~/components/value/layout";
import type { Route } from "./+types/projects.$projectId.settings";

/** The fetcher-JSON secret intents delegated to ~/project/secrets.server (§6). */
const SECRET_INTENTS = new Set<string>([
  "secret-set",
  "secret-replace",
  "secret-delete",
  "secret-expose",
  "secret-attach",
  "secret-detach",
  "secret-dismiss",
  "shared-secret-set",
  "shared-secret-delete",
  "shared-secret-expose-default",
]);

/**
 * The only intents a NESTED (subagent) Settings URL may run. Everything else this action handles
 * configures the member or the repo, which a subagent does not own (issue #344). A declared
 * subagent IS its own agent root, so its marketplace installs are its own: the two install intents
 * derive their file scope from this URL, not from the posted form.
 */
const SUBAGENT_INTENTS = new Set<string>([
  "set-model",
  "clear-model-override",
  "reset-model-default",
  "update-install",
  "uninstall",
]);

/**
 * The model an agent-template update installs with. The agent's configured model is workspace
 * state, resolved by name from the control plane — not read from agent.ts. Fall back to the
 * workspace default only when that resolved model points at a connection that is no longer
 * usable. `model` is null when neither is usable.
 */
async function resolveInstallModel(
  orgId: string,
  agentName: string,
): Promise<{ model: string | null; effort: ReasoningEffort | null }> {
  const resolved = await resolveAgentModel(orgId, agentName).catch(() => null);
  if (resolved && (await ownsWorkspaceModelReference(orgId, resolved.model))) {
    return { model: resolved.model, effort: resolved.effort };
  }
  const workspaceSelection = await getWorkspaceAssistantSelection(orgId).catch(
    () => ({ model: null, effort: null }),
  );
  const model =
    workspaceSelection.model &&
    (await ownsWorkspaceModelReference(orgId, workspaceSelection.model))
      ? workspaceSelection.model
      : null;
  return { model, effort: model ? workspaceSelection.effort : null };
}

const ALL = "all";

interface SettingsView {
  project: ConnectedProject;
  roster: { name: string }[];
  activeAgent: string;
  isTeam: boolean;
  level: NavLevel;
  showMember: boolean;
  showRepo: boolean;
  /** Member: whether the active member can be removed from a team. */
  canRemoveMember: boolean;
  /** Member: whether the active agent can be renamed (any member/single-agent, self view). */
  canRenameMember: boolean;
  /** Member: a saved-but-unpublished rename target, or null. */
  pendingName: string | null;
  /** The nested subagent chain this page configures (empty at a member/repo level). */
  subagentPath: string[];
  /** The member that owns the deployment this target runs in (subagent level). */
  member: string;
  /** Member: current model (staged draft wins) + staging state. */
  model: string | null;
  effort: ReasoningEffort | null;
  modelInherited: boolean;
  modelOverridden: boolean;
  /** Which layer answered the model question — the inheritance chain copy renders from this. */
  modelSource: "override" | "parent-override" | "workspace-default" | null;
  /** For `parent-override`: the ancestor's subagent path (`""` = the member itself). */
  modelInheritedFrom: string | null;
  hasAgentModule: boolean;
  modelStaged: boolean;
  modelLegacy: boolean;
  modelResetPending: boolean;
  modelLegacyParent: string | null;
  workspaceDefaultModel: string | null;
  resetScope: string[];
  /** Member: secrets scope state. */
  envs: Environment[];
  scope: { environmentId: string | null; label: string };
  /** All of this member's secret rows, across every env (env switching is client-side, §6). */
  secrets: SecretRow[];
  secretsConfigured: boolean;
  secretsError: string | null;
  /** Member: unmet template requirements (lock secrets − set ∪ attached ∪ dismissed, §9). */
  requiredSecrets: RequiredSecretComputed[];
  /** Member: requirements the human dismissed (recoverable). */
  dismissedSecrets: RequiredSecretComputed[];
  /** Member: every name any lock entry requires (powers the detach warning). */
  requiredSecretNames: string[];
  /** Project-level shared secrets + this member's attachments (§7 shared group). */
  sharedSecrets: {
    key: string;
    environmentId: string | null;
    fingerprint: string | null;
    updatedAt: string;
    sandboxExposed: boolean;
  }[];
  attachments: { key: string; sandboxExposed: boolean }[];
  /** Repo: the Shared Secrets section (§8) — rows + per-agent usage for blast radius. */
  repoShared: RepoSharedSecret[];
  /** Marketplace installs in the current settings scope. */
  installs: InstallDisplay[];
  /** Repo: ingest tokens. */
  tokens: {
    id: string;
    name: string;
    createdAt: string;
    lastUsedAt: string | null;
  }[];
  /** Repo (team only): the directed collaboration matrix — members + touched override rows. */
  teamMembers: { id: string; name: string }[];
  teamLinks: { fromAgentId: string; toAgentId: string; enabled: boolean }[];
}

/** One shared secret as the repo-level section shows it (§8). */
export interface RepoSharedSecret {
  key: string;
  environmentId: string | null;
  fingerprint: string | null;
  updatedAt: string;
  /** The shared default — seeds new attachments only, never retro-applied. */
  sandboxExposed: boolean;
  /** Attached members + their per-attachment sandbox flag ("Used by N agents ▾"). */
  usedBy: {
    agentName: string;
    sandboxExposed: boolean;
    /** This member's templates require the name — deleting marks it missing (§11.4). */
    requiredByTemplate: boolean;
  }[];
}

/** A marketplace install as Settings shows it: provenance + update availability. */
interface InstallDisplay {
  id: string;
  type: TemplateType;
  name: string;
  version: string;
  /** Owning member; null = the single-agent repo's root agent. */
  member: string | null;
  /** `/`-joined declared-subagent chain below the member root; "" = the member agent itself. */
  subagent: string;
  /** Files uninstall would delete (from the lock). */
  files: string[];
  /** npm packages uninstall leaves for the reviewer to prune. */
  depsLeft: string[];
  /** The newer catalog version when an update is available, else null. */
  update: string | null;
  /** Current catalog version matches, but the installed lock is missing flattened catalog content. */
  repair: boolean;
  /**
   * Team rows only: the catalog team version to update to when the team row or any of its
   * members' agent templates is behind the catalog, else null. Drives the one-click team update.
   */
  teamUpdate: string | null;
  /** Team rows only: why the team is behind the catalog but can't be updated in one click. */
  teamUpdateBlocked: string | null;
  /** The parent install that owns this bundled template's lifecycle. */
  providedBy: {
    id: string;
    type: TemplateType;
    name: string;
    version: string;
  } | null;
}

/** Resolve the `?env=` param to an environmentId (null == agent-wide), validated. */
function resolveScope(
  raw: string | null,
  envs: Environment[],
): { environmentId: string | null; label: string } {
  if (!raw || raw === ALL)
    return { environmentId: null, label: "All environments" };
  const env = envs.find((e) => e.id === raw);
  return env
    ? { environmentId: env.id, label: env.name }
    : { environmentId: null, label: "All environments" };
}

/**
 * Build install display rows from the effective lock, tagging each with the newer catalog version
 * when one exists. The catalog is optional; when it is unavailable, rows simply show no updates.
 */
function buildInstalls(
  lock: ReturnType<typeof overlayLock>,
  index: { id: string; type: TemplateType; version: string }[],
  resolved: Map<string, ResolvedTemplate>,
  catalogProviders: readonly CatalogProviderEvidence[],
  keep: (member: string | null, subagent: string) => boolean,
  /** Paths that actually exist for the reviewer: the branch tree with staged drafts applied. */
  present: Set<string>,
): InstallDisplay[] {
  const rows: InstallDisplay[] = [];
  const directKeys = new Set(
    lock.installs.map(
      (entry) =>
        `${entry.member ?? "root"}:${entry.subagent ?? ""}:${entry.type}/${entry.id}`,
    ),
  );

  for (const entry of lock.installs) {
    const scope = entry.subagent ?? "";
    if (!keep(entry.member, scope)) continue;
    const row = index.find((r) => r.id === entry.id && r.type === entry.type);
    const template = resolved.get(`${entry.type}/${entry.id}`);
    let update: string | null = null;
    try {
      if (row && semver.gt(row.version, entry.version)) update = row.version;
    } catch {
      update = null;
    }
    const memberRoot = entry.member ? `agents/${entry.member}/agent` : "agent";
    // A declared subagent is its own agent root, so its install's files live under it — but the
    // `harnesst/` platform tree is the DEPLOYMENT's, hence the explicit member root below.
    const root = scope
      ? subagentRootFor(memberRoot, scope.split("/"))
      : memberRoot;
    // `installedFilePath`, not string concatenation: a `harnesst/` file materializes at the
    // PLATFORM root beside the agent root (issue #254), so looking for it inside the agent root
    // would report every install that ships platform code as permanently missing files.
    const expectedFiles = new Set(
      (template?.manifest.files ?? []).map((file) =>
        installedFilePath(root, file, memberRoot),
      ),
    );
    // Deliberately-preserved paths (issue #177) aren't lock-owned but DO exist on disk — count
    // them as present so a registered install isn't flagged as permanently drifted / needing repair.
    const installedFiles = new Set([
      ...entry.files,
      ...(entry.preservedFiles ?? []),
    ]);
    const missingFiles =
      expectedFiles.size > 0 &&
      [...expectedFiles].some((file) => !installedFiles.has(file));
    // Drift the lock alone can't see: a file the install OWNS that is no longer in the tree,
    // because someone (or the assistant) moved, renamed, or deleted it.
    const goneFromDisk = missingOwnedFiles(entry, present).length > 0;
    const expectedIncludes = template?.includes ?? [];
    const installedIncludes = entry.includes ?? [];
    const missingIncludes =
      expectedIncludes.length > 0 &&
      expectedIncludes.some(
        (include) =>
          !installedIncludes.some(
            (installed) =>
              installed.type === include.type &&
              installed.id === include.id &&
              installed.hash === include.hash,
          ),
      );
    let teamUpdate: string | null = null;
    let teamUpdateBlocked: string | null = null;
    if (entry.type === "team" && template) {
      const match = matchTeamRoster(lock, template.manifest);
      if (match.error && !installIsCurrent(entry, template))
        teamUpdateBlocked = match.error;
      const stale =
        !match.error &&
        (!installIsCurrent(entry, template) ||
          match.members.some((m) => {
            const memberTemplate = resolved.get(`agent/${m.agentId}`);
            const installed = findInstall(lock, m.agentId, m.name);
            return (
              !!memberTemplate &&
              !!installed &&
              !installIsCurrent(installed, memberTemplate)
            );
          }));
      if (stale) teamUpdate = template.manifest.version;
    }
    rows.push({
      id: entry.id,
      type: entry.type,
      name: entry.name,
      version: entry.version,
      member: entry.member,
      subagent: scope,
      files: entry.files,
      depsLeft: Object.keys(entry.dependencies ?? {}),
      update,
      repair: !update && (missingFiles || missingIncludes || goneFromDisk),
      teamUpdate,
      teamUpdateBlocked,
      providedBy: null,
    });

    // A bundled template intentionally has no lock row of its own. Project it as a read-only row
    // from the lock's flattened provenance. For older locks, current-catalog membership plus an
    // included path the parent lock owns proves that the parent actually shipped the child.
    const candidates = new Map(
      [...(template?.includes ?? []), ...(entry.includes ?? [])].map(
        (include) => [`${include.type}/${include.id}`, include] as const,
      ),
    );
    for (const include of candidates.values()) {
      const directKey = `${entry.member ?? "root"}:${scope}:${include.type}/${include.id}`;
      if (directKeys.has(directKey)) continue;
      const provider = findTemplateProvider(
        lock,
        include.type,
        include.id,
        entry.member,
        catalogProviders,
        scope,
      );
      if (provider?.install !== entry || provider.via === "direct") continue;
      rows.push({
        id: include.id,
        type: include.type,
        name: include.name,
        version: include.version,
        member: entry.member,
        subagent: scope,
        files: [],
        depsLeft: [],
        update: null,
        repair: false,
        teamUpdate: null,
        teamUpdateBlocked: null,
        providedBy: {
          id: entry.id,
          type: entry.type,
          name: entry.name,
          version: entry.version,
        },
      });
    }
  }
  return rows;
}

/** Every declared target, including nested directories without an agent.ts yet. */
function teamResetTargets(
  roster: { name: string; root: string }[],
  paths: string[],
): ModelResetTarget[] {
  const targets: ModelResetTarget[] = [];
  for (const member of roster) {
    const visit = (root: string, segments: string[]) => {
      targets.push({
        root,
        deploymentRoot: member.root,
        memberName: member.name,
        subagentPath: segments.join("/"),
      });
      for (const name of subagentDirNames(paths, root)) {
        visit(`${root}/subagents/${name}`, [...segments, name]);
      }
    };
    visit(member.root, []);
  }
  return targets;
}

export const loader = (args: LoaderFunctionArgs) =>
  sessionLoader(
    args,
    async ({ auth }): Promise<SettingsView> => {
      const project = requireRepo(
        await requireProject(auth, args.params.projectId, {
          request: args.request,
        }),
      );
      const agentName = agentFromParams(args.params);
      const subSegments = subagentSegmentsFromParams(args.params);
      if (!agentName && !subSegments) {
        const legacy = agentParamRedirect(args.request, project.id);
        if (legacy) throw legacy;
      }
      const repo = { owner: project.repoOwner, repo: project.repoName };
      const [source, drafts] = await Promise.all([
        getAgentSource(project.repoInstallationId, repo),
        listDrafts(project.id),
      ]);
      const { roster, active, isTeam } = await resolveSyncedAgentContext(
        project.id,
        agentName,
        source.paths,
      );
      if (agentName && !active) throw redirect(`/repos/${project.slug}`);
      const draftPaths = drafts.map((d) => ({
        path: d.path,
        content: d.content,
      }));
      // A nested target is re-resolved strictly (exact member, every level must exist) — that
      // resolution IS the authorization for the subagent surface.
      const target = subSegments
        ? (
            await resolveConfigTarget({
              projectId: project.id,
              agentName,
              subSegments,
              source,
              drafts: draftPaths,
            })
          ).target
        : null;
      /** The lock's `subagent` scope for this surface; "" at a member/repo level. */
      const viewedSubagent =
        target?.kind === "subagent" ? target.subagentPath.join("/") : "";
      const level: NavLevel = target
        ? "subagent"
        : agentName
          ? "member"
          : isTeam
            ? "repo"
            : "single";
      // A subagent owns neither the member sections (secrets, rename, danger) nor the repo ones.
      const showMember = level === "member" || level === "single";
      const showRepo = level === "repo" || level === "single";
      const lock = overlayLock(
        source.files["harnesst-lock.json"] ?? null,
        draftPaths,
      );
      // What exists for the reviewer: the branch tree with staged drafts applied. Drafts count in
      // both directions — a freshly-staged install owns files that are still only drafts (its lock
      // draft is already folded into `lock` above), and a staged deletion is a file on its way out.
      const present = new Set(source.paths);
      for (const draft of draftPaths) {
        if (draft.content === null) present.delete(draft.path);
        else present.add(draft.path);
      }
      let index: { id: string; type: TemplateType; version: string }[] = [];
      const resolvedTemplates = new Map<string, ResolvedTemplate>();
      let catalogProviders: CatalogProviderEvidence[] = [];
      if (lock.installs.length > 0) {
        try {
          const catalog = getRuntime().catalog;
          index = (await catalog.index()).templates;
          catalogProviders = await catalogProviderEvidence(catalog, lock);
          await Promise.all(
            lock.installs.map(async (entry) => {
              try {
                const template = await resolveInstalledTemplate(
                  catalog,
                  entry.type,
                  entry.id,
                );
                if (!template) return;
                resolvedTemplates.set(`${entry.type}/${entry.id}`, template);
                await Promise.all(
                  template.includes.map(async (include) => {
                    const key = `${include.type}/${include.id}`;
                    if (resolvedTemplates.has(key)) return;
                    const child = await resolveInstalledTemplate(
                      catalog,
                      include.type,
                      include.id,
                    );
                    if (child) resolvedTemplates.set(key, child);
                  }),
                );
              } catch (error) {
                console.warn(
                  `[settings] catalog template ${entry.type}/${entry.id} unavailable:`,
                  error,
                );
              }
            }),
          );
        } catch (error) {
          console.warn("[settings] catalog index unavailable:", error);
        }
      }

      const workspaceSelection = await getWorkspaceAssistantSelection(
        project.orgId,
      );
      const base: SettingsView = {
        project,
        roster: roster.map((a) => ({ name: a.name })),
        activeAgent: active?.name ?? "",
        isTeam,
        level,
        subagentPath: target?.kind === "subagent" ? target.subagentPath : [],
        member: target?.member ?? active?.name ?? "",
        showMember,
        showRepo,
        canRemoveMember: showMember && isTeam && active?.root !== "agent",
        canRenameMember: showMember && active !== null,
        pendingName: showMember ? (active?.pendingName ?? null) : null,
        model: null,
        effort: null,
        modelInherited: false,
        modelOverridden: false,
        modelSource: null,
        modelInheritedFrom: null,
        hasAgentModule: false,
        modelStaged: false,
        modelLegacy: false,
        modelResetPending: false,
        modelLegacyParent: null,
        workspaceDefaultModel: workspaceSelection.model,
        resetScope: [],
        envs: [],
        scope: { environmentId: null, label: "All environments" },
        secrets: [],
        secretsConfigured: true,
        secretsError: null,
        requiredSecrets: [],
        dismissedSecrets: [],
        requiredSecretNames: [],
        sharedSecrets: [],
        attachments: [],
        repoShared: [],
        installs: buildInstalls(
          lock,
          index,
          resolvedTemplates,
          catalogProviders,
          // The repo level is the whole-repo inventory (rows carry their own scope); every other
          // level shows exactly the surface being viewed, so a member's list is not padded with
          // its subagents' installs and a subagent's list is its own.
          level === "repo"
            ? () => true
            : (member, subagent) =>
                (member === active?.name || (member === null && !isTeam)) &&
                subagent === viewedSubagent,
          present,
        ),
        tokens: [],
        teamMembers: [],
        teamLinks: [],
      };

      if (showRepo && isTeam) {
        const overrides = await listAgentModelOverrides(project.orgId);
        base.resetScope = teamResetTargets(roster, [...present]).map(
          (target) => {
            const memberModule =
              source.files[`${target.deploymentRoot}/agent.ts`] ?? null;
            const resolverName =
              (memberModule && orgResolverAgentName(memberModule)) ||
              target.memberName;
            const ownPath = `${target.root}/agent.ts`;
            const ownModule =
              source.files[ownPath] ??
              drafts.find((draft) => draft.path === ownPath)?.content ??
              null;
            const labels: string[] = [];
            if (
              overrides.some(
                (row) =>
                  row.agentName === resolverName &&
                  row.subagentPath === (target.subagentPath ?? "") &&
                  (row.projectId === project.id || row.projectId === ""),
              )
            )
              labels.push("explicit override");
            if (ownModule && !usesOrgModelResolver(ownModule))
              labels.push("legacy configuration");
            const label = target.subagentPath
              ? `${target.memberName} / ${target.subagentPath}`
              : target.memberName;
            return `${label}${labels.map((state) => ` (${state})`).join("")}`;
          },
        );
      }

      if (showMember && active) {
        const agentTsPath = `${active.root}/agent.ts`;
        const agentTsDraft = drafts.find((d) => d.path === agentTsPath);
        const agentTs =
          agentTsDraft !== undefined
            ? agentTsDraft.content
            : (source.files[agentTsPath] ?? null);
        const committedAgentTs = source.files[agentTsPath] ?? null;
        base.modelResetPending = Boolean(
          agentTsDraft?.content &&
          usesOrgModelResolver(agentTsDraft.content) &&
          committedAgentTs &&
          !usesOrgModelResolver(committedAgentTs),
        );
        const effectiveAgentTs = base.modelResetPending
          ? committedAgentTs
          : agentTs;
        const resolverName = effectiveAgentTs
          ? orgResolverAgentName(effectiveAgentTs)
          : null;
        const [envs, resolved] = await Promise.all([
          listAgentEnvironments(active.id),
          // Scoped to THIS repo (issue #344): another repo in the workspace may hold a
          // same-named agent with its own pin, and that row must not be shown — or cleared —
          // here. A legacy row belonging to no repo still answers.
          resolverName
            ? resolveTargetModel(project.orgId, {
                agentName: resolverName,
                subagentPath: "",
                projectId: project.id,
              }).catch(() => null)
            : Promise.resolve(null),
        ]);
        if (effectiveAgentTs && usesOrgModelResolver(effectiveAgentTs)) {
          // Resolver-backed agents are keyed by the identity embedded in agent.ts. It can differ
          // from a renamed UI roster entry, and using the roster name here makes a successful save
          // appear to snap back to the workspace default after revalidation.
          base.model = resolved?.model ?? null;
          base.effort = resolved?.effort ?? null;
          base.modelInherited =
            resolved === null || resolved.source === "workspace-default";
          base.modelOverridden = resolved?.source === "override";
          base.modelSource = resolved?.source ?? "workspace-default";
        } else if (effectiveAgentTs) {
          // Legacy agents still carry their model in repo content. A staged draft wins over the
          // branch copy so Settings reflects a successful save immediately.
          base.modelLegacy = true;
          base.model = readModel(effectiveAgentTs);
          base.effort = readReasoningEffort(effectiveAgentTs);
        }
        const agentTsStaged =
          agentTsDraft !== undefined && agentTsDraft.content !== null;
        base.hasAgentModule =
          source.paths.includes(agentTsPath) || agentTsStaged;
        base.modelStaged = agentTsStaged;
        base.envs = envs;
        base.scope = resolveScope(
          new URL(args.request.url).searchParams.get("env"),
          envs,
        );
        try {
          // Every row across all envs — the card filters client-side by env pill (§6/§7) —
          // plus the shared/attachment/dismissal state the four card groups render from.
          const [secrets, shared, attachments, dismissedNames] =
            await Promise.all([
              listAgentSecretRows(project.id, active.id),
              listSharedSecrets(project.id),
              listAttachments(active.id),
              listDismissedRequirements(active.id),
            ]);
          base.secrets = secrets;
          base.sharedSecrets = shared.map((s) => ({
            key: s.key,
            environmentId: s.environmentId,
            fingerprint: s.fingerprint,
            updatedAt: s.updatedAt,
            sandboxExposed: s.sandboxExposed,
          }));
          base.attachments = attachments;

          // Required rows (§9): lock entries owned by this member, minus set/attached/dismissed.
          const lockSecrets = lockSecretsForMember(lock, active.name, isTeam);
          const computed = computeRequiredSecrets({
            lockSecrets,
            setNames: secrets.map((s) => s.key),
            attachedNames: attachments.map((a) => a.key),
            dismissedNames,
          });
          base.requiredSecrets = computed.missing;
          base.dismissedSecrets = computed.dismissed;
          base.requiredSecretNames = computed.all.map((r) => r.name);
        } catch (error) {
          base.secretsConfigured = false;
          base.secretsError = (error as Error).message;
        }
      }
      if (level === "subagent" && target) {
        // A subagent's model target is keyed by the MEMBER's resolver identity plus this
        // subagent's own path — exactly the key `stageModelChange` writes — and resolves through
        // the inheritance chain, so the UI can say WHICH level the current selection comes from.
        const fileAt = (path: string) => {
          const draft = drafts.find((d) => d.path === path);
          return draft !== undefined
            ? draft.content
            : (source.files[path] ?? null);
        };
        const memberModule = fileAt(`${target.deploymentRoot}/agent.ts`);
        const ownPath = `${target.root}/agent.ts`;
        const ownModule = fileAt(ownPath);
        const resolverName =
          (memberModule ? orgResolverAgentName(memberModule) : null) ??
          (ownModule ? orgResolverAgentName(ownModule) : null);
        const subagentPath =
          target.kind === "subagent" ? target.subagentPath.join("/") : "";
        const resolved = resolverName
          ? await resolveTargetModel(project.orgId, {
              agentName: resolverName,
              subagentPath,
              projectId: project.id,
            }).catch(() => null)
          : null;
        base.hasAgentModule = ownModule !== null;
        base.modelStaged = drafts.some(
          (d) => d.path === ownPath && d.content !== null,
        );
        const committedOwnModule = source.files[ownPath] ?? null;
        base.modelResetPending = Boolean(
          base.modelStaged &&
          ownModule &&
          usesOrgModelResolver(ownModule) &&
          committedOwnModule &&
          !usesOrgModelResolver(committedOwnModule),
        );
        const effectiveOwnModule = base.modelResetPending
          ? committedOwnModule
          : ownModule;
        // A missing module inherits eve's nearest authored ancestor, which may still contain a
        // literal choice outside the workspace resolver. Do not present a nonexistent default.
        let legacyParentModule: string | null = null;
        let foundAncestor = false;
        const segments = target.kind === "subagent" ? target.subagentPath : [];
        for (let depth = segments.length - 1; depth >= 0; depth--) {
          const ancestorPath = `${subagentRootFor(target.deploymentRoot, segments.slice(0, depth))}/agent.ts`;
          const ancestorModule = source.files[ancestorPath] ?? null;
          if (!ancestorModule) continue;
          if (!usesOrgModelResolver(ancestorModule)) {
            base.modelLegacyParent = [
              target.member,
              ...segments.slice(0, depth),
            ].join(" / ");
            base.modelInheritedFrom = segments.slice(0, depth).join("/");
            if (
              !foundAncestor &&
              (effectiveOwnModule === null ||
                (committedOwnModule === null && base.modelStaged))
            ) {
              legacyParentModule = ancestorModule;
              if (ownModule && usesOrgModelResolver(ownModule))
                base.modelResetPending = true;
            }
            break;
          }
          foundAncestor = true;
        }
        if (legacyParentModule) {
          base.modelLegacy = true;
          base.modelInherited = true;
          base.model = readModel(legacyParentModule);
          base.effort = readReasoningEffort(legacyParentModule);
        } else if (
          effectiveOwnModule &&
          !usesOrgModelResolver(effectiveOwnModule)
        ) {
          base.modelLegacy = true;
          base.model = readModel(effectiveOwnModule);
          base.effort = readReasoningEffort(effectiveOwnModule);
        } else {
          base.model = resolved?.model ?? null;
          base.effort = resolved?.effort ?? null;
          base.modelSource = resolved?.source ?? "workspace-default";
          if (!base.modelLegacyParent)
            base.modelInheritedFrom = resolved?.inheritedFrom ?? null;
          base.modelOverridden = resolved?.source === "override";
          base.modelInherited =
            resolved === null || resolved.source !== "override";
        }
      }
      if (showRepo) {
        // Shared Secrets section (§8) — visible for team AND single-agent repos (a team of
        // one still benefits when it grows). Usage rows carry each member's per-attachment
        // sandbox flag and whether its templates require the name (delete blast radius).
        try {
          const [shared, attachmentRows] = await Promise.all([
            listSharedSecrets(project.id),
            listSharedAttachments(project.id),
          ]);
          const requiredByMember = new Map(
            roster.map((a) => [
              a.name,
              new Set(
                lockSecretsForMember(lock, a.name, isTeam).flatMap((e) =>
                  e.secrets.map((s) => s.name),
                ),
              ),
            ]),
          );
          base.repoShared = shared.map((s) => ({
            key: s.key,
            environmentId: s.environmentId,
            fingerprint: s.fingerprint,
            updatedAt: s.updatedAt,
            sandboxExposed: s.sandboxExposed,
            usedBy: attachmentRows.reduce<RepoSharedSecret["usedBy"]>(
              (used, a) => {
                if (a.key === s.key) {
                  used.push({
                    agentName: a.agentName,
                    sandboxExposed: a.sandboxExposed,
                    requiredByTemplate:
                      requiredByMember.get(a.agentName)?.has(s.key) ?? false,
                  });
                }
                return used;
              },
              [],
            ),
          }));
        } catch (error) {
          console.warn("[settings] shared secrets unavailable:", error);
        }
        const tokens = await listIngestTokens(project.id);
        base.tokens = tokens.map((t) => ({
          id: t.id,
          name: t.name,
          createdAt: new Date(t.createdAt).toISOString(),
          lastUsedAt: t.lastUsedAt
            ? new Date(t.lastUsedAt).toISOString()
            : null,
        }));
        // Team collaboration matrix (D4): only meaningful with more than one member.
        if (isTeam && roster.length > 1) {
          base.teamMembers = roster.map((a) => ({ id: a.id, name: a.name }));
          const links = await getRuntime().data.agentLinks.listByProject(
            project.id,
          );
          base.teamLinks = links.map((l) => ({
            fromAgentId: l.fromAgentId,
            toAgentId: l.toAgentId,
            enabled: l.enabled,
          }));
        }
      }
      return base;
    },
    { ensureSignedIn: true },
  );

export async function action(args: ActionFunctionArgs) {
  const auth = await getSessionAuth(args);
  if (!auth.user) throw redirect("/login");
  const project = requireRepo(
    await requireProject(auth, args.params.projectId),
  );
  const form = await args.request.formData();
  const intent = String(form.get("intent") ?? "");
  const back = `${subagentContextPath(
    project.slug,
    agentFromParams(args.params),
    subagentSegmentsFromParams(args.params) ?? [],
  )}/settings`;
  const repo = { owner: project.repoOwner, repo: project.repoName };

  // A subagent's Settings page owns exactly one thing: its model. Every other intent here belongs
  // to the MEMBER or the REPO (secrets, tokens, marketplace, rename, remove, delete-repository),
  // and the surface never renders them at a nested target — so a hand-crafted POST to a `/sub/`
  // settings URL is refused BEFORE dispatch rather than silently executing against the member
  // (issue #344).
  if (
    subagentSegmentsFromParams(args.params) &&
    !SUBAGENT_INTENTS.has(intent)
  ) {
    throw data("That action is not available on a subagent.", { status: 404 });
  }

  try {
    // ── Repository identity: instant harnesst-only display name + canonical URL slug ──
    if (intent === "rename-repo") {
      const result = await renameProject(project.id, {
        name: String(form.get("name") ?? ""),
        slug: String(form.get("slug") ?? ""),
      });
      if (!result.ok) return { renameErrors: { [result.field]: result.error } };
      throw redirect(
        `/repos/${result.project.slug}/settings?repository-renamed=1`,
      );
    }

    // ── Model: stage agent.ts for the active member (same rails as every edit) ──
    if (intent === "set-model") {
      const model = String(form.get("model") ?? "").trim();
      if (!model) return { error: "Pick or enter a model." };
      const effortValue = String(form.get("effort") ?? "").trim();
      const effort =
        effortValue && isReasoningEffort(effortValue) ? effortValue : null;
      if (effortValue && !effort)
        return { error: "Choose a valid reasoning effort." };
      // The target is the URL's — a posted member name would let one agent's Settings write
      // another's model (and a subagent's page must key the row by its own path).
      const { active, target } = await resolveRouteTarget(project, args.params);
      const result = await stageModelChange({
        project,
        root: target.root,
        deploymentRoot: target.deploymentRoot,
        subagentPath:
          target.kind === "subagent" ? target.subagentPath.join("/") : "",
        memberName: active.name,
        model,
        effort,
        createdBy: auth.user.id,
      });
      if (!result.ok) return { error: result.error };
      return {
        ok: true as const,
        mode: result.mode,
        upgraded: result.upgraded ?? false,
      };
    }

    if (intent === "reset-all-model-defaults") {
      if (agentFromParams(args.params)) {
        return { error: "Reset the whole team from team settings." };
      }
      const source = await fetchAgentSource(project.repoInstallationId, repo);
      const { roster, isTeam } = await resolveSyncedAgentContext(
        project.id,
        null,
        source.paths,
      );
      if (!isTeam)
        return { error: "This action is only available in team settings." };
      return resetModelsToWorkspaceDefault({
        project,
        targets: teamResetTargets(roster, source.paths),
        createdBy: auth.user.id,
        originUrl: back,
      });
    }

    if (intent === "reset-model-default" || intent === "clear-model-override") {
      const { active, target } = await resolveRouteTarget(project, args.params);
      return resetModelsToWorkspaceDefault({
        project,
        targets: [
          {
            root: target.root,
            deploymentRoot: target.deploymentRoot,
            memberName: active.name,
            subagentPath:
              target.kind === "subagent" ? target.subagentPath.join("/") : "",
          },
        ],
        createdBy: auth.user.id,
        originUrl: back,
      });
    }

    // ── Marketplace installs: update / uninstall stage reviewable repo changes ──
    if (intent === "update-install") {
      const type = String(form.get("type") ?? "") as TemplateType;
      const id = String(form.get("id") ?? "");
      const member = String(form.get("member") ?? "") || null;
      const mode =
        String(form.get("mode") ?? "") === "repair" ? "repaired" : "updated";
      if (!type || !id) return { error: "Missing install to update." };
      // Actions read raw — a stale read merged into a write could clobber newer content.
      const [template, source, drafts] = await Promise.all([
        resolveInstalledTemplate(getRuntime().catalog, type, id),
        fetchAgentSource(project.repoInstallationId, repo),
        listDrafts(project.id),
      ]);
      if (!template)
        return {
          error:
            "This installed template is no longer available in the catalog.",
        };
      const { roster, active, isTeam } = await resolveSyncedAgentContext(
        project.id,
        member,
        source.paths,
      );
      requireActiveAgent(active, project.id);
      const draftPaths = drafts.map((d) => ({
        path: d.path,
        content: d.content,
      }));
      // Where the FILES land comes from the URL, never the form: a declared subagent is its own
      // agent root, and re-resolving the chain here re-runs the existence check that authorizes
      // that surface. The form still names the member, so refuse a cross-member post outright.
      const subSegments = subagentSegmentsFromParams(args.params);
      const target = subSegments
        ? (
            await resolveConfigTarget({
              projectId: project.id,
              agentName: agentFromParams(args.params),
              subSegments,
              source,
              drafts: draftPaths,
            })
          ).target
        : null;
      if (target && target.member !== active.name) {
        return { error: "That install belongs to a different member." };
      }
      // The member owns package.json and the platform tree. Eve sandbox config belongs to the
      // exact agent root and is handled by the planner.
      const deploymentRoot = active.root;
      const urlSubagent =
        target?.kind === "subagent" ? target.subagentPath.join("/") : "";
      const lock = overlayLock(
        source.files["harnesst-lock.json"] ?? null,
        draftPaths,
      );
      // Scope comes only from the validated route. Historical malformed rows are repaired by
      // editing the lock explicitly; the planner blocks rather than inferring and relocating them.
      const subagentPath = urlSubagent;
      const configRoot = target?.root ?? deploymentRoot;
      // A staged package.json draft wins over the branch copy — otherwise a second staged
      // install/update could silently drop dependencies added by the first.
      const pkgPath = packageJsonPathForRoot(deploymentRoot);
      const pkgDraft = drafts.find((d) => d.path === pkgPath);
      const packageJson =
        pkgDraft !== undefined
          ? pkgDraft.content
          : await readAgentFile(project.repoInstallationId, repo, pkgPath);
      let installModel: string | null = null;
      let installEffort: ReasoningEffort | null = null;
      if (template.manifest.type === "agent") {
        ({ model: installModel, effort: installEffort } =
          await resolveInstallModel(project.orgId, active.name));
        if (!installModel) {
          return {
            error:
              "Choose a connected workspace default model before updating this agent template.",
          };
        }
      }
      const installTarget = {
        kind: "member" as const,
        memberName: member,
        resolverAgentName: active.name,
        root: configRoot,
        deploymentRoot,
        subagentPath,
      };
      const existing = findInstallAtTarget(lock, id, installTarget);
      const authSelections: Record<string, string[]> = {};
      const capabilitySelections: Record<string, string[]> = {};
      for (const auth of existing?.auth ?? []) {
        if (auth.scopeGroups) {
          authSelections[auth.provider] = selectedGroupIds(auth);
        }
        if (auth.capabilityGroups) {
          capabilitySelections[auth.provider] =
            selectedCapabilityGroupIds(auth);
        }
      }
      const plan = planInstall({
        template,
        registry: catalogLocator(),
        repoPaths: source.paths,
        drafts: draftPaths,
        packageJson,
        lock,
        catalogProviders: await catalogProviderEvidence(
          getRuntime().catalog,
          lock,
        ),
        rosterNames: roster.map((a) => a.name),
        model: installModel,
        effort: installEffort,
        authSelections,
        capabilitySelections,
        target: installTarget,
      });
      if (plan.conflicts.length > 0) {
        return {
          error: `Update blocked — these files were changed locally:\n${plan.conflicts.join("\n")}`,
        };
      }
      await Promise.all(
        plan.writes.map((w) =>
          stageDraft({
            projectId: project.id,
            path: w.path,
            content: w.content,
            createdBy: auth.user.id,
          }),
        ),
      );
      if (plan.deletions.length > 0) {
        await stageDeletions({
          projectId: project.id,
          paths: plan.deletions,
          createdBy: auth.user.id,
        });
      }
      throw redirect(`${back}?${mode}=${encodeURIComponent(id)}`);
    }
    // One click for a whole team: every stale member's agent template plus the team row, staged
    // as one change-set. Roster changes (a role added, dropped or re-templated) are refused.
    if (intent === "update-team") {
      const id = String(form.get("id") ?? "");
      if (!id) return { error: "Missing team to update." };
      const catalog = getRuntime().catalog;
      const [team, source, drafts] = await Promise.all([
        resolveInstalledTemplate(catalog, "team", id),
        fetchAgentSource(project.repoInstallationId, repo),
        listDrafts(project.id),
      ]);
      if (!team)
        return {
          error: "This team template is no longer available in the catalog.",
        };
      const { roster } = await resolveSyncedAgentContext(
        project.id,
        null,
        source.paths,
      );
      const draftPaths = drafts.map((d) => ({
        path: d.path,
        content: d.content,
      }));
      const lock = overlayLock(
        source.files["harnesst-lock.json"] ?? null,
        draftPaths,
      );
      const match = matchTeamRoster(lock, team.manifest);
      if (match.error) return { error: match.error };
      const agentsByName = new Map(roster.map((a) => [a.name, a]));
      const draftsByPath = new Map(drafts.map((d) => [d.path, d]));
      const members: TeamUpdateMemberInput[] = [];
      for (const m of match.members) {
        const agent = agentsByName.get(m.name);
        if (!agent)
          return {
            error: `${m.name} is on the team's roster but not in the repository.`,
          };
        const template = await resolveInstalledTemplate(
          catalog,
          "agent",
          m.agentId,
        );
        if (!template)
          return {
            error: `${m.name}'s agent template (${m.agentId}) is no longer available in the catalog.`,
          };
        // A member already on the catalog version is left alone, so it must not need a usable
        // model (or anything else) for the stale members to update.
        const installed = findInstall(lock, m.agentId, m.name);
        if (installed && installIsCurrent(installed, template)) continue;
        const pkgPath = packageJsonPathForRoot(agent.root);
        const pkgDraft = draftsByPath.get(pkgPath);
        const packageJson =
          pkgDraft !== undefined
            ? pkgDraft.content
            : await readAgentFile(project.repoInstallationId, repo, pkgPath);
        const { model, effort } = await resolveInstallModel(
          project.orgId,
          agent.name,
        );
        if (!model)
          return {
            error: `Choose a connected workspace default model before updating ${m.name}.`,
          };
        members.push({
          role: m.role,
          name: m.name,
          template,
          root: agent.root,
          packageJson,
          model,
          effort,
        });
      }
      const plan = planTeamUpdate({
        team,
        members,
        registry: catalogLocator(),
        repoPaths: source.paths,
        drafts: draftPaths,
        lock,
        catalogProviders: await catalogProviderEvidence(catalog, lock),
        rosterNames: roster.map((a) => a.name),
      });
      if (plan.conflicts.length > 0) {
        return {
          error: `Team update blocked; nothing was staged:\n${plan.conflicts.join("\n")}`,
        };
      }
      // All-or-nothing, against the drafts the plan was made from: a partial stage would leave the
      // lock saying a member is current while its files are not, and a retry would skip it.
      const staged = await getRuntime().data.drafts.compareAndStage(
        project.id,
        drafts,
        [
          ...plan.writes.map((w) => ({ path: w.path, content: w.content })),
          ...plan.deletions.map((path) => ({ path, content: null })),
        ].map((w) => ({
          projectId: project.id,
          agentId: agentForPath(roster, w.path)?.id ?? null,
          path: w.path,
          content: w.content,
          createdBy: auth.user.id,
        })),
      );
      if (staged === null)
        return {
          error:
            "Saved changes changed while preparing the team update. Nothing was staged; try again.",
        };
      throw redirect(`${back}?updated=${encodeURIComponent(id)}`);
    }
    if (intent === "uninstall") {
      const id = String(form.get("id") ?? "");
      let member = String(form.get("member") ?? "") || null;
      let subagentPath = String(form.get("subagent") ?? "");
      if (!id) return { error: "Missing install to remove." };
      const [source, drafts] = await Promise.all([
        fetchAgentSource(project.repoInstallationId, repo),
        listDrafts(project.id),
      ]);
      const draftPaths = drafts.map((d) => ({
        path: d.path,
        content: d.content,
      }));
      const lock = overlayLock(
        source.files["harnesst-lock.json"] ?? null,
        draftPaths,
      );
      const routeAgent = agentFromParams(args.params);
      const routeSubagents = subagentSegmentsFromParams(args.params);
      if (routeAgent !== null || routeSubagents !== null) {
        const route = await resolveConfigTarget({
          projectId: project.id,
          agentName: routeAgent,
          subSegments: routeSubagents,
          source,
          drafts: draftPaths,
        });
        member = route.isTeam ? route.active.name : null;
        subagentPath =
          route.target.kind === "subagent"
            ? route.target.subagentPath.join("/")
            : "";
      }
      const plan = planUninstall({
        lock,
        id,
        memberName: member,
        subagentPath,
        repoPaths: source.paths,
      });
      if (plan.notFound) {
        return { error: "That install isn't recorded in harnesst-lock.json." };
      }
      if (plan.deletions.length > 0) {
        await stageDeletions({
          projectId: project.id,
          paths: plan.deletions,
          createdBy: auth.user.id,
        });
      }
      await Promise.all(
        plan.writes.map((write) =>
          stageDraft({
            projectId: project.id,
            path: write.path,
            content: write.content,
            createdBy: auth.user.id,
          }),
        ),
      );
      throw redirect(`${back}?uninstalled=${encodeURIComponent(id)}`);
    }

    // ── Secrets (per-member + per-environment; values write-only) ──
    // All secret mutations are fetcher-JSON: NO redirect (kills the full-page-reload jank,
    // gripes #1–#3). The decisions live in ~/project/secrets.server (unit-tested); this branch
    // only parses the form and resolves the member + environment scope.
    if (SECRET_INTENTS.has(intent)) {
      // shared-* intents address the project-level scope; member intents resolve the agent.
      let agentId: string | null = null;
      let environmentId: string | null = null;
      if (!intent.startsWith("shared-")) {
        const { active } = await resolveAgentContext(
          project.id,
          String(form.get("agent") ?? "") || null,
        );
        requireActiveAgent(active, project.id);
        const envs = await listAgentEnvironments(active.id);
        agentId = active.id;
        environmentId = resolveScope(
          String(form.get("env") ?? ALL),
          envs,
        ).environmentId;
      }
      return handleSecretIntent(
        {
          intent: intent as SecretIntentInput["intent"],
          projectId: project.id,
          agentId,
          environmentId,
          key: String(form.get("key") ?? ""),
          value: form.has("value") ? String(form.get("value")) : undefined,
          // `exposed` present → set atomically at creation (gripe #3); absent → untouched.
          exposed: form.has("exposed")
            ? form.get("exposed") === "1"
            : undefined,
          dismissed: form.has("dismissed")
            ? form.get("dismissed") === "1"
            : undefined,
          userId: auth.user.id,
        },
        { secrets: getRuntime().secrets },
      );
    }

    // ── Team collaboration matrix: toggle a directed can-ask override (D4) ──
    // Default-allow: an absent row = allowed; unchecking writes enabled=false. JSON in/out
    // (fetcher), so a toggle never navigates. Both members are validated against the roster.
    if (intent === "link-toggle") {
      const fromAgentId = String(form.get("from") ?? "");
      const toAgentId = String(form.get("to") ?? "");
      const enabled = form.get("enabled") === "1";
      if (!fromAgentId || !toAgentId || fromAgentId === toAgentId) {
        return { error: "Pick two different agents." };
      }
      const { roster } = await resolveAgentContext(project.id, null);
      const ids = new Set(roster.map((a) => a.id));
      if (!ids.has(fromAgentId) || !ids.has(toAgentId)) {
        return { error: "Unknown agent." };
      }
      await getRuntime().data.agentLinks.set({
        projectId: project.id,
        fromAgentId,
        toAgentId,
        enabled,
      });
      return { ok: true as const };
    }

    // ── Member danger zone: remove agent (saves the deletion of its directory) ──
    // The deletion is SAVED as drafts (§2.4: structural operations save their full file set in
    // one action); the header Publish control takes it live, and the roster row goes when the
    // publish's roster sync sees the directory gone.
    if (intent === "remove-member") {
      const name = String(form.get("name") ?? "");
      const { roster } = await resolveAgentContext(project.id, null);
      const member = roster.find((a) => a.name === name);
      if (!member || member.root === "agent") {
        return { error: "Only agents (agents/<name>/) can be removed." };
      }
      const source = await fetchAgentSource(project.repoInstallationId, repo);
      const memberDir = `agents/${name}/`;
      const paths = source.paths.filter((p) => p.startsWith(memberDir));
      if (paths.length === 0)
        return { error: `No files found under ${memberDir}.` };
      await stageDeletions({
        projectId: project.id,
        paths,
        createdBy: auth.user.id,
      });
      // Keep the team layout detectable when the last member goes: the marker README says
      // "this repo is a team" even with zero agents/ directories.
      if (!source.paths.includes(EMPTY_TEAM_MARKER)) {
        await stageDraft({
          projectId: project.id,
          path: EMPTY_TEAM_MARKER,
          content:
            "# Agents\n\nAdd each agent under `agents/<name>/` as a complete eve project.\n",
          createdBy: auth.user.id,
        });
      }
      return { ok: true as const, removalSaved: name };
    }

    // ── Member: rename agent ──
    // Root single-agent: the name is decoupled from the directory, so the rename is INSTANT (a
    // DB update, no repo change). Team member: the name IS the `agents/<name>/` directory, so
    // the rename SAVES the full directory move as drafts (§2.4: structural operations save
    // their file set in one action) and the Publish pipeline lands it; the roster sync maps the
    // row in place (pendingName) once the published tree shows the new directory.
    if (intent === "rename-member") {
      const newName = slugifyResourceName(String(form.get("name") ?? ""));
      if (!newName) return { error: "New name is required." };
      if (newName === "assistant") {
        return {
          error: `"assistant" is reserved for harnesst's built-in assistant — pick another name.`,
        };
      }
      const { roster, active } = await resolveAgentContext(
        project.id,
        String(form.get("agent") ?? "") || null,
      );
      requireActiveAgent(active, project.id);
      if (newName === active.name) {
        return { error: "That's already this agent's name." };
      }
      // Collide against both live roster names and any other member's pending rename target.
      const taken = roster.some(
        (a) =>
          a.id !== active.id &&
          (a.name === newName || a.pendingName === newName),
      );
      if (taken) {
        return { error: `An agent named "${newName}" already exists.` };
      }
      const drafts = await listDrafts(project.id);
      if (active.pendingName) {
        // A saved rename is still waiting to publish. If its saved files were discarded, the
        // mark is stale — clear it and let this rename proceed; otherwise the earlier rename
        // must publish (or be discarded) first.
        const pendingDir = `agents/${active.pendingName}/`;
        const stillSaved = drafts.some(
          (d) => d.path.startsWith(pendingDir) && d.content !== null,
        );
        if (stillSaved) {
          return {
            error: `A rename to "${active.pendingName}" is already saved — publish it, or discard its saved changes, then rename again.`,
          };
        }
        await getRuntime().data.agents.setPendingName(active.id, null);
      }

      // Root single-agent: rename in place, no repo change.
      if (active.root === "agent") {
        await getRuntime().data.agents.rename(active.id, {
          name: newName,
          root: "agent",
        });
        return { ok: true as const, renamed: newName };
      }

      // Team member: save the whole `agents/<old>/` → `agents/<new>/` move as drafts. A saved
      // edit under the old directory rides along (its content moves, its old path deletes) —
      // the publish must land the tree the user last saw, not the repo's stale copy.
      const oldName = active.name;
      const source = await fetchAgentSource(project.repoInstallationId, repo);
      const oldDir = `agents/${oldName}/`;
      const newDir = `agents/${newName}/`;
      const draftByPath = new Map(drafts.map((d) => [d.path, d]));
      const oldPaths = new Set(
        source.paths.filter((p) => p.startsWith(oldDir)),
      );
      for (const d of drafts) {
        if (!d.path.startsWith(oldDir)) continue;
        // A saved deletion stays a deletion at the old path; everything else moves.
        if (d.content === null) oldPaths.delete(d.path);
        else oldPaths.add(d.path);
      }
      if (oldPaths.size === 0) {
        return { error: `No files found under ${oldDir}.` };
      }
      const paths = [...oldPaths];
      const contents = await Promise.all(
        paths.map(
          (p) =>
            draftByPath.get(p)?.content ??
            readAgentFile(project.repoInstallationId, repo, p),
        ),
      );
      const moves: { from: string; content: string }[] = [];
      paths.forEach((p, i) => {
        const content = contents[i];
        if (content === null) return; // unreadable/binary — leave it in place.
        // The member package.json carries `"name": "<member>"` — retarget it to the new name.
        let destContent = content;
        if (p === `${oldDir}package.json`) {
          try {
            const pkg = JSON.parse(content);
            pkg.name = newName;
            destContent = JSON.stringify(pkg, null, 2) + "\n";
          } catch {
            // Leave a malformed package.json as-is; it shows in the publish panel's diff.
          }
        }
        moves.push({ from: p, content: destContent });
      });

      // Mark the rename in-flight BEFORE saving the file set: if saving dies halfway, the mark
      // plus the partial drafts are recoverable (publish the rest, or discard — the stale-mark
      // self-heal above clears a mark whose saved files are gone).
      await getRuntime().data.agents.setPendingName(active.id, newName);
      for (const move of moves) {
        await stageDraft({
          projectId: project.id,
          path: `${newDir}${move.from.slice(oldDir.length)}`,
          content: move.content,
          createdBy: auth.user.id,
        });
      }
      await stageDeletions({
        projectId: project.id,
        paths: moves.map((m) => m.from),
        createdBy: auth.user.id,
      });

      // harnesst-lock.json lives at the repo root: retag this member's installs old → new. Overlay
      // any saved lock draft so an unpublished install/uninstall isn't clobbered.
      const lockRaw =
        draftByPath.get("harnesst-lock.json")?.content ??
        source.files["harnesst-lock.json"] ??
        null;
      if (lockRaw) {
        const rewritten = renameMember(
          overlayLock(lockRaw, []),
          oldName,
          newName,
        );
        if (rewritten.changed) {
          await stageDraft({
            projectId: project.id,
            path: "harnesst-lock.json",
            content: serializeLock(rewritten.lock),
            createdBy: auth.user.id,
          });
        }
      }
      return { ok: true as const, renameSaved: newName };
    }

    // ── Repo: ingest tokens ──
    if (intent === "create-token") {
      const token = await createIngestToken(
        project.id,
        String(form.get("name") || "ingest"),
      );
      return { ok: true as const, token };
    }

    // ── Repo danger zone: full harnesst-side teardown ──
    if (intent === "delete-repository") {
      const confirm = String(form.get("confirm") ?? "");
      if (confirm !== project.name) {
        return {
          error: `Type the repository name ("${project.name}") to confirm.`,
        };
      }
      await deleteRepository({
        projectId: project.id,
        createdBy: auth.user.id,
      });
      throw redirect("/dashboard");
    }

    return { error: "Unknown action." };
  } catch (error) {
    if (error instanceof Response) throw error;
    return { error: (error as Error).message };
  }
}

export function meta() {
  return [{ title: "Settings · harnesst" }];
}

export default function Settings({
  loaderData,
  actionData,
}: Route.ComponentProps) {
  const {
    project,
    roster,
    activeAgent,
    isTeam,
    level,
    subagentPath,
    member,
    showMember,
    showRepo,
    canRemoveMember,
    canRenameMember,
    pendingName,
  } = loaderData;
  const publishHref = usePublishHref();
  const nested = level === "subagent";
  // The member segment survives at a nested level — the subagent lives inside the member's URL.
  const memberSegment =
    level === "member" || (nested && isTeam) ? activeAgent : null;
  const base = subagentContextPath(project.slug, memberSegment, subagentPath);
  const [params] = useSearchParams();
  const justUpdated = params.get("updated");
  const justRepaired = params.get("repaired");
  const justUninstalled = params.get("uninstalled");
  const repositoryRenamed = params.get("repository-renamed");
  const newToken =
    actionData && "token" in actionData
      ? (actionData.token as string | null)
      : null;
  const renameSaved =
    actionData && "renameSaved" in actionData
      ? (actionData.renameSaved as string)
      : null;
  const removalSaved =
    actionData && "removalSaved" in actionData
      ? (actionData.removalSaved as string)
      : null;
  const renamed =
    actionData && "renamed" in actionData
      ? (actionData.renamed as string)
      : null;
  const navigation = useNavigation();
  const deletingRepository =
    navigation.state !== "idle" &&
    navigation.formData?.get("intent") === "delete-repository";

  return (
    <AppShell nav={<AgentNav base={base} level={level} />}>
      <PageHeader
        icon={Settings2}
        accent="brand"
        title={
          nested
            ? `Settings — ${subagentPath[subagentPath.length - 1]}`
            : level === "member"
              ? `Settings — ${activeAgent}`
              : "Settings"
        }
        description={
          nested
            ? `This subagent's own model selection. Everything else — secrets, deployment, publishing — belongs to ${member}.`
            : level === "repo"
              ? "Repository-wide configuration. Each agent's model and secrets live in the agent's own Settings."
              : showRepo
                ? "This agent's runtime configuration and the repository connection."
                : "This agent's runtime configuration — model, credentials, and team collaboration."
        }
      />
      {(level === "member" || level === "single") && (
        <AgentSettingsTabs base={base} active="general" />
      )}

      {actionData && "error" in actionData && actionData.error && (
        <Alert variant="destructive" className="mb-6">
          <AlertTitle>Something went wrong</AlertTitle>
          <AlertDescription className="whitespace-pre-wrap">
            {actionData.error}
          </AlertDescription>
        </Alert>
      )}
      {deletingRepository && (
        <Alert className="mb-6">
          <AlertTitle>Deleting repository</AlertTitle>
          <AlertDescription>
            Cleaning up deployments and harnesst data. This can take a few
            minutes; you&apos;ll be sent back to the Dashboard when it finishes.
          </AlertDescription>
        </Alert>
      )}
      {repositoryRenamed && (
        <Alert className="mb-6">
          <AlertTitle>Repository details updated</AlertTitle>
          <AlertDescription>
            The harnesst name and canonical URL are now up to date. The GitHub
            repository was not changed.
          </AlertDescription>
        </Alert>
      )}
      {renamed && (
        <Alert className="mb-6">
          <AlertTitle>Renamed to {renamed}</AlertTitle>
          <AlertDescription>
            This agent&rsquo;s name is updated across harnesst.
          </AlertDescription>
        </Alert>
      )}
      {renameSaved && (
        <Alert className="mb-6">
          <AlertTitle>Rename to {renameSaved} saved</AlertTitle>
          <AlertDescription>
            The directory move is saved with your other changes — nothing is
            renamed until you publish.{" "}
            <Link
              to={publishHref}
              className="font-medium underline underline-offset-4"
            >
              Review &amp; publish →
            </Link>
          </AlertDescription>
        </Alert>
      )}
      {removalSaved && (
        <Alert className="mb-6">
          <AlertTitle>Removal of {removalSaved} saved</AlertTitle>
          <AlertDescription>
            The deletion is saved with your other changes — nothing is removed
            until you publish.{" "}
            <Link
              to={publishHref}
              className="font-medium underline underline-offset-4"
            >
              Review &amp; publish →
            </Link>
          </AlertDescription>
        </Alert>
      )}
      {(justUpdated || justRepaired || justUninstalled) && (
        <Alert className="mb-6">
          <AlertTitle>
            {justUpdated
              ? `${justUpdated} update saved`
              : justRepaired
                ? `${justRepaired} repair saved`
                : `${justUninstalled} uninstall saved`}
          </AlertTitle>
          <AlertDescription>
            These changes are saved with your other changes — nothing goes live
            until you publish.{" "}
            <Link
              to={publishHref}
              className="font-medium underline underline-offset-4"
            >
              Review &amp; publish →
            </Link>
          </AlertDescription>
        </Alert>
      )}

      {isTeam && roster.length === 0 && (
        <div className="mb-10">
          <EmptyTeamState agentsHref={`/repos/${project.slug}`} />
        </div>
      )}

      <div className="space-y-10">
        {loaderData.requiredSecretNames.includes("LEDGER_ACTOR_KEY") && (
          <Alert>
            <AlertTitle>Ledger bundle installation</AlertTitle>
            <AlertDescription>
              Harnesst supplies the ledger connection and team credentials
              during installation.{" "}
              <Link className="underline" to={`/repos/${project.slug}/setup`}>
                Continue setup
              </Link>
            </AlertDescription>
          </Alert>
        )}
        {(showMember || nested) && <ModelSection loaderData={loaderData} />}
        {showRepo && isTeam && roster.length > 0 && (
          <section>
            <SectionHeader icon={Cpu} accent="blue" title="Team models" />
            <p className="mb-3 text-sm text-muted-foreground">
              Reset every team member and declared subagent to live workspace
              inheritance. This clears their model and reasoning overrides.
            </p>
            <ModelResetControl
              projectId={project.slug}
              workspaceDefaultModel={loaderData.workspaceDefaultModel}
              scope={loaderData.resetScope}
              team
            />
          </section>
        )}
        {nested && (
          <SubagentBoundarySection
            projectId={project.id}
            member={member}
            isTeam={isTeam}
          />
        )}
        {showMember && (
          <SecretsCard
            activeAgent={activeAgent}
            isTeam={isTeam}
            envs={loaderData.envs.map((e) => ({ id: e.id, name: e.name }))}
            secrets={loaderData.secrets.filter(
              (s) => !LEDGER_KEYS.includes(s.key),
            )}
            initialEnvId={loaderData.scope.environmentId}
            secretsConfigured={loaderData.secretsConfigured}
            secretsError={loaderData.secretsError}
            required={loaderData.requiredSecrets
              .filter((r) => !LEDGER_KEYS.includes(r.name))
              .map((r) => ({
                ...r,
                sharedExists: loaderData.sharedSecrets.some(
                  (s) => s.key === r.name,
                ),
              }))}
            dismissed={loaderData.dismissedSecrets.map((d) => ({
              name: d.name,
              sources: d.sources,
            }))}
            shared={loaderData.sharedSecrets}
            attachments={loaderData.attachments}
            requiredNames={loaderData.requiredSecretNames}
          />
        )}
        {showRepo && (
          <SharedSecretsSection
            projectId={project.id}
            isTeam={isTeam}
            shared={loaderData.repoShared}
          />
        )}
        {showRepo && loaderData.teamMembers.length > 1 && (
          <TeamLinksSection
            members={loaderData.teamMembers}
            links={loaderData.teamLinks}
          />
        )}
        <MarketplaceInstallsSection loaderData={loaderData} />
        {canRenameMember && (
          <RenameSection
            activeAgent={activeAgent}
            isTeam={isTeam}
            pendingName={pendingName}
          />
        )}
        {showRepo && <ArchivedSessionsSection projectId={project.slug} />}
        {showRepo && (
          <RepositoryIdentitySection
            key={project.slug}
            project={project}
            errors={
              actionData && "renameErrors" in actionData
                ? actionData.renameErrors
                : undefined
            }
          />
        )}
        {showRepo && <GeneralSection project={project} />}
        {showRepo && (
          <IngestSection loaderData={loaderData} newToken={newToken} />
        )}
        {(canRemoveMember || showRepo) && (
          <DangerSection
            project={project}
            activeAgent={activeAgent}
            canRemoveMember={canRemoveMember}
            showRepo={showRepo}
            isTeam={isTeam}
          />
        )}
      </div>
    </AppShell>
  );
}

/**
 * The boundary a nested target lives behind: a declared subagent runs inside its member's
 * deployment, so everything except its model and its own marketplace installs is configured
 * once, on the member.
 */
function SubagentBoundarySection({
  projectId,
  member,
  isTeam,
}: {
  projectId: string;
  member: string;
  isTeam: boolean;
}) {
  return (
    <section>
      <SectionHeader
        icon={KeyRound}
        accent="blue"
        title="Secrets &amp; deployment"
      />
      <Card>
        <CardContent className="space-y-2 py-4 text-sm text-muted-foreground">
          <p>
            This subagent runs inside{" "}
            <span className="font-medium text-foreground">{member}</span> and
            deploys with it. Secrets, environments and publishing are configured
            once, on the member — a subagent has no deployment of its own.
          </p>
          <p>
            Tools installed here still run in {member}&rsquo;s container, so the
            secrets they read are {member}&rsquo;s.
          </p>
          <p>
            <Link
              to={`${contextPath(projectId, isTeam ? member : null)}/settings`}
              className="font-medium text-foreground underline underline-offset-4"
            >
              Open {member}&rsquo;s settings →
            </Link>
          </p>
        </CardContent>
      </Card>
    </section>
  );
}

/** Model — the one runtime setting; saving stages agent.ts like any other edit. */
function ModelSection({
  loaderData,
}: {
  loaderData: Route.ComponentProps["loaderData"];
}) {
  const {
    model,
    effort,
    modelInherited,
    modelOverridden,
    modelLegacy,
    modelResetPending: stagedResetPending,
    modelLegacyParent,
    modelSource,
    modelInheritedFrom,
    subagentPath,
    member,
    hasAgentModule,
    modelStaged,
  } = loaderData;
  const nested = subagentPath.length > 0;
  // Where the current selection comes from, in the target's own words (issue #344). Only a
  // nested target has an inheritance chain worth narrating.
  const inheritedFrom =
    modelInheritedFrom && modelInheritedFrom !== ""
      ? modelInheritedFrom.split("/").pop()!
      : member;
  const chain = !nested
    ? null
    : modelSource === "override"
      ? "Overridden here."
      : modelSource === "parent-override"
        ? `Inherits ${inheritedFrom}'s selection.`
        : modelSource === "workspace-default"
          ? "Workspace default."
          : null;
  const fetcher = useFetcher<{
    ok?: boolean;
    error?: string;
    mode?: "staged" | "applied";
    upgraded?: boolean;
  }>();
  const tasks = useFetcher<{ tasks: WorkspaceTask[] }>({
    key: "workspace-tasks",
  });
  const publishing =
    tasks.data?.tasks.some(
      (task) => task.kind === "publish" && task.status === "running",
    ) ?? false;
  const location = useLocation();
  const resetTask = selectResetTask(
    tasks.data?.tasks ?? [],
    location.pathname,
    `/repos/${loaderData.project.slug}/settings`,
  );
  const modelResetPending =
    stagedResetPending ||
    resetTask?.status === "running" ||
    resetTask?.status === "failed";
  const modelBusy = fetcher.state !== "idle" || publishing;
  const legacyParentHref = `${subagentContextPath(loaderData.project.slug, loaderData.isTeam ? member : null, modelInheritedFrom ? modelInheritedFrom.split("/") : [])}/settings`;
  const modelBadges = useMemo(
    () => (
      <>
        {modelStaged && (
          <Badge variant="outline" className="text-xs">
            Saved
          </Badge>
        )}
        {modelResetPending && (
          <Badge variant="outline" className="text-xs">
            Reset pending deployment
          </Badge>
        )}
        {modelInherited && !modelResetPending && (
          <Badge variant="outline" className="text-xs">
            {modelLegacyParent || modelSource === "parent-override"
              ? "Inherits parent"
              : "Workspace default"}
          </Badge>
        )}
        {modelOverridden && (
          <Badge variant="outline" className="text-xs">
            Explicit override
          </Badge>
        )}
        {modelLegacy && (
          <Badge variant="outline" className="text-xs">
            Legacy configuration
          </Badge>
        )}
        {!hasAgentModule && (
          <Badge variant="outline" className="text-xs">
            no agent.ts — picking one scaffolds it
          </Badge>
        )}
      </>
    ),
    [
      modelStaged,
      modelInherited,
      hasAgentModule,
      modelOverridden,
      modelLegacy,
      modelResetPending,
      modelLegacyParent,
      modelSource,
    ],
  );
  return (
    <section>
      <SectionHeader
        icon={Cpu}
        accent="blue"
        title="Model"
        badges={modelBadges}
      />
      {chain && (
        <p className="mb-3 text-sm text-muted-foreground">
          {chain}
          {modelSource !== "override" &&
            " Picking a model here overrides it for this subagent only."}
        </p>
      )}
      {modelResetPending && (
        <p className="mb-3 text-sm text-muted-foreground">
          {stagedResetPending
            ? "Reset pending deployment. The saved resolver has not been published; the current configuration still uses the legacy model."
            : "Reset pending deployment. The running agent may still use its previous model. Check publish progress or retry the reset."}
          {!nested &&
            loaderData.workspaceDefaultModel &&
            ` After deployment, workspace inheritance resolves to ${loaderData.workspaceDefaultModel}.`}
        </p>
      )}
      {modelSource === "workspace-default" &&
        model === null &&
        !modelResetPending && (
          <p className="mb-3 text-sm text-destructive">
            No workspace default — this agent has no model.{" "}
            <Link
              to="/settings/connections"
              className="underline underline-offset-4"
            >
              Configure one in workspace Connections settings.
            </Link>
          </p>
        )}
      <ModelSelection
        model={model}
        effort={effort}
        busy={fetcher.state !== "idle"}
        disabled={publishing}
        onCommit={(m, nextEffort) =>
          fetcher.submit(
            { intent: "set-model", model: m, effort: nextEffort ?? "" },
            { method: "post" },
          )
        }
      />
      <div className="mt-3">
        {modelLegacyParent ? (
          <p className="text-sm text-muted-foreground">
            {hasAgentModule
              ? `The parent ${modelLegacyParent} still uses a legacy model. `
              : `Inherits ${modelLegacyParent}'s legacy model. `}
            <Link
              to={legacyParentHref}
              className="underline underline-offset-4"
            >
              Reset {modelLegacyParent} first in its settings
            </Link>
            , or reset the whole team.
          </p>
        ) : (
          <ModelResetControl
            projectId={loaderData.project.slug}
            workspaceDefaultModel={loaderData.workspaceDefaultModel}
            scope={[nested ? `${member} / ${subagentPath.join("/")}` : member]}
            nested={nested}
            parentName={member}
            disabled={modelBusy}
          />
        )}
      </div>
      {fetcher.data?.error && (
        <p className="mt-2 text-sm text-destructive">{fetcher.data.error}</p>
      )}
      {fetcher.data?.ok && (
        <p className="mt-2 text-sm text-muted-foreground">
          {fetcher.data.upgraded
            ? "Saved — this selection is live, and agent.ts was updated to name this subagent's own target. Publish it so the running deployment asks for it."
            : fetcher.data.mode === "applied"
              ? "Saved as an explicit override — running agents pick this up within 30 seconds, no redeploy needed."
              : "Saved — publish it from the Deployment tab."}
        </p>
      )}
    </section>
  );
}

/**
 * Marketplace provenance from harnesst-lock.json. Updates and uninstalls save normal repo changes;
 * the header Publish control is the review/publish surface for those saved files.
 *
 * A declared subagent is its own agent root, so this section renders at a nested target too — with
 * that subagent's own installs.
 */
function MarketplaceInstallsSection({
  loaderData,
}: {
  loaderData: Route.ComponentProps["loaderData"];
}) {
  const { project, installs, level, subagentPath } = loaderData;
  const submit = useSubmit();
  const navigation = useNavigation();
  const busy = navigation.state !== "idle" && navigation.formData != null;
  const showOwner = level === "repo";
  // Update and repair recompute file paths from the URL's config target, so they are only offered
  // on the surface the install actually lives on. The repo-wide inventory links out instead.
  const viewedSubagent = subagentPath.join("/");
  const installsBadge = useMemo(
    () => <Badge variant="secondary">{installs.length}</Badge>,
    [installs.length],
  );

  return (
    <section>
      <SectionHeader
        icon={Boxes}
        accent="cyan"
        title="Marketplace installs"
        badges={installsBadge}
      />
      <Card>
        <CardContent className="py-4">
          {installs.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No marketplace installs recorded for this scope.
            </p>
          ) : (
            <ul className="divide-y rounded-lg border text-sm">
              {installs.map((install) => (
                <li
                  key={`${install.member ?? "root"}:${install.subagent}:${install.type}/${install.id}`}
                  className="flex flex-wrap items-center gap-3 px-3 py-2"
                >
                  <span className="min-w-0 flex-1">
                    <Link
                      to={`/marketplace/${install.type}/${install.id}`}
                      className="block truncate font-medium underline-offset-4 hover:underline"
                    >
                      {install.name}
                    </Link>
                    {install.providedBy && (
                      <span className="block text-xs text-muted-foreground">
                        {providerExplanation(install.providedBy)}
                      </span>
                    )}
                  </span>
                  <span className="font-mono text-xs text-muted-foreground">
                    v{install.version}
                  </span>
                  <Badge variant="outline">{install.type}</Badge>
                  {showOwner &&
                    (install.member ? (
                      <Link
                        to={`${contextPath(project.slug, install.member)}/settings`}
                        className="text-xs underline-offset-4 hover:underline"
                      >
                        {install.member}
                      </Link>
                    ) : (
                      <span className="text-xs text-muted-foreground">
                        shared
                      </span>
                    ))}
                  {install.subagent &&
                    (install.subagent === viewedSubagent ? (
                      <span className="font-mono text-xs text-muted-foreground">
                        subagents/{install.subagent}
                      </span>
                    ) : (
                      <Link
                        to={`${subagentContextPath(
                          project.id,
                          install.member,
                          install.subagent.split("/"),
                        )}/settings`}
                        className="font-mono text-xs underline-offset-4 hover:underline"
                      >
                        subagents/{install.subagent}
                      </Link>
                    ))}
                  {install.teamUpdate && (
                    <Form method="post">
                      <input type="hidden" name="intent" value="update-team" />
                      <input type="hidden" name="id" value={install.id} />
                      <Button
                        type="submit"
                        size="sm"
                        variant="secondary"
                        disabled={busy}
                      >
                        Update team to {install.teamUpdate}
                      </Button>
                    </Form>
                  )}
                  {install.teamUpdateBlocked && (
                    <span className="text-xs text-muted-foreground">
                      {install.teamUpdateBlocked}
                    </span>
                  )}
                  {!install.providedBy &&
                    install.type !== "team" &&
                    install.update &&
                    install.subagent === viewedSubagent && (
                      <Form method="post">
                        <input
                          type="hidden"
                          name="intent"
                          value="update-install"
                        />
                        <input type="hidden" name="type" value={install.type} />
                        <input type="hidden" name="id" value={install.id} />
                        <input
                          type="hidden"
                          name="member"
                          value={install.member ?? ""}
                        />
                        <Button
                          type="submit"
                          size="sm"
                          variant="secondary"
                          disabled={busy}
                        >
                          Update to {install.update}
                        </Button>
                      </Form>
                    )}
                  {!install.providedBy &&
                    install.type !== "team" &&
                    install.repair &&
                    install.subagent === viewedSubagent && (
                      <Form method="post">
                        <input
                          type="hidden"
                          name="intent"
                          value="update-install"
                        />
                        <input type="hidden" name="mode" value="repair" />
                        <input type="hidden" name="type" value={install.type} />
                        <input type="hidden" name="id" value={install.id} />
                        <input
                          type="hidden"
                          name="member"
                          value={install.member ?? ""}
                        />
                        <Button
                          type="submit"
                          size="sm"
                          variant="secondary"
                          disabled={busy}
                        >
                          Repair install
                        </Button>
                      </Form>
                    )}
                  {!install.providedBy && (
                    <ConfirmDialog
                      trigger={
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="text-destructive hover:text-destructive"
                          disabled={busy}
                        >
                          Uninstall
                        </Button>
                      }
                      title={`Uninstall ${install.name}?`}
                      description={
                        `Saves the deletion of ${install.files.length} file${install.files.length === 1 ? "" : "s"}:\n` +
                        install.files.join("\n") +
                        (install.depsLeft.length > 0
                          ? `\n\nnpm packages left for review: ${install.depsLeft.join(", ")}`
                          : "")
                      }
                      confirmLabel="Uninstall"
                      onConfirm={() =>
                        submit(
                          {
                            intent: "uninstall",
                            id: install.id,
                            member: install.member ?? "",
                            subagent: install.subagent,
                          },
                          { method: "post" },
                        )
                      }
                    />
                  )}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </section>
  );
}

/** Harnesst-only repository identity; changing it never writes to GitHub or the repo tree. */
function RepositoryIdentitySection({
  project,
  errors,
}: {
  project: { name: string; slug: string };
  errors?: { name?: string; slug?: string };
}) {
  const navigation = useNavigation();
  const [name, setName] = useState(project.name);
  const [slug, setSlug] = useState(project.slug);
  const [slugCustomized, setSlugCustomized] = useState(
    project.slug !== slugifyProjectName(project.name),
  );
  const busy =
    navigation.state !== "idle" &&
    navigation.formData?.get("intent") === "rename-repo";

  return (
    <section>
      <SectionHeader
        icon={Pencil}
        accent="indigo"
        title="Repository identity"
      />
      <Card>
        <CardContent className="py-4">
          <Form method="post" className="space-y-4">
            <input type="hidden" name="intent" value="rename-repo" />
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="repository-name">Name</Label>
                <Input
                  id="repository-name"
                  name="name"
                  value={name}
                  aria-invalid={errors?.name ? true : undefined}
                  onChange={(event) => {
                    const next = event.target.value;
                    setName(next);
                    if (!slugCustomized) setSlug(slugifyProjectName(next));
                  }}
                />
                {errors?.name && (
                  <p className="text-sm text-destructive">{errors.name}</p>
                )}
              </div>
              <div className="space-y-2">
                <Label htmlFor="repository-slug">URL slug</Label>
                <Input
                  id="repository-slug"
                  name="slug"
                  value={slug}
                  aria-invalid={errors?.slug ? true : undefined}
                  onChange={(event) => {
                    setSlug(event.target.value);
                    setSlugCustomized(true);
                  }}
                />
                {errors?.slug && (
                  <p className="text-sm text-destructive">{errors.slug}</p>
                )}
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm text-muted-foreground">
                This changes harnesst only. Existing id-based links keep
                working; the GitHub repository is untouched.
              </p>
              <Button type="submit" disabled={busy}>
                {busy ? "Saving…" : "Save name and URL"}
              </Button>
            </div>
          </Form>
        </CardContent>
      </Card>
    </section>
  );
}

/** The GitHub connection this repository is built on (read-mostly). */
function GeneralSection({
  project,
}: {
  project: {
    name: string;
    repoOwner: string;
    repoName: string;
    defaultBranch: string;
  };
}) {
  return (
    <section>
      <SectionHeader icon={FolderGit2} accent="indigo" title="General" />
      <Card>
        <CardContent className="space-y-1 py-4 text-sm">
          <p>
            <span className="text-muted-foreground">Repository:</span>{" "}
            <a
              href={`https://github.com/${project.repoOwner}/${project.repoName}`}
              className="font-mono underline underline-offset-4"
              target="_blank"
              rel="noreferrer"
            >
              {project.repoOwner}/{project.repoName}
            </a>
          </p>
          <p>
            <span className="text-muted-foreground">Default branch:</span>{" "}
            <span className="font-mono">{project.defaultBranch}</span>
          </p>
        </CardContent>
      </Card>
    </section>
  );
}

/**
 * Archived front-of-house conversations (#278). The page is deliberately off the tab row, so
 * this row (and the FOH list's "N archived" link) is how anyone finds it.
 */
function ArchivedSessionsSection({ projectId }: { projectId: string }) {
  return (
    <section>
      <SectionHeader icon={Archive} accent="sky" title="Conversations" />
      <Card>
        <CardContent className="divide-y py-0">
          <div className="flex flex-wrap items-center justify-between gap-3 py-4">
            <div>
              <p className="text-sm font-medium">Archived conversations</p>
              <p className="text-sm text-muted-foreground">
                Conversations archived from the front of house. Restore one, or
                delete it — and its transcript — permanently.
              </p>
            </div>
            <Button variant="outline" asChild>
              <Link to={`/repos/${projectId}/sessions/archived`}>
                View archived
              </Link>
            </Button>
          </div>
        </CardContent>
      </Card>
    </section>
  );
}

/** Ingest tokens — BYO instances use these to ship run telemetry back to harnesst. */
function IngestSection({
  loaderData,
  newToken,
}: {
  loaderData: Route.ComponentProps["loaderData"];
  newToken: string | null;
}) {
  const { tokens } = loaderData;
  const navigation = useNavigation();
  const busy = navigation.state === "submitting";
  return (
    <section>
      <SectionHeader icon={KeyRound} accent="amber" title="Run ingestion" />
      <p className="mb-3 text-sm text-muted-foreground">
        BYO instances send telemetry to{" "}
        <span className="font-mono">/api/ingest/runs</span> with one of these
        tokens.
      </p>
      {newToken && (
        <Alert className="mb-4">
          <AlertTitle>New token — copy now, shown once</AlertTitle>
          <AlertDescription>
            <code className="font-mono break-all">{newToken}</code>
          </AlertDescription>
        </Alert>
      )}
      {tokens.length > 0 && (
        <ul className="mb-4 space-y-1 text-sm text-muted-foreground">
          {tokens.map((t) => (
            <li key={t.id}>
              {t.name} · created <LocalizedDate value={t.createdAt} />
              {t.lastUsedAt ? (
                <>
                  {" · "}last used <LocalizedDate value={t.lastUsedAt} />
                </>
              ) : (
                " · never used"
              )}
            </li>
          ))}
        </ul>
      )}
      <Form method="post" className="flex flex-wrap items-center gap-2">
        <input type="hidden" name="intent" value="create-token" />
        <Input
          name="name"
          placeholder="production instance"
          className="w-full sm:max-w-xs"
        />
        <Button type="submit" disabled={busy}>
          Create ingest token
        </Button>
      </Form>
    </section>
  );
}

/**
 * Rename this agent. Root single-agent repos rename instantly (the name is decoupled from the
 * directory); a team member's rename saves the `agents/<name>/` directory move with the other
 * changes, and the row is renamed in place when the publish lands — so environments, versions,
 * secrets and history are preserved either way.
 */
function RenameSection({
  activeAgent,
  isTeam,
  pendingName,
}: {
  activeAgent: string;
  isTeam: boolean;
  pendingName: string | null;
}) {
  const navigation = useNavigation();
  const busy =
    navigation.state !== "idle" &&
    navigation.formData?.get("intent") === "rename-member";
  return (
    <section>
      <SectionHeader icon={Pencil} accent="brand" title="Name" />
      {pendingName ? (
        <Card>
          <CardContent className="py-4 text-sm">
            <p className="font-medium">Rename to {pendingName} saved</p>
            <p className="text-muted-foreground">
              The directory move is saved with your other changes. The rename
              applies when you publish; discarding its saved changes cancels it.
            </p>
          </CardContent>
        </Card>
      ) : (
        <Card>
          <CardContent className="space-y-3 py-4">
            <Form method="post" className="flex flex-wrap items-center gap-2">
              <input type="hidden" name="intent" value="rename-member" />
              <input type="hidden" name="agent" value={activeAgent} />
              <Input
                name="name"
                placeholder={activeAgent}
                defaultValue=""
                autoComplete="off"
                className="w-full sm:max-w-xs"
                aria-label="New agent name"
              />
              <Button type="submit" variant="outline" disabled={busy}>
                {busy ? "Renaming…" : "Rename"}
              </Button>
            </Form>
            <p className="text-sm text-muted-foreground">
              {isTeam
                ? `Saves a move of agents/${activeAgent}/ to the new name with your other changes — nothing is renamed until you publish. Environments, versions, secrets and history are preserved. Mentions of "${activeAgent}" in other agents' instructions or tools are not rewritten automatically.`
                : "Applies immediately across harnesst. The agent's repository directory is unaffected."}
            </p>
          </CardContent>
        </Card>
      )}
    </section>
  );
}

/** Destructive actions, deliberately last and deliberately loud. */
function DangerSection({
  project,
  activeAgent,
  canRemoveMember,
  showRepo,
  isTeam,
}: {
  project: { id: string; name: string };
  activeAgent: string;
  canRemoveMember: boolean;
  showRepo: boolean;
  isTeam: boolean;
}) {
  const submit = useSubmit();
  const navigation = useNavigation();
  const busy = navigation.state !== "idle";
  const deletingRepository =
    busy && navigation.formData?.get("intent") === "delete-repository";

  return (
    <section>
      <SectionHeader icon={AlertTriangle} accent="rose" title="Danger zone" />
      <Card className="border-destructive/40">
        <CardContent className="divide-y py-0">
          {canRemoveMember && (
            <div className="flex flex-wrap items-center justify-between gap-3 py-4">
              <div>
                <p className="text-sm font-medium">
                  Remove {activeAgent} from the team
                </p>
                <p className="text-sm text-muted-foreground">
                  Saves the deletion of{" "}
                  <span className="font-mono">agents/{activeAgent}/</span> with
                  your other changes. Nothing is removed until you publish, and
                  git can restore it after.
                </p>
              </div>
              <ConfirmDialog
                trigger={
                  <Button variant="outline" disabled={busy}>
                    Remove agent
                  </Button>
                }
                title={`Remove ${activeAgent} from the team?`}
                description={`Saves the deletion of agents/${activeAgent}/. Nothing is removed until you publish, and git can restore it after.`}
                confirmLabel="Save removal"
                onConfirm={() =>
                  submit(
                    { intent: "remove-member", name: activeAgent },
                    { method: "post" },
                  )
                }
              />
            </div>
          )}
          {showRepo && (
            <div className="flex flex-wrap items-center justify-between gap-3 py-4">
              <div>
                <p className="text-sm font-medium">
                  Delete this repository from harnesst
                </p>
                <p className="text-sm text-muted-foreground">
                  Stops and destroys every running instance, then permanently
                  deletes {isTeam ? "all agents' " : "the agent's "}
                  versions, environments, secrets, drafts, and run history from
                  harnesst. The GitHub repository itself is not touched.
                </p>
              </div>
              <DeleteRepositoryDialog
                projectName={project.name}
                busy={busy}
                deleting={deletingRepository}
              />
            </div>
          )}
        </CardContent>
      </Card>
    </section>
  );
}

/** Typed-name confirm for the full teardown — the one action that can't be undone. */
function DeleteRepositoryDialog({
  projectName,
  busy,
  deleting,
}: {
  projectName: string;
  busy: boolean;
  deleting: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const submit = useSubmit();
  const confirm = () => {
    if (typed !== projectName) return;
    submit({ intent: "delete-repository", confirm: typed }, { method: "post" });
    setOpen(false);
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) setTyped("");
      }}
    >
      <DialogTrigger asChild>
        <Button variant="destructive" disabled={busy}>
          {deleting ? "Deleting…" : "Delete repository"}
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            Delete &ldquo;{projectName}&rdquo; from harnesst?
          </DialogTitle>
          <DialogDescription>
            This stops everything that&rsquo;s running and permanently deletes
            all harnesst data for this repository — versions, environments,
            secrets, drafts, run history. It cannot be undone. The GitHub
            repository itself is not touched.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5">
          <Label htmlFor="delete-repo-confirm">
            Type <span className="font-mono font-semibold">{projectName}</span>{" "}
            to confirm
          </Label>
          <Input
            id="delete-repo-confirm"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            placeholder={projectName}
            autoComplete="off"
            autoFocus
          />
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            disabled={typed !== projectName}
            onClick={confirm}
          >
            Delete repository
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
