import { mkdir } from "node:fs/promises";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { BASH_TOOL_SOURCE } from "~/deploy/bash-tool-template";
import { EVENTS_MODULE_MARKER, eventsModuleSource } from "~/eve/events-module";
import {
  ORG_MODEL_MODULE_MARKER,
  orgModelModuleSource,
} from "~/eve/org-model-module";
import { NOTIFY_USER_TOOL_SOURCE } from "~/team/tool-template";

type ExecCallback = (
  error: Error | null,
  stdout: string,
  stderr: string,
) => void;

type ExecOptionsOrCallback =
  { maxBuffer?: number; timeout?: number } | ExecCallback;

function execCallback(
  optionsOrCallback: ExecOptionsOrCallback,
  maybeCallback?: ExecCallback,
): ExecCallback {
  return typeof optionsOrCallback === "function"
    ? optionsOrCallback
    : maybeCallback!;
}

function defaultExecFile(
  cmd: string,
  args: string[],
  optionsOrCallback: ExecOptionsOrCallback,
  maybeCallback?: ExecCallback,
) {
  const callback = execCallback(optionsOrCallback, maybeCallback);

  if (cmd === "mkdir") {
    mkdir(args[1], { recursive: true }).then(
      () => callback(null, "", ""),
      (error) => callback(error, "", ""),
    );
    return;
  }

  if (cmd === "tar") {
    const target = args[args.indexOf("-C") + 1];
    mkdir(target, { recursive: true }).then(
      () => callback(null, "", ""),
      (error) => callback(error, "", ""),
    );
    return;
  }

  callback(null, "", "");
}

const execFile = vi.fn(defaultExecFile);

vi.mock("node:child_process", () => ({ execFile }));

vi.mock("~/github/client.server", () => ({
  getInstallationOctokit: vi.fn(async () => ({
    request: vi.fn(async () => ({ data: new ArrayBuffer(0) })),
  })),
}));

vi.mock("~/deploy/artifact-provenance.server", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("~/deploy/artifact-provenance.server")
  >()),
  inspectImageDigest: vi.fn(async () => "sha256:" + "a".repeat(64)),
  verifyArtifactImage: vi.fn(async () => {}),
  verifyBuildImage: vi.fn(async () => {}),
}));

// Wrap writeFile and lutimes so build-context injection and mtime normalization are
// observable — both still hit the real temp dir.
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    writeFile: vi.fn((...args: Parameters<typeof actual.writeFile>) =>
      actual.writeFile(...args),
    ),
    lutimes: vi.fn((...args: Parameters<typeof actual.lutimes>) =>
      actual.lutimes(...args),
    ),
  };
});

