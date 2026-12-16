/** Who and what the value pages' actions act on (#435): the right agent, and a key shown once. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getWorkspaceAgent: vi.fn(),
  saveValueSettings: vi.fn(),
  listAgentEvents: vi.fn(),
  resolveAgentContext: vi.fn(),
  rotate: vi.fn(),
  revoke: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
  audit: vi.fn(),
}));

vi.mock("~/auth/session.server", () => ({
  getSessionAuth: async () => ({ user: { id: "user_1" } }),
  sessionLoader: (_args: unknown, run: (context: unknown) => unknown) =>
    run({ auth: { user: { id: "user_1" } } }),
}));
vi.mock("~/value/viewer.server", () => ({
  requireWorkspaceMember: async () => ({ orgId: "org_1", userId: "user_1" }),
}));
vi.mock("~/value/agents.server", () => ({ getWorkspaceAgent: mocks.getWorkspaceAgent }));
vi.mock("~/value/settings.server", () => ({
  getValueSettings: async () => null,
  saveValueSettings: mocks.saveValueSettings,
}));
vi.mock("~/value/agent-page.server", () => ({
  getLastReceivedEvent: async () => null,
  listAgentEvents: mocks.listAgentEvents,
}));
vi.mock("~/value/timezone.server", () => ({
  getWorkspaceTimezone: async () => ({ timeZone: "UTC", isSet: false }),
}));
vi.mock("~/value/external.server", () => ({
  rotateExternalAgentKey: mocks.rotate,
  revokeExternalAgentKey: mocks.revoke,
  updateExternalAgent: mocks.update,
  deleteExternalAgent: mocks.remove,
  getExternalAgentKey: async () => null,
}));
vi.mock("~/managed/audit.server", () => ({ recordAudit: mocks.audit }));
vi.mock("~/project/guard.server", () => ({
  requireProject: async () => ({ id: "proj_1", orgId: "org_1", slug: "shop" }),
  requireRepo: (project: unknown) => project,
}));
vi.mock("~/project/agent-context.server", () => ({
  agentFromParams: (params: { agentName?: string }) => params.agentName ?? null,
  resolveAgentContext: mocks.resolveAgentContext,
}));
vi.mock("~/components/shell", () => ({}));

import { action as connection } from "~/routes/org-chart.agents.$agentId.connection";
import { loader as eventsLoader } from "~/routes/org-chart.agents.$agentId.events";
import { action as agentValue } from "~/routes/org-chart.agents.$agentId.value";
import { action as repoValue } from "~/routes/projects.$projectId.settings.value";

const external = {
  source: "external",
  id: "ext_1",
  name: "Scout",
  project: null,
  external: { software: "HubSpot", role: null, cadence: "none", createdAt: new Date() },
};
const harnesst = { source: "harnesst", id: "agent_1", name: "bob", project: {}, external: null };

const args = (fields: Record<string, string>, params: Record<string, string>) =>
  ({
    request: new Request("http://localhost/x", {
      method: "POST",
      body: new URLSearchParams(fields),
    }),
    params,
    context: {},
  }) as never;

const VALUE_FORM = {
  trackValue: "on",
  eventName: "report.sent",
  unit: "report",
  minutesPerUnit: "30",
  hourlyCost: "60",
  revenuePerUnit: "",
  valueBasis: "measured",
};
const notFound = { init: { status: 404 } };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getWorkspaceAgent.mockResolvedValue(external);
  mocks.rotate.mockResolvedValue("edn_secret");
});

describe("connection action", () => {
  const run = (fields: Record<string, string>) => connection(args(fields, { agentId: "ext_1" }));

  it("returns a new key once and leaves it out of the audit log", async () => {
    expect(await run({ intent: "rotate-key" })).toEqual({ ok: true, apiKey: "edn_secret" });
    expect(mocks.audit).toHaveBeenCalledOnce();
    expect(JSON.stringify(mocks.audit.mock.calls)).not.toContain("edn_secret");
  });

  it("returns no key when revoking, so the page stops showing the old one", async () => {
    expect(await run({ intent: "revoke-key" })).toEqual({ ok: true });
    expect(mocks.revoke).toHaveBeenCalledWith("ext_1");
  });

  it("saves valid details and refuses invalid ones", async () => {
    const details = { name: "Scout 2", software: "Xero", role: "", cadence: "weekly" };
    expect(await run({ intent: "update", ...details })).toEqual({ ok: true });
    expect(mocks.update).toHaveBeenCalledWith("ext_1", { ...details, role: null });
    mocks.update.mockClear();
    expect(await run({ intent: "update", ...details, name: "" })).toMatchObject({ ok: false });
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("goes back to the chart after deleting", async () => {
    const response = await run({ intent: "delete" }).then(
      () => null,
      (thrown: Response) => thrown,
    );
    expect(mocks.remove).toHaveBeenCalledWith("ext_1");
    expect(response?.headers.get("location")).toBe("/org-chart");
  });

  it.each([
    ["another workspace's agent", null],
    ["a harnesst agent", harnesst],
  ])("is a 404 for %s, and changes nothing", async (_name, agent) => {
    mocks.getWorkspaceAgent.mockResolvedValue(agent);
    for (const intent of ["rotate-key", "revoke-key", "update", "delete"]) {
      await expect(run({ intent })).rejects.toMatchObject(notFound);
    }
    for (const write of [mocks.rotate, mocks.revoke, mocks.update, mocks.remove, mocks.audit]) {
      expect(write).not.toHaveBeenCalled();
    }
  });

  it("does nothing for an unknown intent", async () => {
    expect(await run({ intent: "explode" })).toMatchObject({ ok: false });
    expect(mocks.audit).not.toHaveBeenCalled();
  });
});

describe("value settings on the dashboard", () => {
  it("saves and audits valid settings", async () => {
    expect(await agentValue(args(VALUE_FORM, { agentId: "ext_1" }))).toEqual({ ok: true });
    expect(mocks.saveValueSettings).toHaveBeenCalledWith(
      "org_1",
      external,
      expect.objectContaining({ minutesPerUnit: 30, revenuePerUnit: 0 }),
    );
    expect(mocks.audit).toHaveBeenCalledOnce();
  });

  it("saves nothing when a rate is invalid", async () => {
    const result = await agentValue(args({ ...VALUE_FORM, hourlyCost: "-1" }, { agentId: "ext_1" }));
    expect(result).toMatchObject({ ok: false });
    expect(mocks.saveValueSettings).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });
});

describe("value settings in a repo", () => {
  const roster = [
    { id: "agent_0", name: "alice" },
    { id: "agent_1", name: "bob" },
  ];
  const run = (params: Record<string, string>) =>
    repoValue(args(VALUE_FORM, { projectId: "shop", ...params }));

  beforeEach(() => {
    mocks.getWorkspaceAgent.mockResolvedValue(harnesst);
    // As the real one does, an unknown name falls back to the first member.
    mocks.resolveAgentContext.mockImplementation(async (_id: string, name: string | null) => ({
      roster,
      active: roster.find((a) => a.name === name) ?? roster[0],
      isTeam: true,
    }));
  });

  it("saves for the member the URL names", async () => {
    expect(await run({ agentName: "bob" })).toEqual({ ok: true });
    expect(mocks.getWorkspaceAgent).toHaveBeenCalledWith("org_1", "agent_1");
  });

  it("is a 404 for an unknown member instead of editing the first one", async () => {
    await expect(run({ agentName: "mallory" })).rejects.toMatchObject(notFound);
    expect(mocks.saveValueSettings).not.toHaveBeenCalled();
  });

  it("sends a team repo's own URL to its settings", async () => {
    const response = await run({}).then(
      () => null,
      (thrown: Response) => thrown,
    );
    expect(response?.headers.get("location")).toBe("/repos/shop/settings");
    expect(mocks.saveValueSettings).not.toHaveBeenCalled();
  });

  it("needs no member name in a single-agent repo", async () => {
    mocks.resolveAgentContext.mockResolvedValue({
      roster: [roster[1]],
      active: roster[1],
      isTeam: false,
    });
    expect(await run({})).toEqual({ ok: true });
    expect(mocks.getWorkspaceAgent).toHaveBeenCalledWith("org_1", "agent_1");
  });
});

describe("events loader", () => {
  const load = (query: string) =>
    eventsLoader({
      request: new Request(`http://localhost/org-chart/agents/ext_1/events${query}`),
      params: { agentId: "ext_1" },
      context: {},
    } as never);

  it("asks for the filtered page", async () => {
    mocks.listAgentEvents.mockResolvedValue({ events: [], total: 120 });
    expect(await load("?status=failed&page=3")).toMatchObject({ page: 3, pages: 3 });
    expect(mocks.listAgentEvents).toHaveBeenCalledWith("ext_1", {
      status: "failed",
      limit: 50,
      offset: 100,
    });
  });

  it("sends a page past the end to the last one, keeping the filter", async () => {
    mocks.listAgentEvents.mockResolvedValue({ events: [], total: 60 });
    const thrown = await load("?status=failed&page=9").then(
      () => null,
      (response: Response) => response,
    );
    expect(thrown?.headers.get("location")).toBe(
      "/org-chart/agents/ext_1/events?status=failed&page=2",
    );
  });
});
