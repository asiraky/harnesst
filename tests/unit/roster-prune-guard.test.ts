/**
 * Removing a member cascades its environments, secrets and recorded events away, so a tree that is
 * stale or incomplete must never be enough to do it (issue #435).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { syncProjectAgents } from "~/db/queries.server";
import { EMPTY_TEAM_MARKER } from "~/eve/parse";
import { syncRosterFromTree } from "~/project/agent-context.server";
import { makeFakeStore, type FakeStore } from "../fakes/store";

const PROJECT = "proj_1";
const file = (member: string) => `agents/${member}/agent/agent.ts`;

let store: FakeStore;
beforeEach(() => {
  store = makeFakeStore();
  store.seedProject({ id: PROJECT, orgId: "org_1", repoOwner: "acme", repoName: "team" });
  for (const name of ["ivy", "otto"]) {
    store.seedAgent({
      id: `a_${name}`,
      projectId: PROJECT,
      name,
      root: `agents/${name}/agent`,
    });
  }
});

const members = async () =>
  (await store.agents.listByProject(PROJECT)).map((a) => `${a.id}:${a.name}`).sort();

/** Sync from `seen`, with the repo really holding `actual` (null: it can't be read). */
async function sync(
  seen: { paths: string[]; truncated?: boolean },
  actual: { paths: string[]; truncated?: boolean } | null,
) {
  const readTree = vi.fn(async () => actual);
  const roster = await store.agents.listByProject(PROJECT);
  await syncRosterFromTree(PROJECT, { roster, isTeam: true }, seen, store, readTree);
  return readTree;
}

describe("syncRosterFromTree", () => {
  it("keeps a member a stale tree doesn't show", async () => {
    await sync({ paths: [file("ivy")] }, { paths: [file("ivy"), file("otto")] });
    expect(await members()).toEqual(["a_ivy:ivy", "a_otto:otto"]);
  });

  it("removes a member once the current tree confirms it is gone", async () => {
    await sync({ paths: [file("ivy")] }, { paths: [file("ivy")] });
    expect(await members()).toEqual(["a_ivy:ivy"]);
  });

  it("removes nobody when the current tree can't be read", async () => {
    await sync({ paths: [file("ivy")] }, null);
    expect(await members()).toEqual(["a_ivy:ivy", "a_otto:otto"]);
  });

  it("removes nobody on a truncated listing, but still adds who it shows", async () => {
    const truncated = { paths: [file("ivy"), file("quinn")], truncated: true };
    await sync(truncated, truncated);
    const names = (await store.agents.listByProject(PROJECT)).map((a) => a.name).sort();
    expect(names).toEqual(["ivy", "otto", "quinn"]);
  });

  it("empties a team only when the current tree is a complete, empty one", async () => {
    const empty = { paths: [EMPTY_TEAM_MARKER] };
    await sync(empty, { ...empty, truncated: true });
    expect(await members()).toEqual(["a_ivy:ivy", "a_otto:otto"]);
    await sync(empty, empty);
    expect(await members()).toEqual([]);
  });

  it("acts on the current tree, not the stale one, when they disagree", async () => {
    await sync({ paths: [file("ivy")] }, { paths: [file("otto")] });
    expect(await members()).toEqual(["a_otto:otto"]);
  });

  it("keeps a member another request registered after this one read the roster", async () => {
    const roster = (await store.agents.listByProject(PROJECT)).filter((a) => a.name === "ivy");
    const tree = { paths: [file("quinn")] };
    await syncRosterFromTree(PROJECT, { roster, isTeam: true }, tree, store, async () => tree);
    const names = (await store.agents.listByProject(PROJECT)).map((a) => a.name).sort();
    expect(names).toEqual(["otto", "quinn"]);
  });

  it("lands a pending rename in place without needing a second read", async () => {
    await store.agents.setPendingName("a_otto", "oscar");
    const readTree = await sync({ paths: [file("ivy"), file("oscar")] }, null);
    expect(await members()).toEqual(["a_ivy:ivy", "a_otto:oscar"]);
    expect(readTree).not.toHaveBeenCalled();
  });

  it("doesn't re-read the repo when nobody is missing", async () => {
    const readTree = await sync({ paths: [file("ivy"), file("otto"), file("quinn")] }, null);
    expect(await members()).toHaveLength(3);
    expect(readTree).not.toHaveBeenCalled();
  });
});

describe("syncProjectAgents with a limited removal list", () => {
  it("leaves an absent member's environment running while applying the rest", async () => {
    store.seedEnvironment({ id: "env_otto", projectId: PROJECT, agentId: "a_otto", name: "production" });
    await store.agents.setPendingName("a_ivy", "iris");

    await syncProjectAgents(
      PROJECT,
      [{ name: "iris", root: "agents/iris/agent" }],
      store,
      undefined,
      { mayRemove: new Set() },
    );

    expect(await members()).toEqual(["a_ivy:iris", "a_otto:otto"]);
    expect(await store.environments.listByAgent("a_otto")).toHaveLength(1);
  });
});