describe("buildStagedTree", () => {
  beforeEach(() => {
    execFile.mockClear();
    execFile.mockImplementation(defaultExecFile);
  });

  it("fails deploy builds fast when the Docker daemon is unhealthy", async () => {
    const { buildEveImage } = await import("~/deploy/eve-image.server");

    execFile.mockImplementationOnce(
      (
        _cmd: string,
        _args: string[],
        optionsOrCallback:
          | { maxBuffer?: number; timeout?: number }
          | ((error: Error | null, stdout: string, stderr: string) => void),
        maybeCallback?: (
          error: Error | null,
          stdout: string,
          stderr: string,
        ) => void,
      ) => {
        const callback =
          typeof optionsOrCallback === "function"
            ? optionsOrCallback
            : maybeCallback!;
        const stderr =
          "ERROR: request returned 500 Internal Server Error for API route and version http://%2FUsers%2Faaron%2F.docker%2Frun%2Fdocker.sock/_ping";
        const error = Object.assign(
          new Error(`Command failed: docker version\n${stderr}`),
          {
            stderr,
          },
        );
        callback(error, "", stderr);
      },
    );

    await expect(
      buildEveImage({
        projectId: "proj_1",
        repo: { owner: "acme", repo: "agents" },
        ref: "abc123",
        installationId: "inst_1",
      }),
    ).rejects.toMatchObject({
      name: "DockerUnavailableError",
      message: expect.stringContaining("Docker is not responding"),
    });

    expect(execFile).toHaveBeenCalledWith(
      "docker",
      ["version", "--format", "{{.Server.Version}}"],
      expect.objectContaining({ timeout: 10_000 }),
      expect.any(Function),
    );
  });

  it("reports Eve build errors without the full docker transcript", async () => {
    const { buildEveImage } = await import("~/deploy/eve-image.server");

    execFile.mockImplementation(
      (
        cmd: string,
        args: string[],
        optionsOrCallback: ExecOptionsOrCallback,
        maybeCallback?: ExecCallback,
      ) => {
        const callback = execCallback(optionsOrCallback, maybeCallback);
        if (cmd === "docker" && args[0] === "build") {
          const stderr = [
            "#11 [build 7/7] RUN npm exec -- eve build",
            "#11 0.670 The requested module 'eve' does not provide an export named 'defineTool'",
            '#11 ERROR: process "/bin/sh -c npm exec -- eve build" did not complete successfully: exit code: 1',
          ].join("\n");
          const error = Object.assign(
            new Error(`Command failed: docker build\n${stderr}`),
            { stderr },
          );
          callback(error, "", stderr);
          return;
        }
        defaultExecFile(cmd, args, optionsOrCallback, maybeCallback);
      },
    );

    let message = "";
    try {
      await buildEveImage({
        projectId: "proj_1",
        repo: { owner: "acme", repo: "agents" },
        ref: "abc123",
        installationId: "inst_1",
      });
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }

    expect(message).toContain("Agent image build failed");
    expect(message).toContain(
      "The requested module 'eve' does not provide an export named 'defineTool'",
    );
    expect(message).not.toContain("Command failed: docker build");
  });

  it("surfaces legacy-builder compile errors, which arrive on stdout", async () => {
    // A docker CLI without the buildx plugin (some self-host setups) falls back to the
    // legacy builder: build-step output — including the compiler's error — streams to
    // STDOUT, while stderr carries only the deprecation banner and the exit-code line.
    // Reading error.message alone reported "returned a non-zero code: 1" with no cause.
    const { buildStagedTree } = await import("~/deploy/eve-image.server");

    const stdout = [
      "Step 7/7 : RUN npm exec -- eve build",
      " ---> Running in 0123456789ab",
      "The requested module 'eve' does not provide an export named 'defineDynamic'",
    ].join("\n");
    const stderr = [
      "DEPRECATED: The legacy builder is deprecated and will be removed in a future release.",
      "The command '/bin/sh -c npm exec -- eve build' returned a non-zero code: 1",
    ].join("\n");

    execFile.mockImplementation(
      (
        cmd: string,
        args: string[],
        optionsOrCallback: ExecOptionsOrCallback,
        maybeCallback?: ExecCallback,
      ) => {
        const callback = execCallback(optionsOrCallback, maybeCallback);
        if (cmd === "docker" && args[0] === "build") {
          const error = Object.assign(
            new Error(`Command failed: docker build\n${stderr}`),
            { stdout, stderr },
          );
          callback(error, stdout, stderr);
          return;
        }
        defaultExecFile(cmd, args, optionsOrCallback, maybeCallback);
      },
    );

    const result = await buildStagedTree({
      projectId: "proj_1",
      repo: { owner: "acme", repo: "agents" },
      ref: "abc123",
      installationId: "inst_1",
      overlay: [],
    });

    expect(result.ok).toBe(false);
    expect(result.ok ? "" : result.output).toContain(
      "does not provide an export named 'defineDynamic'",
    );
  });

  it("surfaces typecheck/lint failures, which tsc and eslint print on stdout", async () => {
    const { buildStagedTree } = await import("~/deploy/eve-image.server");

    const tscOutput =
      "agent/agent.ts(4,10): error TS2305: Module 'eve' has no exported member 'defineDynamic'.";
    execFile.mockImplementation(
      (
        cmd: string,
        args: string[],
        optionsOrCallback: ExecOptionsOrCallback,
        maybeCallback?: ExecCallback,
      ) => {
        const callback = execCallback(optionsOrCallback, maybeCallback);
        if (cmd === "docker" && args[0] === "run") {
          const error = Object.assign(new Error("Command failed: docker run"), {
            stdout: tscOutput,
            stderr: "",
          });
          callback(error, tscOutput, "");
          return;
        }
        defaultExecFile(cmd, args, optionsOrCallback, maybeCallback);
      },
    );

    const result = await buildStagedTree({
      projectId: "proj_1",
      repo: { owner: "acme", repo: "agents" },
      ref: "abc123",
      installationId: "inst_1",
      overlay: [],
    });

    expect(result.ok).toBe(false);
    expect(result.ok ? "" : result.output).toContain("error TS2305");
  });

  it("skips publish checks when the Docker daemon is unavailable", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const { buildStagedTree } = await import("~/deploy/eve-image.server");

      execFile.mockImplementationOnce(
        (
          _cmd: string,
          _args: string[],
          optionsOrCallback:
            | { maxBuffer?: number; timeout?: number }
            | ((error: Error | null, stdout: string, stderr: string) => void),
          maybeCallback?: (
            error: Error | null,
            stdout: string,
            stderr: string,
          ) => void,
        ) => {
          const callback =
            typeof optionsOrCallback === "function"
              ? optionsOrCallback
              : maybeCallback!;
          const error = Object.assign(
            new Error("Command failed: docker version"),
            {
              killed: true,
              signal: "SIGTERM",
            },
          );
          callback(error, "", "");
        },
      );

      await expect(
        buildStagedTree({
          projectId: "proj_1",
          repo: { owner: "acme", repo: "agents" },
          ref: "abc123",
          installationId: "inst_1",
          overlay: [],
        }),
      ).resolves.toEqual({ ok: true, skipped: true });
    } finally {
      warn.mockRestore();
    }
  });

  it("creates a missing new-member package directory before adding the Dockerfile", async () => {
    const { buildStagedTree } = await import("~/deploy/eve-image.server");

    await expect(
      buildStagedTree({
        projectId: "proj_1",
        repo: { owner: "acme", repo: "agents" },
        ref: "abc123",
        installationId: "inst_1",
        agentRoot: "agents/cloudflare-dev/agent",
        overlay: [
          {
            path: "agents/cloudflare-dev/package.json",
            content: JSON.stringify({ scripts: { build: "eve build" } }),
          },
          {
            path: "agents/cloudflare-dev/agent/agent.ts",
            content: "export default {};",
          },
        ],
      }),
    ).resolves.toMatchObject({
      ok: true,
      provisionalTag: expect.stringMatching(
        /^harnesst\/publish-check:proj-proj_1-cloudflare-dev-/,
      ),
      provenance: { agentRoot: "agents/cloudflare-dev/agent" },
    });

    expect(execFile).toHaveBeenCalledWith(
      "docker",
      expect.arrayContaining(["build", "--target", "build"]),
      expect.any(Object),
      expect.any(Function),
    );
  });
});

