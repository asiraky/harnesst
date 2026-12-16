/**
 * eve repo → Docker image build pipeline (validated end-to-end against eve).
 *
 * Fetch the repo tarball at a commit (GitHub App) → extract to a scratch dir → ensure harnesst's
 * reference multi-stage Dockerfile (respecting one the repo already has) → `docker build`.
 *
 * Two images are produced per build:
 *   <tag>        runtime — the build stage plus the eve-docker shim and the `eve start` CMD
 *   <tag>-build  the full build stage (node_modules incl. @workflow/world-postgres) — kept
 *                because the world's migration CLI (`workflow-postgres-setup`) is NOT traced
 *                into .output; per-instance DB setup runs from this image at deploy time.
 *
 * The build runs entirely inside linux containers, so the host needs Docker but not Node 24
 * or the eve toolchain, and native modules are traced for the right platform.
 *
 * WHY the image boots `eve start`, not `node .output/server/index.mjs`: `eve start` runs eve's
 * sandbox-template prewarm BEFORE the Nitro server binds its port. An agent whose sandbox has a
 * non-null template key — a bootstrap() hook, or workspace resources (a skills/ directory
 * counts) — needs its `eve-sbx-tpl-*` template image built on the daemon; eve's docker backend
 * refuses to create session sandboxes until it exists (SandboxTemplateNotProvisionedError), the
 * runtime's self-heal retry is disabled for built/bundled servers, and `eve build` only prewarms
 * on Vercel. Off-Vercel, `eve start` is the only supported prewarm path — booting the raw Nitro
 * entry left every skills-carrying agent permanently unable to use its bash/file tools.
 *
 * That is also why the final stage inherits the FULL build stage instead of copying .output into
 * a fresh node image: `eve start` needs node_modules, package.json, and the `.eve/compile`
 * artifacts `eve build` wrote in-stage. The deploy pipeline already retains the build stage as
 * the `-build` tag, so the layers are shared and the extra disk cost is ~zero.
 *
 * The runtime image also ships the static Docker CLI *client* (no daemon) at
 * /usr/local/bin/docker. eve's `defaultBackend()` gives an agent a real sandbox only when a
 * docker CLI + a reachable daemon are both present; without the client it silently degrades to
 * `just-bash` (a pure-JS bash that can't run git/node/npm). The deploy target mounts the host's
 * Docker socket (deploy.localdocker.server.ts), so the client + socket together let eve pick the
 * real Docker sandbox backend — no change to customer repos required.
 */
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  lutimes,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  rm,
  rmdir,
  writeFile,
} from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import { getInstallationOctokit } from "~/github/client.server";
import { lowercaseLegacyId } from "~/lib/id";
import {
  HARNESST_RUN_HOOK_PATH,
  HARNESST_RUN_HOOK_SOURCE,
} from "~/observability/run-hook-template";
import type { BuiltArtifact } from "~/seams/types";
import {
  ASK_TEAMMATE_TOOL_PATH,
  ASK_TEAMMATE_TOOL_SOURCE,
  NOTIFY_USER_TOOL_PATH,
  NOTIFY_USER_TOOL_SOURCE,
  TELL_TEAMMATE_TOOL_PATH,
  TELL_TEAMMATE_TOOL_SOURCE,
} from "~/team/tool-template";
import { BASH_TOOL_FILE, BASH_TOOL_SOURCE } from "./bash-tool-template";
import {
  EVENTS_MODULE_FILENAME,
  EVENTS_MODULE_MARKER,
  eventsModuleSource,
} from "~/eve/events-module";
import {
  ORG_MODEL_MODULE_FILENAME,
  ORG_MODEL_MODULE_MARKER,
  upgradedOrgModelModuleSource,
} from "~/eve/org-model-module";
import { PLATFORM_ROOT } from "~/eve/parse";
import {
  assertDockerDaemonReady,
  commandErrorText,
  isDockerUnavailableError,
  normalizeDockerCliError,
} from "./docker.server";
import {
  SESSION_WORKSPACE_CHANNEL_PATH,
  SESSION_WORKSPACE_CHANNEL_SOURCE,
  SESSION_WORKSPACE_IMAGE_LABEL,
} from "./session-workspace-channel";

import {
  type ArtifactProvenance,
  sourceManifest,
  runtimeSourceManifest,
  manifestDigest,
  inspectImageDigest,
  verifyArtifactImage,
  verifyBuildImage,
} from "./artifact-provenance.server";

const exec = promisify(execFile);

/**
 * Reference multi-stage Dockerfile for an eve agent. The build stage must keep full
 * node_modules (see module docs); the runtime stage inherits it so `eve start` can prewarm.
 */
const DOCKER_CLI_VERSION = "27.5.1";

