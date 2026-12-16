/** Settings > General: the timezone intent (#435) must not fall through to the spend limit save. */
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  setTimezone: vi.fn(),
  setSpendLimit: vi.fn(),
  audit: vi.fn(),
  permission: vi.fn(),
}));
vi.mock("~/auth/session.server", () => ({
  getSessionAuth: async () => ({ user: { id: "admin" }, requestHeaders: new Headers() }),
  sessionLoader: vi.fn(),
}));
vi.mock("~/auth/workspace.server", () => ({
  resolveActiveWorkspace: async () => ({ org: { id: "org_1" } }),
  requireWorkspaceAdmin: vi.fn(),
  ensureWorkspace: vi.fn(),
}));
vi.mock("~/lib/auth.server", () => ({ auth: { api: { hasPermission: mocks.permission } } }));
vi.mock("~/managed/audit.server", () => ({ recordAudit: mocks.audit }));
vi.mock("~/managed/billing.server", () => ({ setSpendLimit: mocks.setSpendLimit }));
vi.mock("~/value/timezone.server", () => ({ setWorkspaceTimezone: mocks.setTimezone }));
vi.mock("~/models/provider-connections.server", () => ({}));
vi.mock("~/models/agent-model-config.server", () => ({}));
vi.mock("~/models/union.server", () => ({}));
vi.mock("~/deploy/env-reconcile.server", () => ({}));
vi.mock("~/service-connections/connections.server", () => ({}));
vi.mock("~/org/workspace.server", () => ({}));
vi.mock("~/db/queries.server", () => ({}));
vi.mock("~/auth/project-access.server", () => ({}));
vi.mock("~/seams/index.server", () => ({}));
vi.mock("~/components/model-select", () => ({ ModelSelection: () => null }));
vi.mock("~/components/shell", () => ({ accentText: {} }));

import { action } from "~/routes/settings";

const submit = () =>
  action({
    request: new Request("http://localhost/settings.data", {
      method: "POST",
      body: new URLSearchParams({ intent: "set-timezone", timezone: "Australia/Sydney" }),
    }),
    params: {},
    context: {},
  } as never).catch((thrown: Response) => thrown);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.permission.mockResolvedValue({ success: true });
});

it("saves the timezone and returns to the page without touching the spend limit", async () => {
  mocks.setTimezone.mockResolvedValue({ ok: true });
  const response = (await submit()) as Response;
  expect(response.headers.get("location")).toBe("/settings");
  expect(mocks.setTimezone).toHaveBeenCalledWith("org_1", "Australia/Sydney");
  expect(mocks.audit).toHaveBeenCalledOnce();
  expect(mocks.setSpendLimit).not.toHaveBeenCalled();
});

it("reports a refused timezone and records nothing", async () => {
  mocks.setTimezone.mockResolvedValue({ ok: false, error: "no" });
  expect(await submit()).toEqual({ error: "no" });
  expect(mocks.audit).not.toHaveBeenCalled();
  expect(mocks.setSpendLimit).not.toHaveBeenCalled();
});

it("refuses someone who can't manage the workspace", async () => {
  mocks.permission.mockResolvedValue({ success: false });
  expect(((await submit()) as Response).status).toBe(403);
  expect(mocks.setTimezone).not.toHaveBeenCalled();
});