/**
 * Issue #375 — the build context must be byte- AND mtime-identical between publishes of
 * unchanged content, or `COPY . .` busts docker's layer cache and every member rebuilds fully.
 */
describe("build-context mtime normalization (issue #375)", () => {
  beforeEach(() => {
    execFile.mockClear();
    execFile.mockImplementation(defaultExecFile);
  });

  it("normalizes the staged tree after its last context write", async () => {
    const { buildStagedTree } = await import("~/deploy/eve-image.server");
    const fsp = await import("node:fs/promises");
    const writeFile = fsp.writeFile as unknown as ReturnType<typeof vi.fn>;
    const lutimes = fsp.lutimes as unknown as ReturnType<typeof vi.fn>;
    writeFile.mockClear();
    lutimes.mockClear();

    await buildStagedTree({
      projectId: "proj_1",
      repo: { owner: "acme", repo: "agents" },
      ref: "abc123",
      installationId: "inst_1",
      overlay: [{ path: "agent/agent.ts", content: "export default {};" }],
    });

    expect(lutimes).toHaveBeenCalled();
    // Every injection write lands BEFORE the final normalization pass — a write after it would
    // re-dirty the tree and silently bust the cache again.
    const lastWrite = Math.max(...writeFile.mock.invocationCallOrder);
    const lastNormalize = Math.max(...lutimes.mock.invocationCallOrder);
    expect(lastNormalize).toBeGreaterThan(lastWrite);
  });

  it("normalizes unchanged bytes deterministically and changes timestamps for same-length edits, including dangling symlinks", async () => {
    const { normalizeContextMtimes } =
      await import("~/deploy/eve-image.server");
    const { mkdtemp, lstat, symlink } =
      await vi.importActual<typeof import("node:fs/promises")>(
        "node:fs/promises",
      );
    const { writeFile: realWriteFile } =
      await vi.importActual<typeof import("node:fs/promises")>(
        "node:fs/promises",
      );
    const os = await import("node:os");
    const path = await import("node:path");

    const dir = await mkdtemp(path.join(os.tmpdir(), "harnesst-mtime-"));
    await mkdir(path.join(dir, "a/b"), { recursive: true });
    await realWriteFile(path.join(dir, "a/b/file.ts"), "x");
    // GitHub tarballs can contain symlinks to paths outside the archive — `utimes` would
    // follow this one and throw ENOENT; `lutimes` stamps the link itself.
    await symlink("./does-not-exist", path.join(dir, "a/dangling"));

    await normalizeContextMtimes(dir);

    const targets = [dir, "a", "a/b", "a/b/file.ts", "a/dangling"].map((s) =>
      s === dir ? dir : path.join(dir, s),
    );
    const before = await Promise.all(
      targets.map(async (target) => (await lstat(target)).mtime.getTime()),
    );
    await normalizeContextMtimes(dir);
    expect(
      await Promise.all(
        targets.map(async (target) => (await lstat(target)).mtime.getTime()),
      ),
    ).toEqual(before);
    await realWriteFile(path.join(dir, "a/b/file.ts"), "y");
    await normalizeContextMtimes(dir);
    expect(
      (await lstat(path.join(dir, "a/b/file.ts"))).mtime.getTime(),
    ).not.toBe(before[3]);
  });
});