/**
 * The `EVE_DOCKER_PATH` shim (M6.2 — agent home across sessions). Baked into the runtime image
 * at /usr/local/bin/eve-docker; the deploy target points eve's `EVE_DOCKER_PATH` at it.
 *
 * WHY a shim, not a real mount option: eve's `docker()` sandbox backend exposes only
 * { image, env, networkPolicy, pullPolicy } — no `mounts` (verified in vercel/eve source). The
 * owner rejected upstreaming a mounts option, so harnesst interposes on the docker CLI eve already
 * shells out to. The environment keeps one harnesst-managed volume, but a session sandbox receives
 * only its own `sessions/<sandbox-container>` subdirectory at /workspace/home. The stable sandbox
 * identity comes from the platform-owned session-workspace channel below, so one harnesst
 * conversation keeps the same directory even if Eve succeeds it with a fresh durable session.
 *
 * WHAT it matches: the stable label pair eve stamps on a session container's `docker run` —
 * `--label eve.sandbox.role=session` (each label and value are SEPARATE argv entries). In isolation
 * mode it captures the container name (Eve derives it from the sandbox identity), creates that
 * volume subdirectory through the instance's full-volume mount, and injects two subpath mounts:
 * the private root at /workspace/home and an explicit environment-level area at /workspace/shared.
 * Template-build runs are shared across sessions and must NOT capture either mount. They get one
 * thing only: a `harnesst.instance=<instance container>` label (from HARNESST_INSTANCE_NAME), so
 * the deploy target can remove a killed instance's half-finished builds instead of leaving them
 * running. Every non-`run` verb passes through unmodified.
 *
 * FAILURE MODE: if a future Eve upgrade renames the role label, no persistent mount is injected and
 * the sandbox falls back to its private container filesystem. That loses durability but never
 * exposes a sibling session. A matched session run with a missing/unsafe container name fails
 * closed, because silently restoring the whole environment mount would recreate issue #315.
 *
 * OWNERSHIP: the instance creates these directories as root, but the sandbox image runs as an
 * unprivileged user (`ghcr.io/vercel/eve` sets USER vercel-sandbox, uid 1001). A root-owned 0755
 * mount point left the agent unable to create anything at the top of its own home without sudo, so
 * the shim opens both mount roots to every uid on each run (which also repairs directories created
 * before this fix). The isolation is the subpath mount itself — only this session's sandbox ever
 * sees its directory — so the mode bits guard nothing between conversations.
 *
 * REAL is overridable via EVE_DOCKER_REAL purely so the unit test can point it at a fake docker;
 * in production it is the static client this same image ships at /usr/local/bin/docker. Pure POSIX
 * sh (runtime is node:24-slim → dash): no bashisms, argv rebuilt with `set --`, `exec` so exit
 * codes and stdio stream through unchanged.
 */
export const EVE_DOCKER_SHIM = `#!/bin/sh
# eve-docker — harnesst's EVE_DOCKER_PATH shim (rationale in eve-image.server.ts).
REAL="\${EVE_DOCKER_REAL:-/usr/local/bin/docker}"
HOME_ROOT="\${HARNESST_HOME_ROOT:-/workspace/home}"

# Scan argv for eve's session-container label pair (separate argv entries). While here, capture the
# container name plus channel/sessionId tags. The container name is derived from Eve's sandbox
# identity (harnesst's stable conversation id on the private HTTP channel), so it is the durable
# volume-subpath key rather than Eve's replaceable workflow session id.
is_session=0
is_template_build=0
sbx_container=""
sbx_channel=""
sbx_session=""
prev=""
for a in "$@"; do
  if [ "$prev" = "--name" ]; then
    sbx_container="$a"
  fi
  if [ "$prev" = "--label" ]; then
    [ "$a" = "eve.sandbox.role=session" ] && is_session=1
    [ "$a" = "eve.sandbox.role=template-build" ] && is_template_build=1
    case "$a" in
      eve.sandbox.tag.channel=*) sbx_channel="\${a#eve.sandbox.tag.channel=}" ;;
      eve.sandbox.tag.sessionId=*) sbx_session="\${a#eve.sandbox.tag.sessionId=}" ;;
    esac
  fi
  prev="$a"
done

if [ "$1" = "run" ] && [ "$is_session" = "1" ]; then
  # STDERR only: eve reads \`run -d\`'s STDOUT for the container id — never pollute it.
  echo "[harnesst] session sandbox starting: channel=\${sbx_channel} session=\${sbx_session}" >&2
  if [ -n "$HARNESST_HOME_VOLUME" ]; then
    if [ "$HARNESST_SESSION_WORKSPACES" = "1" ]; then
      case "$sbx_container" in
        ""|*[!A-Za-z0-9_.-]*)
          echo "[harnesst] refusing session sandbox with unsafe container identity" >&2
          exit 64
          ;;
      esac
      # The instance owns the full volume at this path. Create subpaths before Docker evaluates
      # volume-subpath (it deliberately refuses a missing subdirectory).
      mkdir -p \
        "$HOME_ROOT/sessions/$sbx_container" \
        "$HOME_ROOT/shared"
      # The sandbox user is not root: let it write the roots of its own mounts (see OWNERSHIP).
      chmod 0777 "$HOME_ROOT/sessions/$sbx_container" "$HOME_ROOT/shared"
      shift
      set -- run \
        --mount "type=volume,src=$HARNESST_HOME_VOLUME,dst=/workspace/home,volume-subpath=sessions/$sbx_container" \
        --mount "type=volume,src=$HARNESST_HOME_VOLUME,dst=/workspace/shared,volume-subpath=shared" \
        "$@"
      exec "$REAL" "$@"
    fi
    # Compatibility mode (the built-in coding assistant): its sidecar intentionally shares the
    # full home volume and already isolates edits in per-conversation checkout directories.
    shift
    set -- run -v "$HARNESST_HOME_VOLUME:/workspace/home" "$@"
    exec "$REAL" "$@"
  fi
fi

# Name the instance that started a template build, so its teardown can reap a half-finished one.
if [ "$1" = "run" ] && [ "$is_template_build" = "1" ] && [ -n "$HARNESST_INSTANCE_NAME" ]; then
  shift
  set -- run --label "harnesst.instance=$HARNESST_INSTANCE_NAME" "$@"
fi

exec "$REAL" "$@"
`;