/**
 * The generated agent Dockerfile — the contract the deploy pipeline bakes into every image.
 *
 * Pins the fix for the sandbox-template bug: images must boot via `eve start` (which prewarms
 * `eve-sbx-tpl-*` template images BEFORE the server binds its port) from a runtime stage that
 * inherits the full build stage (`eve start` needs node_modules + .eve/compile). Booting the
 * raw Nitro entry left every skills/bootstrap-carrying agent permanently unable to use its
 * bash tools (SandboxTemplateNotProvisionedError; self-heal is disabled for built servers).
 */
describe("ask-teammate tool injection (D2)", () => {
  beforeEach(() => {
    execFile.mockClear();
    execFile.mockImplementation(defaultExecFile);
  });

  async function writeCalls() {
    const fsp = await import("node:fs/promises");
    return (fsp.writeFile as unknown as ReturnType<typeof vi.fn>).mock
      .calls as [string, string][];
  }

  it("bakes the generated tool into a team member's build context", async () => {
    const { buildEveImage } = await import("~/deploy/eve-image.server");
    const fsp = await import("node:fs/promises");
    (fsp.writeFile as unknown as ReturnType<typeof vi.fn>).mockClear();

    // Injection happens in fetchSource, before the docker build — the build result is irrelevant
    // to this assertion (the mocked docker CLI isn't wired for a full success path).
    await buildEveImage({
      projectId: "proj_1",
      repo: { owner: "acme", repo: "agents" },
      ref: "abc123",
      installationId: "inst_1",
      agentRoot: "agents/deployer/agent",
      injectTeammateTool: true,
    }).catch(() => {});

    const calls = await writeCalls();
    for (const file of ["ask-teammate.ts", "tell-teammate.ts"]) {
      const toolWrite = calls.find(([p]) =>
        String(p).endsWith(`agents/deployer/agent/tools/${file}`),
      );
      expect(toolWrite).toBeTruthy();
      expect(String(toolWrite![1])).toContain("defineDynamic");
      expect(String(toolWrite![1])).toContain('"session.started"');
      expect(String(toolWrite![1])).toContain("defineTool");
      expect(String(toolWrite![1])).toContain("/api/team/ask");
    }
  });

  it("does not inject when the flag is unset (single-agent / non-member builds)", async () => {
    const { buildEveImage } = await import("~/deploy/eve-image.server");
    const fsp = await import("node:fs/promises");
    (fsp.writeFile as unknown as ReturnType<typeof vi.fn>).mockClear();

    await buildEveImage({
      projectId: "proj_1",
      repo: { owner: "acme", repo: "agents" },
      ref: "abc123",
      installationId: "inst_1",
    }).catch(() => {});

    const toolWrite = (await writeCalls()).find(
      ([p]) =>
        String(p).endsWith("tools/ask-teammate.ts") ||
        String(p).endsWith("tools/tell-teammate.ts"),
    );
    expect(toolWrite).toBeUndefined();
  });
});

/** #343 — the non-blocking FOH notification tool is platform machinery in every image. */
describe("notify-user tool injection", () => {
  beforeEach(() => {
    execFile.mockClear();
    execFile.mockImplementation(defaultExecFile);
  });

  it("bakes exactly one notification tool into single-agent and team-member builds", async () => {
    const { buildEveImage } = await import("~/deploy/eve-image.server");
    const fsp = await import("node:fs/promises");

    for (const agentRoot of [undefined, "agents/deployer/agent"]) {
      (fsp.writeFile as unknown as ReturnType<typeof vi.fn>).mockClear();
      await buildEveImage({
        projectId: "proj_1",
        repo: { owner: "acme", repo: "agents" },
        ref: "abc123",
        installationId: "inst_1",
        agentRoot,
      }).catch(() => {});

      const writes = (fsp.writeFile as unknown as ReturnType<typeof vi.fn>).mock
        .calls as [string, string][];
      expect(
        writes.filter(([, source]) => source === NOTIFY_USER_TOOL_SOURCE),
      ).toHaveLength(1);
    }
  });
});

/**
 * WS2 — the run-reporting hook is injected into EVERY agent image, with no flag. That is the
 * point: run visibility must not depend on an agent being a team member, on a channel, or on the
 * deploy target. It is the same build-context injection the ask-teammate tool uses, and it obeys
 * the same rule — a repo file at that path wins.
 */