// base64 so the multi-line script survives both JS-template and Dockerfile quoting untouched
// (the base64 alphabet has no shell-significant chars); decoded back into place at image build.
const EVE_DOCKER_SHIM_B64 = Buffer.from(EVE_DOCKER_SHIM, "utf8").toString(
  "base64",
);

// Repositories connected to harnesst are not necessarily harnesst scaffolds. When one omits Eve,
// `npm exec -- eve build` downloads a temporary CLI into npm's cache, but authored modules still
// resolve `import "eve"` from /app and the runtime CMD still expects /app/node_modules/.bin/eve.
// Install this exact release locally as the compatibility fallback so build and runtime use the
// same deterministic framework. A repository-declared Eve always wins.
export const FALLBACK_EVE_VERSION = "0.29.5";

export const HARNESST_EVE_DOCKERFILE = `# Generated by harnesst (reference eve agent image).
FROM node:24-slim AS build
WORKDIR /app
# Static Docker CLI *client* (no daemon): eve's defaultBackend() needs a docker CLI + a
# reachable daemon (the mounted host socket) to give the agent a real sandbox instead of
# just-bash. Downloaded here; the runtime stage inherits this stage, CLI included. Debian
# arch → download.docker.com arch: amd64→x86_64, arm64→aarch64; fail loudly otherwise.
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates git \\
  && rm -rf /var/lib/apt/lists/* \\
  && case "$(dpkg --print-architecture)" in \\
       amd64) DOCKER_ARCH=x86_64 ;; \\
       arm64) DOCKER_ARCH=aarch64 ;; \\
       *) echo "unsupported arch for docker CLI: $(dpkg --print-architecture)" >&2; exit 1 ;; \\
     esac \\
  && curl -fsSL "https://download.docker.com/linux/static/stable/\${DOCKER_ARCH}/docker-${DOCKER_CLI_VERSION}.tgz" -o /tmp/docker.tgz \\
  && tar -xzf /tmp/docker.tgz -C /tmp \\
  && install -m 0755 /tmp/docker/docker /usr/local/bin/docker \\
  && rm -rf /tmp/docker /tmp/docker.tgz
COPY package*.json ./
RUN if [ -f package-lock.json ]; then npm ci --no-audit --no-fund; else npm install --no-audit --no-fund; fi
# Imported/external agents may omit Eve. npm exec's temporary cache is not visible to authored
# module resolution and does not provide the local binary used by CMD, so ensure both contracts.
RUN if [ ! -x node_modules/.bin/eve ]; then npm install --no-save --package-lock=false --no-audit --no-fund eve@${FALLBACK_EVE_VERSION}; fi
COPY . .
RUN node_modules/.bin/eve build

# Runtime = the build stage itself (docker CLI, node_modules, .eve/compile, .output all in
# place): \`eve start\` needs the full toolchain to prewarm sandbox templates before the Nitro
# server binds its port (see module docs). The -build tag harnesst also keeps IS this stage, so
# inheriting it shares every heavy layer instead of duplicating them into a fresh image.
FROM build
WORKDIR /app
LABEL ${SESSION_WORKSPACE_IMAGE_LABEL}="1"
# eve-docker shim (EVE_DOCKER_PATH): mounts the agent's home volume onto session sandboxes.
# See EVE_DOCKER_SHIM / eve-image.server.ts for why and how it degrades. base64 in, decode out.
RUN echo '${EVE_DOCKER_SHIM_B64}' | base64 -d > /usr/local/bin/eve-docker && chmod 0755 /usr/local/bin/eve-docker
ENV PORT=3000
EXPOSE 3000
# The eve bin directly — npm exec/npm run don't reliably forward SIGTERM as PID 1, and harnesst's
# scale-to-zero is a docker stop. eve's start command handles SIGTERM/SIGINT itself (it
# SIGTERMs the Nitro child, SIGKILL fallback); the deploy target adds --init for reaping.
CMD ["node_modules/.bin/eve", "start"]
`;

const HARNESST_DOCKERIGNORE = `node_modules
.output
.eve
.git
`;

/**
 * The built-in assistant's image. Identical to the reference eve image
 * except the CMD: instead of `eve start` directly, it runs the assistant entrypoint, which
 * materializes the project's published user-config layer, rebuilds if that layer is non-empty
 * (eve discovers instructions/skills/schedules at build time), then execs `eve start`.
 */