describe("harnesst-runs hook injection (WS2)", () => {
  beforeEach(() => {
    execFile.mockClear();
    execFile.mockImplementation(defaultExecFile);
  });

  async function writeCalls() {
    const fsp = await import("node:fs/promises");
    return (fsp.writeFile as unknown as ReturnType<typeof vi.fn>).mock
      .calls as [string, string][];
  }

  async function build(over: Record<string, unknown> = {}) {
    const { buildEveImage } = await import("~/deploy/eve-image.server");
    const fsp = await import("node:fs/promises");
    (fsp.writeFile as unknown as ReturnType<typeof vi.fn>).mockClear();
    await buildEveImage({
      projectId: "proj_1",
      repo: { owner: "acme", repo: "agents" },
      ref: "abc123",
      installationId: "inst_1",
      ...over,
    } as never).catch(() => {});
    return writeCalls();
  }

  it("bakes the hook into a plain single-agent build context", async () => {
    const hookWrite = (await build()).find(([p]) =>
      String(p).endsWith("agent/hooks/harnesst-runs.ts"),
    );

    expect(hookWrite).toBeTruthy();
    expect(String(hookWrite![1])).toContain("defineHook");
    expect(String(hookWrite![1])).toContain("HARNESST_RUNS_URL");
  });

  it("bakes it beside a team member's agent, not at the repo root", async () => {
    const hookWrite = (
      await build({ agentRoot: "agents/deployer/agent" })
    ).find(([p]) => String(p).endsWith("harnesst-runs.ts"));

    expect(String(hookWrite?.[0])).toContain(
      "agents/deployer/agent/hooks/harnesst-runs.ts",
    );
  });

  it("does not overwrite a repo's own file at that path", async () => {
    const { mkdir: realMkdir, writeFile: realWriteFile } =
      await vi.importActual<typeof import("node:fs/promises")>(
        "node:fs/promises",
      );
    const path = await import("node:path");
    // The staged tree is created by the mocked `tar`/`mkdir` exec; drop a repo-authored hook into
    // it the moment the extraction directory appears.
    execFile.mockImplementation(
      (cmd, args, optionsOrCallback, maybeCallback) => {
        if (cmd === "tar") {
          const target = args[args.indexOf("-C") + 1];
          const callback = execCallback(optionsOrCallback, maybeCallback);
          realMkdir(path.join(target, "agent/hooks"), { recursive: true })
            .then(() =>
              realWriteFile(
                path.join(target, "agent/hooks/harnesst-runs.ts"),
                "// the repo's own hook\n",
              ),
            )
            .then(
              () => callback(null, "", ""),
              (error: Error) => callback(error, "", ""),
            );
          return;
        }
        defaultExecFile(cmd, args, optionsOrCallback, maybeCallback);
      },
    );

    const writes = await build();

    // The Dockerfile write happens earlier in the same function, so its presence proves staging
    // actually reached the injection block rather than bailing out first.
    expect(writes.some(([p]) => String(p).endsWith("Dockerfile"))).toBe(true);
    expect(
      writes.find(([p]) => String(p).endsWith("agent/hooks/harnesst-runs.ts")),
    ).toBeUndefined();
  });
});