export const HARNESST_ASSISTANT_DOCKERFILE = HARNESST_EVE_DOCKERFILE.replace(
  'CMD ["node_modules/.bin/eve", "start"]',
  'CMD ["sh", "entrypoint.sh"]',
);

/**
 * Runtime + build-stage tags for a project@commit. Local (unregistried) for dev. Team
 * members build distinct images from the same commit, so the member name joins the tag.
 */
function imageTags(projectId: string, ref: string, member: string | null) {
  const suffix = member
    ? `-${member.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`
    : "";
  // Docker repository names must be lowercase — safe for new ids, folds legacy mixed-case ones.
  const tag = `harnesst/proj-${lowercaseLegacyId(projectId.slice(0, 8))}${suffix}:${ref.slice(0, 12)}`;
  return { runtime: tag, buildStage: `${tag}-build` };
}

/**
 * Where the eve project lives inside the checkout, and the member name (team repos, PRD
 * §7.9). Root layout ("agent") builds the repo root; a team member ("agents/pm/agent")
 * builds its package directory ("agents/pm").
 */
function projectDirOf(agentRoot: string | undefined): {
  dir: string;
  member: string | null;
} {
  if (!agentRoot || agentRoot === "agent") return { dir: ".", member: null };
  const dir = path.dirname(agentRoot); // agents/<member>
  return { dir, member: path.basename(dir) };
}

/** The build-stage tag for a runtime imageRef (where the world migration CLI lives). */
export function buildStageTagFor(imageRef: string): string {
  return `${imageRef}-build`;
}

export interface EveImageBuildInput {
  projectId: string;
  repo: { owner: string; repo: string };
  /** Commit SHA to build (a Release's merge commit). */
  ref: string;
  /** GitHub App installation that can read the repo. */
  installationId: string | number;
  /** Agent directory ("agent" or "agents/<member>/agent") — selects the build directory. */
  agentRoot?: string;
  /** Bake harnesst's generated `ask-teammate` tool into the build context (Team delegation — D2). */
  injectTeammateTool?: boolean;
}

/**
 * BuildKit's local-source transfer can reuse a checksum when size and mtime match, even
 * after same-length edits. Use a deterministic CONTENT-derived timestamp, rather than a
 * constant epoch: identical bytes still cache, changed bytes force source transfer.
 */
export async function normalizeContextMtimes(dir: string): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const entryPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await normalizeContextMtimes(entryPath);
    } else {
      const bytes = entry.isSymbolicLink()
        ? await readlink(entryPath)
        : await readFile(entryPath);
      const hash = createHash("sha256").update(bytes).digest("hex");
      const timestamp = new Date(parseInt(hash.slice(0, 10), 16));
      await lutimes(entryPath, timestamp, timestamp);
    }
  }
  // Directory mtimes carry no source bytes; keep them stable across scratch directories.
  await lutimes(dir, new Date(0), new Date(0));
}

/**
 * Fetch repo@ref into `workDir/src`, ensuring Dockerfile/.dockerignore. Returns srcDir.
 *
 * Platform additions and timestamp normalization happen after applying any staged overlay.
 */
async function fetchSource(
  input: EveImageBuildInput,
  workDir: string,
): Promise<string> {
  // Repo tarball at the exact ref (GitHub App installation token).
  const octokit = await getInstallationOctokit(input.installationId);
  const res = await octokit.request("GET /repos/{owner}/{repo}/tarball/{ref}", {
    owner: input.repo.owner,
    repo: input.repo.repo,
    ref: input.ref,
  });
  const tarPath = path.join(workDir, "src.tar.gz");
  await writeFile(tarPath, Buffer.from(res.data as ArrayBuffer));
  const srcDir = path.join(workDir, "src");
  await exec("mkdir", ["-p", srcDir]);
  // GitHub tarballs wrap everything in a single "<owner>-<repo>-<sha>/" directory.
  await exec("tar", ["-xzf", tarPath, "-C", srcDir, "--strip-components=1"]);

  return srcDir;
}

async function prepareSource(input: EveImageBuildInput, srcDir: string) {
  // harnesst's reference Dockerfile in the directory we build (repo root, or the team
  // member's package dir), unless the repo brings its own there.
  const { dir } = projectDirOf(input.agentRoot);
  const buildDir = path.join(srcDir, dir);
  await mkdir(buildDir, { recursive: true });
  const original = await sourceManifest(buildDir);
  if (!existsSync(path.join(buildDir, "Dockerfile"))) {
    await writeFile(path.join(buildDir, "Dockerfile"), HARNESST_EVE_DOCKERFILE);
  }
  if (!existsSync(path.join(buildDir, ".dockerignore"))) {
    await writeFile(
      path.join(buildDir, ".dockerignore"),
      HARNESST_DOCKERIGNORE,
    );
  }

  // Team delegation (D2/#269): bake the generated delegation tools (blocking ask-teammate,
  // fire-and-forget tell-teammate) into the member's build context, never the repo. The paths
  // are relative to the build dir (the member's package dir). A repo file already at a path
  // wins — the user override is never clobbered.
  if (input.injectTeammateTool) {
    for (const [relPath, source] of [
      [ASK_TEAMMATE_TOOL_PATH, ASK_TEAMMATE_TOOL_SOURCE],
      [TELL_TEAMMATE_TOOL_PATH, TELL_TEAMMATE_TOOL_SOURCE],
    ] as const) {
      const toolPath = path.join(buildDir, relPath);
      if (!existsSync(toolPath)) {
        await mkdir(path.dirname(toolPath), { recursive: true });
        await writeFile(toolPath, source);
      }
    }
  }

  // Run visibility (WS2): bake the generated run-reporting hook into EVERY build context —
  // unconditionally, because the observability gap it closes is not a per-agent feature. eve's
  // agent-level hooks fire on every channel, so one file covers github, discord, schedules and
  // whatever comes next; the container no-ops when harnesst does not inject HARNESST_RUNS_URL.
  // Same override rule as the teammate tool: a repo file already at this path wins, always.
  const runHookPath = path.join(buildDir, HARNESST_RUN_HOOK_PATH);
  if (!existsSync(runHookPath)) {
    await mkdir(path.dirname(runHookPath), { recursive: true });
    await writeFile(runHookPath, HARNESST_RUN_HOOK_SOURCE);
  }

  // Agent-initiated conversations (#288 3c): bake the notify-user tool into EVERY build —
  // unconditionally like the run hook, because messaging the humans who run you is not a
  // per-agent feature. The tool refuses politely when HARNESST_FOH_NOTIFY_URL is absent.
  // Same override rule as above: a repo file already at this path wins, always.
  const notifyUserPath = path.join(buildDir, NOTIFY_USER_TOOL_PATH);
  if (!existsSync(notifyUserPath)) {
    await mkdir(path.dirname(notifyUserPath), { recursive: true });
    await writeFile(notifyUserPath, NOTIFY_USER_TOOL_SOURCE);
  }

  // A shell command with a wall clock: eve's framework bash never times out and nothing aborts a
  // turn, so one command that never exits parks the agent for good. Replaces the framework tool
  // in the root agent and in every declared subagent (they do not inherit the root's tools).
  // Same override rule as above: a repo file already at a path wins, always.
  for (const agentDir of await agentRootsIn(path.join(buildDir, "agent"))) {
    const bashPath = path.join(agentDir, BASH_TOOL_FILE);
    if (!existsSync(bashPath)) {
      await mkdir(path.dirname(bashPath), { recursive: true });
      await writeFile(bashPath, BASH_TOOL_SOURCE);
    }
  }

  // The generated model module is platform-owned and only rewritten on create or reset, so a repo
  // keeps whatever generation it was created with. Build with the current generation instead, so
  // every deploy picks up model-module changes (#416: call-log identity headers) without a commit.
  // Only a file that still carries the generated header is replaced, and context validation stays
  // as the repo had it (reset opts into that, not a deploy).
  await upgradeGeneratedModelModule(buildDir);

  // Same for the events module (#435), and it is also added when absent: a repo that has not
  // published since the module existed still builds with it.
  await writeGeneratedEventsModule(buildDir);

  // Session workspace isolation (#315): this channel exists only in the build context. Harnesst
  // drives it over the instance's private/authenticated route so a trusted conversation id reaches
  // Eve's sandbox state before the sandbox container is created. Always replace the reserved build
  // path: it is platform machinery, not a customer override surface.
  await writeSessionWorkspaceChannel(buildDir);

  // Deterministic context: derive mtimes from bytes AFTER the last platform injection, over
  // the whole srcDir (a root-layout build's context IS srcDir), so an unchanged tree cache-hits
  // straight through `COPY . .` and `eve build` at deploy time.
  await normalizeContextMtimes(srcDir);
  const prepared = await sourceManifest(buildDir);
  return {
    version: 1 as const,
    gitSha: input.ref,
    agentRoot: input.agentRoot ?? "agent",
    sourceDigest: manifestDigest(original),
    contextDigest: manifestDigest(prepared),
    files: await runtimeSourceManifest(buildDir, prepared),
    platformFiles: Object.keys(prepared)
      .filter((name) => original[name] !== prepared[name])
      .sort(),
    runtimeDigest: "",
    buildDigest: "",
  };
}

/**
 * An agent root and every declared subagent under it (`subagents/<id>/`, nested to any depth):
 * each is its own eve agent root with its own `tools/`.
 */
async function agentRootsIn(agentDir: string): Promise<string[]> {
  const roots = [agentDir];
  const subagents = path.join(agentDir, "subagents");
  if (!existsSync(subagents)) return roots;
  for (const entry of await readdir(subagents, { withFileTypes: true })) {
    if (entry.isDirectory())
      roots.push(...(await agentRootsIn(path.join(subagents, entry.name))));
  }
  return roots;
}

async function upgradeGeneratedModelModule(buildDir: string): Promise<void> {
  const modulePath = path.join(buildDir, PLATFORM_ROOT, ORG_MODEL_MODULE_FILENAME);
  if (!existsSync(modulePath)) return;
  const current = await readFile(modulePath, "utf8");
  if (!current.startsWith(ORG_MODEL_MODULE_MARKER)) return;
  const next = upgradedOrgModelModuleSource(current);
  if (current !== next) await writeFile(modulePath, next);
}