/** Every agent root gets the timed bash tool; a repo's own bash tool is left alone. */
describe("bash tool injection", () => {
  beforeEach(() => {
    execFile.mockClear();
    execFile.mockImplementation(defaultExecFile);
  });

  async function buildWithTree(files: Record<string, string>) {
    const { mkdir: realMkdir, writeFile: realWriteFile } =
      await vi.importActual<typeof import("node:fs/promises")>(
        "node:fs/promises",
      );
    const path = await import("node:path");
    execFile.mockImplementation(
      (cmd, args, optionsOrCallback, maybeCallback) => {
        if (cmd === "tar") {
          const target = args[args.indexOf("-C") + 1];
          const callback = execCallback(optionsOrCallback, maybeCallback);
          Promise.all(
            Object.entries(files).map(async ([file, content]) => {
              await realMkdir(path.dirname(path.join(target, file)), {
                recursive: true,
              });
              await realWriteFile(path.join(target, file), content);
            }),
          ).then(
            () => callback(null, "", ""),
            (error: Error) => callback(error, "", ""),
          );
          return;
        }
        defaultExecFile(cmd, args, optionsOrCallback, maybeCallback);
      },
    );
    const { buildEveImage } = await import("~/deploy/eve-image.server");
    const fsp = await import("node:fs/promises");
    (fsp.writeFile as unknown as ReturnType<typeof vi.fn>).mockClear();
    await buildEveImage({
      projectId: "proj_1",
      repo: { owner: "acme", repo: "agents" },
      ref: "abc123",
      installationId: "inst_1",
    }).catch(() => {});
    const writes = (fsp.writeFile as unknown as ReturnType<typeof vi.fn>).mock
      .calls as [string, string][];
    return writes
      .filter(([, source]) => source === BASH_TOOL_SOURCE)
      .map(([p]) => String(p).replace(/^.*?\/agent\//, "agent/"))
      .sort();
  }

  it("writes it at the root and into every declared subagent, nested ones included", async () => {
    expect(
      await buildWithTree({
        "agent/agent.ts": "export default {};",
        "agent/subagents/qa/instructions.md": "qa",
        "agent/subagents/reviewer/instructions.md": "review",
        "agent/subagents/reviewer/subagents/linter/instructions.md": "lint",
      }),
    ).toEqual([
      "agent/subagents/qa/tools/bash.ts",
      "agent/subagents/reviewer/subagents/linter/tools/bash.ts",
      "agent/subagents/reviewer/tools/bash.ts",
      "agent/tools/bash.ts",
    ]);
  });

  it("keeps a repo's own bash tool wherever it has one", async () => {
    expect(
      await buildWithTree({
        "agent/tools/bash.ts": "// the repo's own",
        "agent/subagents/qa/instructions.md": "qa",
      }),
    ).toEqual(["agent/subagents/qa/tools/bash.ts"]);
  });
});

describe("generated platform modules", () => {
  beforeEach(() => {
    execFile.mockClear();
    execFile.mockImplementation(defaultExecFile);
  });

  const modelModuleWrites = (files: Record<string, string>) =>
    moduleWrites("model.ts", files);
  const eventsModuleWrites = async (files: Record<string, string>) =>
    (await moduleWrites("events.ts", files)).map(([, source]) => source);

  async function moduleWrites(name: string, files: Record<string, string>) {
    const { mkdir: realMkdir, writeFile: realWriteFile } =
      await vi.importActual<typeof import("node:fs/promises")>(
        "node:fs/promises",
      );
    const path = await import("node:path");
    execFile.mockImplementation(
      (cmd, args, optionsOrCallback, maybeCallback) => {
        if (cmd === "tar") {
          const target = args[args.indexOf("-C") + 1];
          const callback = execCallback(optionsOrCallback, maybeCallback);
          Promise.all(
            Object.entries(files).map(async ([file, content]) => {
              await realMkdir(path.dirname(path.join(target, file)), {
                recursive: true,
              });
              await realWriteFile(path.join(target, file), content);
            }),
          ).then(
            () => callback(null, "", ""),
            (error: Error) => callback(error, "", ""),
          );
          return;
        }
        defaultExecFile(cmd, args, optionsOrCallback, maybeCallback);
      },
    );
    const { buildEveImage } = await import("~/deploy/eve-image.server");
    const fsp = await import("node:fs/promises");
    (fsp.writeFile as unknown as ReturnType<typeof vi.fn>).mockClear();
    await buildEveImage({
      projectId: "proj_1",
      repo: { owner: "acme", repo: "agents" },
      ref: "abc123",
      installationId: "inst_1",
    }).catch(() => {});
    return (
      (fsp.writeFile as unknown as ReturnType<typeof vi.fn>).mock.calls as [
        string,
        string,
      ][]
    ).filter(([p]) => String(p).endsWith(`/harnesst/${name}`));
  }

  it("adds the events module to a repo that has none (#435)", async () => {
    expect(await eventsModuleWrites({ "agent/agent.ts": "export default {};" })).toEqual([
      eventsModuleSource(),
    ]);
  });

  it("builds an older generation of the events module with the current one", async () => {
    expect(
      await eventsModuleWrites({
        "agent/agent.ts": "export default {};",
        "harnesst/events.ts": `${EVENTS_MODULE_MARKER}\n// an older generation\n`,
      }),
    ).toEqual([eventsModuleSource()]);
  });

  it("leaves a hand-written or current events module alone", async () => {
    for (const source of ["// written by hand\nexport {};\n", eventsModuleSource()]) {
      expect(
        await eventsModuleWrites({
          "agent/agent.ts": "export default {};",
          "harnesst/events.ts": source,
        }),
      ).toEqual([]);
    }
  });

  it("builds an older generation of the module with the current one", async () => {
    const writes = await modelModuleWrites({
      "agent/agent.ts": "export default {};",
      "harnesst/model.ts": `${orgModelModuleSource()}// an older generation\n`,
    });
    expect(writes.map(([, source]) => source)).toEqual([
      orgModelModuleSource(),
    ]);
  });

  it("keeps a module without context validation without it, since only reset opts into that", async () => {
    const writes = await modelModuleWrites({
      "agent/agent.ts": "export default {};",
      "harnesst/model.ts": `${ORG_MODEL_MODULE_MARKER} A pre-validation generation.\nexport {};\n`,
    });
    expect(writes).toHaveLength(1);
    const [, source] = writes[0];
    expect(source).toContain("harnesstCallHeaders");
    expect(source).not.toContain("has no known context window");
  });

  it("leaves a module without the generated header alone", async () => {
    expect(
      await modelModuleWrites({
        "agent/agent.ts": "export default {};",
        "harnesst/model.ts": "// written by hand\nexport {};\n",
      }),
    ).toEqual([]);
  });

  it("does not rewrite a module that is already current", async () => {
    expect(
      await modelModuleWrites({
        "agent/agent.ts": "export default {};",
        "harnesst/model.ts": orgModelModuleSource(),
      }),
    ).toEqual([]);
  });
});

describe("publish artifact provenance", () => {
  beforeEach(() => {
    execFile.mockClear();
    execFile.mockImplementation(defaultExecFile);
  });
  const input = {
    projectId: "proj_1",
    repo: { owner: "acme", repo: "agents" },
    ref: "head",
    installationId: "inst_1",
    taskId: "same-task",
  };
  it("gives repeated and concurrent same-task member builds distinct provisional tags", async () => {
    const { buildStagedTree } = await import("~/deploy/eve-image.server");
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        buildStagedTree({
          ...input,
          agentRoot: `agents/member-${i % 3}/agent`,
          overlay: [
            {
              path: `agents/member-${i % 3}/agent/agent.ts`,
              content: `export default ${i};`,
            },
          ],
        }),
      ),
    );
    expect(results.every((result) => result.ok && result.provenance)).toBe(
      true,
    );
    expect(
      new Set(results.map((result) => result.ok && result.provisionalTag)).size,
    ).toBe(6);
    expect(
      new Set(
        results.map((result) => result.ok && result.provenance?.contextDigest),
      ).size,
    ).toBe(6);
  });
  it("rejects promotion if the committed source differs from the staged bytes", async () => {
    const { buildStagedTree, promoteProvisionalImage } =
      await import("~/deploy/eve-image.server");
    const staged = await buildStagedTree({
      ...input,
      overlay: [{ path: "agent/agent.ts", content: "new" }],
    });
    if (!staged.ok || !staged.provenance || !staged.provisionalTag)
      throw new Error("Expected staged image");
    execFile.mockClear();
    await expect(
      promoteProvisionalImage({
        ...input,
        gitSha: "committed",
        provisionalTag: staged.provisionalTag,
        provenance: staged.provenance,
      }),
    ).rejects.toThrow("published commit differs from the staged build");
    expect(execFile.mock.calls.some(([, args]) => args[0] === "tag")).toBe(
      false,
    );
  });
  it("promotes the verified immutable digests even if provisional tags were reassigned", async () => {
    const { buildStagedTree, promoteProvisionalImage } =
      await import("~/deploy/eve-image.server");
    const staged = await buildStagedTree({ ...input, overlay: [] });
    if (!staged.ok || !staged.provenance || !staged.provisionalTag)
      throw new Error("Expected staged image");
    execFile.mockClear();
    const result = await promoteProvisionalImage({
      ...input,
      gitSha: "committed",
      provisionalTag: staged.provisionalTag,
      provenance: staged.provenance,
    });
    expect(result.provenance?.gitSha).toBe("committed");
    const tagCalls = execFile.mock.calls.filter(
      ([, args]) => args[0] === "tag",
    );
    expect(tagCalls).toHaveLength(2);
    expect(
      tagCalls.every(
        ([, args]) => args[1] === staged.provenance!.runtimeDigest,
      ),
    ).toBe(true);
  });
});