async function writeGeneratedEventsModule(buildDir: string): Promise<void> {
  const modulePath = path.join(buildDir, PLATFORM_ROOT, EVENTS_MODULE_FILENAME);
  const next = eventsModuleSource();
  if (existsSync(modulePath)) {
    const current = await readFile(modulePath, "utf8");
    if (!current.startsWith(EVENTS_MODULE_MARKER) || current === next) return;
  }
  await mkdir(path.dirname(modulePath), { recursive: true });
  await writeFile(modulePath, next);
}

async function writeSessionWorkspaceChannel(buildDir: string): Promise<void> {
  const workspaceChannelPath = path.join(
    buildDir,
    SESSION_WORKSPACE_CHANNEL_PATH,
  );
  await mkdir(path.dirname(workspaceChannelPath), { recursive: true });
  await writeFile(workspaceChannelPath, SESSION_WORKSPACE_CHANNEL_SOURCE);
}

/** Fetch repo@ref, ensure Dockerfile, docker-build runtime + build-stage images. */
export async function buildEveImage(
  input: EveImageBuildInput,
): Promise<BuiltArtifact> {
  await assertDockerDaemonReady("build this agent image");
  const workDir = await mkdtemp(path.join(tmpdir(), "harnesst-build-"));
  try {
    const srcDir = await fetchSource(input, workDir);
    const provenance = await prepareSource(input, srcDir);
    const { dir, member } = projectDirOf(input.agentRoot);
    const buildDir = path.join(srcDir, dir);

    // Build both images (the runtime build reuses the build stage from cache).
    const tags = provisionalTags({ projectId: input.projectId, member });
    const opts = { maxBuffer: 64 * 1024 * 1024 };
    try {
      await exec(
        "docker",
        ["build", "--target", "build", "-t", tags.buildStage, buildDir],
        opts,
      );
      const { stderr: buildLog } = await exec(
        "docker",
        ["build", "-t", tags.runtime, buildDir],
        opts,
      );

      provenance.runtimeDigest = await inspectImageDigest(tags.runtime);
      provenance.buildDigest = await inspectImageDigest(tags.buildStage);
      await verifyBuildImage(provenance);
      await verifyArtifactImage(provenance.runtimeDigest, provenance);
      const finalTags = imageTags(input.projectId, input.ref, member);
      await exec("docker", [
        "tag",
        provenance.runtimeDigest,
        finalTags.runtime,
      ]);
      await exec("docker", [
        "tag",
        provenance.buildDigest,
        finalTags.buildStage,
      ]);
      return {
        imageRef: finalTags.runtime,
        digest: provenance.runtimeDigest,
        logs: buildLog,
        provenance,
      };
    } catch (error) {
      if (isDockerUnavailableError(error)) {
        throw normalizeDockerCliError(error, "build this agent image");
      }
      throw new Error(
        `Agent image build failed:\n${extractBuildError(commandErrorText(error))}`,
      );
    } finally {
      await untagQuietly([tags.runtime, tags.buildStage]);
    }
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

/**
 * Build the shared assistant image from a LOCAL directory (the bundled `assistant-template/`)
 * instead of a GitHub tarball — the only difference from `buildEveImage` is the source and the
 * CMD (see `HARNESST_ASSISTANT_DOCKERFILE`). Produces the same runtime + `-build` pair so the deploy
 * target's world-migration path works unchanged. `imageRef` is the caller-chosen tag
 * (`harnesst-assistant:<template-hash>`), so the image is reused across projects and rebuilt only
 * when the template content changes.
 */
export async function buildAssistantImage(input: {
  imageRef: string;
  templateDir: string;
}): Promise<BuiltArtifact> {
  await assertDockerDaemonReady("build the assistant image");
  const workDir = await mkdtemp(
    path.join(tmpdir(), "harnesst-assistant-build-"),
  );
  try {
    const buildDir = path.join(workDir, "src");
    await mkdir(buildDir, { recursive: true });
    // Copy the bundled template (contents, incl. dotfiles) into a scratch build context.
    await exec("cp", ["-R", `${input.templateDir}/.`, buildDir]);
    await writeFile(
      path.join(buildDir, "Dockerfile"),
      HARNESST_ASSISTANT_DOCKERFILE,
    );
    await writeFile(
      path.join(buildDir, ".dockerignore"),
      HARNESST_DOCKERIGNORE,
    );
    // `cp -R` stamped wall-clock mtimes on every template file, so an identical template would
    // still miss the COPY layer cache on every rebuild — pin them like every other context.
    await normalizeContextMtimes(buildDir);

    const buildStage = buildStageTagFor(input.imageRef);
    const opts = { maxBuffer: 64 * 1024 * 1024 };
    try {
      await exec(
        "docker",
        ["build", "--target", "build", "-t", buildStage, buildDir],
        opts,
      );
      const { stderr: buildLog } = await exec(
        "docker",
        ["build", "-t", input.imageRef, buildDir],
        opts,
      );
      const { stdout: digest } = await exec("docker", [
        "inspect",
        "--format",
        "{{.Id}}",
        input.imageRef,
      ]);
      return {
        imageRef: input.imageRef,
        digest: digest.trim(),
        logs: buildLog,
      };
    } catch (error) {
      if (isDockerUnavailableError(error)) {
        throw normalizeDockerCliError(error, "build the assistant image");
      }
      throw new Error(
        `Assistant image build failed:\n${extractBuildError(commandErrorText(error))}`,
      );
    }
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

/**
 * The provisional tag pair a publish builds under before its commit exists: the runtime image
 * and its `-build` stage, namespaced by the publish task so concurrent projects never collide
 * and a leaked tag is attributable. Old ids can be mixed-case; docker repositories can't.
 */
function provisionalTags(input: {
  taskId?: string;
  projectId: string;
  member: string | null;
}): { runtime: string; buildStage: string } {
  const repository = input.taskId
    ? `harnesst/publish-${lowercaseLegacyId(input.taskId)}`
    : // Direct builds use the shared repository; the per-build UUID still isolates tags.
      "harnesst/publish-check";
  const suffix = input.member
    ? `-${input.member.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`
    : "";
  const runtime = `${repository}:proj-${lowercaseLegacyId(input.projectId.slice(0, 8))}${suffix}-${randomUUID()}`;
  return { runtime, buildStage: `${runtime}-build` };
}

/** Best-effort `docker rmi` — untags; layers shared with promoted tags survive. Never throws. */
async function untagQuietly(tags: string[]): Promise<void> {
  for (const tag of tags) {
    try {
      await exec("docker", ["rmi", tag]);
    } catch {
      // Already gone, never built, or docker is down — the reaper prunes stragglers.
    }
  }
}

/**
 * The publish build (§3.2, one build not two): build repo@ref with `overlay` files (the staged
 * drafts being published) written over the source — BOTH stages, under provisional tags — and run
 * the repo's typecheck/lint inside the build stage. The same builder as a deploy, so "ok" means
 * "this exact tree runs": after the commit lands, the pipeline promotes the provisional image to
 * the commit's runtime tag and the deploy skips its own build. Failures return the compiler's own
 * lines, not the docker wall of text; an unavailable docker daemon degrades to `skipped` so the
 * control plane works end-to-end without infra.
 */
export async function buildStagedTree(
  input: EveImageBuildInput & {
    overlay: { path: string; content: string | null }[];
    /** Publish task namespacing the provisional tag (`harnesst/publish-<taskId>:…`). */
    taskId?: string;
  },
): Promise<
  | {
      ok: true;
      skipped?: boolean;
      provisionalTag?: string;
      provenance?: ArtifactProvenance;
    }
  | { ok: false; output: string }
> {
  try {
    await assertDockerDaemonReady("build this change");
  } catch (error) {
    if (isDockerUnavailableError(error)) {
      console.warn(
        `[publish-build] ${error instanceof Error ? error.message : String(error)}`,
      );
      return { ok: true, skipped: true };
    }
    throw error;
  }

  const workDir = await mkdtemp(path.join(tmpdir(), "harnesst-publish-"));
  try {
    const srcDir = await fetchSource(input, workDir);

    for (const file of input.overlay) {
      const target = path.join(srcDir, file.path);
      // Overlay paths come from harnesst's own saved drafts (already normalized under agent/), but
      // never write outside the checkout regardless.
      if (!target.startsWith(srcDir + path.sep)) continue;
      if (file.content === null) {
        // Saved deletion — build the tree as it will exist after the commit lands. Prune
        // now-empty parent directories too: a member removal or rename deletes EVERY file
        // under `agents/<name>/agent`, and the root-existence check below must see that root
        // as gone, not as an empty directory left behind by the tarball extraction.
        await rm(target, { force: true });
        for (
          let dir = path.dirname(target);
          dir.startsWith(srcDir + path.sep);
          dir = path.dirname(dir)
        ) {
          try {
            await rmdir(dir); // ENOTEMPTY on a dir that still has content — stop pruning.
          } catch {
            break;
          }
        }
        continue;
      }
      await exec("mkdir", ["-p", path.dirname(target)]);
      await writeFile(target, file.content);
    }

    // A member root that doesn't exist after the overlay (the change deletes or moves the whole
    // member) has nothing to build — the post-commit roster sync handles removal; failing here
    // would block the publish with an opaque eve error (issue #137). Runs AFTER the overlay
    // loop so an overlay that creates a brand-new member's files still builds, and the deletion
    // pruning above means a fully-deleted root really is absent (fetchSource mkdir's only the
    // parent package dir, never `…/agent`, so this existence check is authoritative).
    if (
      input.agentRoot &&
      input.agentRoot !== "agent" &&
      !existsSync(path.join(srcDir, input.agentRoot))
    ) {
      return { ok: true, skipped: true };
    }

    const { dir, member } = projectDirOf(input.agentRoot);
    const buildDir = path.join(srcDir, dir);
    // Assemble additions after applying drafts, identically to the committed-source build.
    const provenance = await prepareSource(input, srcDir);
    const tags = provisionalTags({
      taskId: input.taskId,
      projectId: input.projectId,
      member,
    });
    const opts = { maxBuffer: 64 * 1024 * 1024 };
    try {
      await exec(
        "docker",
        ["build", "--target", "build", "-t", tags.buildStage, buildDir],
        opts,
      );
      // Beyond compiling: run the repo's own typecheck/lint scripts (when defined) inside
      // the built stage — `--if-present` makes repos without them pass trivially.
      try {
        await exec(
          "docker",
          [
            "run",
            "--rm",
            "--entrypoint",
            "sh",
            tags.buildStage,
            "-lc",
            "npm run typecheck --if-present && npm run lint --if-present",
          ],
          { maxBuffer: 16 * 1024 * 1024 },
        );
      } catch (error) {
        // commandErrorText, not error.message: tsc/eslint report errors on STDOUT, and an
        // execFile error's message carries only the command line + stderr.
        const raw = commandErrorText(error);
        await untagQuietly([tags.buildStage]);
        return { ok: false, output: raw.split("\n").slice(-30).join("\n") };
      }
      // The runtime stage inherits the build stage, so this is cheap (cache hits + tiny layers).
      await exec("docker", ["build", "-t", tags.runtime, buildDir], opts);
      provenance.runtimeDigest = await inspectImageDigest(tags.runtime);
      provenance.buildDigest = await inspectImageDigest(tags.buildStage);
      await verifyBuildImage(provenance);
      await verifyArtifactImage(provenance.runtimeDigest, provenance);
      return { ok: true, provisionalTag: tags.runtime, provenance };
    } catch (error) {
      // commandErrorText again: a docker CLI without buildx falls back to the legacy builder,
      // which streams build-step output (the compiler's own lines) to STDOUT — error.message
      // has only stderr, which reduced real compile failures to "returned a non-zero code: 1".
      const raw = commandErrorText(error);
      if (isDockerUnavailableError(error)) {
        console.warn(
          `[publish-build] ${normalizeDockerCliError(error, "build this change").message}`,
        );
        return { ok: true, skipped: true };
      }
      await untagQuietly([tags.runtime, tags.buildStage]);
      return { ok: false, output: extractBuildError(raw) };
    }
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

/**
 * Promote a publish build's provisional image to a commit's real tags (§3.2): after the commit
 * lands and Releases are cut, `docker tag` the provisional runtime + `-build` pair onto
 * `harnesst/proj-<id8>[-member]:<sha12>` (+`-build` — the suffix convention is load-bearing, see
 * `buildStageTagFor`). The Release then carries the runtime tag as its `imageRef`, so the deploy
 * (`rebuild: false`) skips its own build — each change is Docker-built once.
 */
export async function promoteProvisionalImage(input: {
  provisionalTag: string;
  projectId: string;
  gitSha: string;
  agentRoot?: string;
  provenance: ArtifactProvenance;
  repo: { owner: string; repo: string };
  installationId: string | number;
  injectTeammateTool?: boolean;
}): Promise<BuiltArtifact> {
  const workDir = await mkdtemp(path.join(tmpdir(), "harnesst-promote-"));
  try {
    const sourceInput = { ...input, ref: input.gitSha };
    const srcDir = await fetchSource(sourceInput, workDir);
    const committed = await prepareSource(sourceInput, srcDir);
    if (
      committed.sourceDigest !== input.provenance.sourceDigest ||
      committed.contextDigest !== input.provenance.contextDigest ||
      committed.agentRoot !== input.provenance.agentRoot
    ) {
      throw new Error(
        "Artifact verification failed: published commit differs from the staged build",
      );
    }
    await verifyBuildImage(input.provenance);
    await verifyArtifactImage(input.provenance.runtimeDigest, input.provenance);
    const { member } = projectDirOf(input.agentRoot);
    const tags = imageTags(input.projectId, input.gitSha, member);
    // Tags are mutable pointers. Promotion must use the immutable IDs verified at build time.
    await exec("docker", ["tag", input.provenance.runtimeDigest, tags.runtime]);
    await exec("docker", [
      "tag",
      input.provenance.buildDigest,
      tags.buildStage,
    ]);
    return {
      imageRef: tags.runtime,
      digest: input.provenance.runtimeDigest,
      provenance: { ...input.provenance, gitSha: input.gitSha },
    };
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

/**
 * Drop provisional publish tags (and their `-build` stages) once a publish is over — promoted
 * images keep their real tags; a failed publish leaves nothing behind. Best-effort by design:
 * the sandbox reaper prunes any stragglers a crash strands.
 */
export async function removeProvisionalImages(
  provisionalTags: string[],
): Promise<void> {
  await untagQuietly(
    provisionalTags.flatMap((tag) => [tag, buildStageTagFor(tag)]),
  );
}

/**
 * Pull the tool/compiler output out of buildkit's progress stream: the step-output lines
 * (`#N <seconds> <message>`), which is what a human needs to fix the code. Falls back to the
 * error's tail when nothing matches.
 */
export function extractBuildError(raw: string): string {
  const stepLines = [...raw.matchAll(/^#\d+ \d+\.\d+ (.*)$/gm)].map(
    (m) => m[1],
  );
  const meaningful = stepLines.filter((l) => l.trim().length > 0);
  if (meaningful.length > 0) return meaningful.join("\n");
  return raw.split("\n").slice(-15).join("\n");
}
