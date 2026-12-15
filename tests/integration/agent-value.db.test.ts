/** Agent value tracking against Postgres (issue #435): the events route, chart edits and figures. */
import { eq } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";

import type { Figures } from "~/value/types";

const LIVE = process.env.HARNESST_DB_SMOKE === "1";

describe.runIf(LIVE)("agent value tracking against Postgres", () => {
  beforeAll(() => {
    process.env.HARNESST_SECRETS_KEY ||= randomBytes(32).toString("hex");
  });

  async function setup() {
    const { db } = await import("~/db/client.server");
    const { organization } = await import("~/db/auth-schema");
    const { agents, environments, projects } = await import("~/db/schema");
    const orgId = `org_value_${crypto.randomUUID()}`;
    await db
      .insert(organization)
      .values({ id: orgId, name: "Value", slug: orgId, createdAt: new Date() });
    const [project] = await db
      .insert(projects)
      .values({ orgId, name: "team", slug: orgId, layout: "team" })
      .returning();
    const agent = async (name: string) => {
      const [row] = await db
        .insert(agents)
        .values({ projectId: project.id, name, root: `agents/${name}/agent` })
        .returning();
      const [env] = await db
        .insert(environments)
        .values({ agentId: row.id, projectId: project.id, name: "default" })
        .returning();
      return { id: row.id, environmentId: env.id, ref: { source: "harnesst" as const, id: row.id } };
    };
    return {
      db,
      orgId,
      project,
      agent,
      cleanup: () => db.delete(organization).where(eq(organization.id, orgId)),
    };
  }

  const person = (name: string) => ({ name, title: null, initials: name.slice(0, 2) });

  async function send(token: string, over: Record<string, unknown> = {}) {
    const { action } = await import("~/routes/api.events");
    const request = new Request("http://localhost/api/events", {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
      body: JSON.stringify({
        key: crypto.randomUUID(),
        event: "listings.checked",
        status: "succeeded",
        quantity: 100,
        occurredAt: new Date().toISOString(),
        ...over,
      }),
    });
    type Reply = { data: Record<string, unknown>; init: { status?: number } | null };
    const reply = (await Promise.resolve(
      action({ request, params: {} } as unknown as Parameters<typeof action>[0]),
    ).catch((thrown: unknown) => thrown)) as Reply;
    return { status: reply.init?.status ?? 200, body: reply.data };
  }

  const RATES = {
    trackValue: true,
    eventName: "listings.checked",
    unit: "property",
    minutesPerUnit: 6,
    hourlyCost: 50,
    revenuePerUnit: 1,
    valueBasis: "estimated" as const,
  };

  const money = (f: Figures | undefined) =>
    f && { net: f.net, efficiency: f.efficiency, revenue: f.revenue, tokenCost: f.tokenCost };

  it("prices an event on arrival, once, and leaves it alone when the rates change", async () => {
    const { orgId, agent, cleanup } = await setup();
    const { mintAgentEventKey } = await import("~/value/agent-key.server");
    const { saveValueSettings } = await import("~/value/settings.server");
    const { listAgentEvents, loadAgentOverview } = await import("~/value/agent-page.server");
    try {
      const a = await agent("listings");
      const key = mintAgentEventKey(a.environmentId);
      await saveValueSettings(orgId, a.ref, RATES);

      const first = await send(key, { key: "day-1", tokenCost: 2 });
      expect(first).toEqual({ status: 200, body: { ok: true, duplicate: false, live: true } });
      expect((await send(key, { key: "day-1", quantity: 9999 })).body).toMatchObject({
        ok: true,
        duplicate: true,
      });
      await Promise.all([1, 2, 3, 4].map(() => send(key, { key: "day-2", status: "failed", tokenCost: 1 })));

      await saveValueSettings(orgId, a.ref, { ...RATES, hourlyCost: 5000 });
      const { figures } = await loadAgentOverview(orgId, a.id, "all", "UTC");
      // 100 × 6 min at $50/h = $500, plus $100 revenue, less $2 and the failed run's $1.
      expect(figures).toEqual({
        net: 597,
        efficiency: 500,
        efficiencyMinutes: 600,
        revenue: 100,
        tokenCost: 3,
        events: 2,
        succeeded: 1,
        uncosted: 0,
      });
      const { events, total } = await listAgentEvents(a.id, { status: "failed", limit: 10 });
      expect([events.length, total]).toEqual([1, 1]);
      expect(events[0]).toMatchObject({ hourlyCost: 50, efficiencyValue: 0, revenueValue: 0 });
    } finally {
      await cleanup();
    }
  });

  it("stores events from other environments without counting them", async () => {
    const { db, orgId, project, agent, cleanup } = await setup();
    const { environments, projects } = await import("~/db/schema");
    const { mintAgentEventKey } = await import("~/value/agent-key.server");
    const { listAgentEvents, loadAgentHeader, loadAgentOverview } = await import(
      "~/value/agent-page.server"
    );
    try {
      const a = await agent("listings");
      expect((await loadAgentHeader(orgId, a.id))?.liveUndecided).toBe(false);
      const [staging] = await db
        .insert(environments)
        .values({ agentId: a.id, projectId: project.id, name: "staging" })
        .returning();
      expect((await loadAgentHeader(orgId, a.id))?.liveUndecided).toBe(true);
      await db
        .update(projects)
        .set({ liveEnvironmentName: "default" })
        .where(eq(projects.id, project.id));
      expect((await loadAgentHeader(orgId, a.id))?.liveUndecided).toBe(false);

      // The rehearsal first: it must not use up the live event's key.
      expect((await send(mintAgentEventKey(staging.id), { key: "k", revenue: 7 })).body).toMatchObject({
        duplicate: false,
        live: false,
      });
      expect((await send(mintAgentEventKey(a.environmentId), { key: "k", revenue: 5 })).body).toMatchObject({
        duplicate: false,
        live: true,
      });
      expect((await loadAgentOverview(orgId, a.id, "all", "UTC")).figures.revenue).toBe(5);
      const { events } = await listAgentEvents(a.id, { limit: 10 });
      expect(events.map((e) => [e.environment, e.live]).sort()).toEqual([
        ["default", true],
        ["staging", false],
      ]);
    } finally {
      await cleanup();
    }
  });

  it("accepts an unexpected event name and says so until it is fixed", async () => {
    const { orgId, agent, cleanup } = await setup();
    const { mintAgentEventKey } = await import("~/value/agent-key.server");
    const { saveValueSettings } = await import("~/value/settings.server");
    const { loadAgentHeader } = await import("~/value/agent-page.server");
    try {
      const a = await agent("listings");
      const key = mintAgentEventKey(a.environmentId);
      const unexpected = async () =>
        (await loadAgentHeader(orgId, a.id))?.unexpected.map((u) => u.event);
      await saveValueSettings(orgId, a.ref, RATES);
      await send(key);
      expect(await unexpected()).toEqual([]);
      expect((await send(key, { event: "listings.updated" })).body.warning).toEqual(
        expect.stringContaining("listings.updated"),
      );
      expect(await unexpected()).toEqual(["listings.updated"]);
      // Renaming to match: neither the new name nor the one that used to be right is a surprise.
      await saveValueSettings(orgId, a.ref, { ...RATES, eventName: "listings.updated" });
      expect(await unexpected()).toEqual([]);
    } finally {
      await cleanup();
    }
  });

  it("keeps each event with the managers it had when it arrived", async () => {
    const { orgId, agent, cleanup } = await setup();
    const { mintAgentEventKey } = await import("~/value/agent-key.server");
    const chart = await import("~/value/chart.server");
    const { loadManagerPage } = await import("~/value/manager-page.server");
    const { loadAgentHeader } = await import("~/value/agent-page.server");
    const { loadOrgChartPage } = await import("~/value/org-chart-page.server");
    try {
      const a = await agent("listings");
      const key = mintAgentEventKey(a.environmentId);
      const ceo = await chart.addPerson(orgId, null, person("Ceo"));
      const ops = await chart.addPerson(orgId, ceo, person("Ops"));
      const lead = await chart.addPerson(orgId, ops, person("Lead"));
      const sales = await chart.addPerson(orgId, ceo, person("Sales"));

      await send(key, { revenue: 1 }); // Before it is on the chart: nobody's.
      await chart.placeAgent(orgId, ops, a.ref, "Checks listings");
      await send(key, { revenue: 10 });
      const agentNode = (await chart.listChartNodes(orgId)).find((n) => n.kind === "agent");
      await chart.moveNode(orgId, agentNode!.id, lead);
      await send(key, { revenue: 100 });
      await chart.moveNode(orgId, agentNode!.id, sales);
      await send(key, { revenue: 1000 });

      const page = (id: string) => loadManagerPage(orgId, id, "all");
      const top = await page(ceo);
      expect(top?.figures.revenue).toBe(1110);
      expect(top?.former).toEqual([]);
      expect(top?.trend.at(-1)?.net).toBe(1110);
      expect(top?.reports.map((r) => [r.id, r.current, r.figures.revenue])).toEqual([
        [sales, true, 1000],
        [ops, true, 110],
      ]);

      const opsPage = await page(ops);
      expect(opsPage?.reports.map((r) => [r.id, r.current, r.figures.revenue])).toEqual([
        [lead, true, 100],
        [a.id, false, 10],
      ]);
      expect(opsPage?.former.map((f) => [f.id, f.figures.revenue])).toEqual([[a.id, 110]]);

      const header = await loadAgentHeader(orgId, a.id);
      expect(header?.history.map((h) => h.line.map((m) => m.id))).toEqual([
        [ops, ceo],
        [lead, ops, ceo],
        [sales, ceo],
      ]);
      expect(header?.node?.manager.id).toBe(sales);

      const org = await loadOrgChartPage(orgId);
      const card = (id: string) => org.cards.find((c) => c.id === id);
      expect(card(ops)).toMatchObject({ agentCount: 0, hasDashboard: true });
      expect(card(ops)?.figures.revenue).toBe(110);
      expect(card(ceo)).toMatchObject({ agentCount: 1 });
      expect(card(agentNode!.id)?.figures.revenue).toBe(1111);
      expect(org.unplaced).toEqual([]);

      // Off the chart, the history stays and new events belong to nobody.
      await chart.removeNode(orgId, agentNode!.id);
      await send(key, { revenue: 5 });
      const after = await page(sales);
      expect(after?.figures.revenue).toBe(1000);
      expect(after?.former.map((f) => f.id)).toEqual([a.id]);
      expect((await loadOrgChartPage(orgId)).unplaced.map((u) => u.id)).toEqual([a.id]);
    } finally {
      await cleanup();
    }
  });

  it("moves a removed manager's reports up and keeps their dashboard", async () => {
    const { orgId, agent, cleanup } = await setup();
    const { mintAgentEventKey } = await import("~/value/agent-key.server");
    const chart = await import("~/value/chart.server");
    const { loadManagerPage } = await import("~/value/manager-page.server");
    const { loadAgentHeader } = await import("~/value/agent-page.server");
    try {
      const a = await agent("listings");
      const key = mintAgentEventKey(a.environmentId);
      const ceo = await chart.addPerson(orgId, null, person("Ceo"));
      const ops = await chart.addPerson(orgId, ceo, person("Ops"));
      await chart.placeAgent(orgId, ops, a.ref, null);
      await send(key, { revenue: 10 });
      await chart.removeNode(orgId, ops);
      await send(key, { revenue: 1 });

      const gone = await loadManagerPage(orgId, ops, "all");
      expect(gone?.person.onChart).toBe(false);
      expect(gone?.figures.revenue).toBe(10);
      const top = await loadManagerPage(orgId, ceo, "all");
      expect(top?.reports.map((r) => [r.id, r.current, r.figures.revenue])).toEqual([
        [a.id, true, 1],
        [ops, false, 10],
      ]);
      expect(top?.former).toEqual([]);

      // The one person left under the top takes over.
      const next = await chart.addPerson(orgId, ceo, person("Next"));
      await expect(chart.removeNode(orgId, ceo)).rejects.toThrow();
      const node = (await chart.listChartNodes(orgId)).find((n) => n.kind === "agent");
      await chart.moveNode(orgId, node!.id, next);
      await chart.removeNode(orgId, ceo);
      const nodes = await chart.listChartNodes(orgId);
      expect(nodes.find((n) => n.parentId === null)?.id).toBe(next);
      // A change above the manager starts a new stretch too.
      const header = await loadAgentHeader(orgId, a.id);
      expect(header?.history.map((h) => h.line.map((m) => m.id))).toEqual([
        [ops, ceo],
        [ceo],
        [next, ceo],
        [next],
      ]);
    } finally {
      await cleanup();
    }
  });

  it("counts a cost-only agent's tokens against its manager and nothing else", async () => {
    const { orgId, agent, cleanup } = await setup();
    const { mintAgentEventKey } = await import("~/value/agent-key.server");
    const chart = await import("~/value/chart.server");
    const { saveValueSettings } = await import("~/value/settings.server");
    const { loadManagerPage } = await import("~/value/manager-page.server");
    const { loadOrgChartPage } = await import("~/value/org-chart-page.server");
    const costOnlyCard = async (agentId: string) =>
      (await loadOrgChartPage(orgId)).cards.some(
        (card) => card.kind === "agent" && card.agentId === agentId && card.costOnly,
      );
    try {
      const worker = await agent("worker");
      const checker = await agent("checker");
      const ceo = await chart.addPerson(orgId, null, person("Ceo"));
      await chart.placeAgent(orgId, ceo, worker.ref, null);
      await chart.placeAgent(orgId, ceo, checker.ref, null);
      await saveValueSettings(orgId, worker.ref, RATES);
      await saveValueSettings(orgId, checker.ref, { ...RATES, trackValue: false });
      await send(mintAgentEventKey(worker.environmentId));
      await send(mintAgentEventKey(checker.environmentId), { revenue: 50, tokenCost: 4 });
      const page = await loadManagerPage(orgId, ceo, "all");
      expect(money(page?.figures)).toEqual({
        net: 596,
        efficiency: 500,
        revenue: 100,
        tokenCost: 4,
      });
      expect(await costOnlyCard(checker.id)).toBe(true);

      // Value earned before the switch stays on this month's card.
      await saveValueSettings(orgId, worker.ref, { ...RATES, trackValue: false });
      expect(await costOnlyCard(worker.id)).toBe(false);
    } finally {
      await cleanup();
    }
  });

  it("rejects placing an agent twice, under an agent, or from another workspace", async () => {
    const here = await setup();
    const there = await setup();
    const chart = await import("~/value/chart.server");
    try {
      const a = await here.agent("listings");
      const b = await here.agent("other");
      const ceo = await chart.addPerson(here.orgId, null, person("Ceo"));
      await chart.placeAgent(here.orgId, ceo, a.ref, null);
      const node = (await chart.listChartNodes(here.orgId)).find((n) => n.kind === "agent");
      await expect(chart.placeAgent(here.orgId, ceo, a.ref, null)).rejects.toThrow();
      await expect(chart.placeAgent(here.orgId, node!.id, b.ref, null)).rejects.toThrow();
      await expect(
        chart.placeAgent(here.orgId, ceo, (await there.agent("x")).ref, null),
      ).rejects.toThrow();
      // Two edits that would each be fine alone can't close a loop together.
      const left = await chart.addPerson(here.orgId, ceo, person("Left"));
      const right = await chart.addPerson(here.orgId, ceo, person("Right"));
      const moves = await Promise.allSettled([
        chart.moveNode(here.orgId, left, right),
        chart.moveNode(here.orgId, right, left),
      ]);
      expect(moves.map((m) => m.status).sort()).toEqual(["fulfilled", "rejected"]);
    } finally {
      await here.cleanup();
      await there.cleanup();
    }
  });

  it("gives an external agent one working key at a time", async () => {
    const { orgId, cleanup } = await setup();
    const { addPerson } = await import("~/value/chart.server");
    const external = await import("~/value/external.server");
    const { externalAgentHealth } = await import("~/value/health.server");
    const { loadAgentHeader } = await import("~/value/agent-page.server");
    try {
      const ceo = await addPerson(orgId, null, person("Ceo"));
      const { id, key } = await external.connectExternalAgent(orgId, ceo, {
        name: "Deal scorer",
        software: "CRM",
        role: null,
      });
      expect((await external.getExternalAgentKey(id))?.lastUsedAt).toBeNull();
      expect((await send(key)).body).toMatchObject({ ok: true, live: true });
      expect((await external.getExternalAgentKey(id))?.lastUsedAt).toBeInstanceOf(Date);
      expect((await loadAgentHeader(orgId, id))?.node?.manager.id).toBe(ceo);

      const keys = await Promise.all([
        external.rotateExternalAgentKey(id),
        external.rotateExternalAgentKey(id),
      ]);
      expect((await send(key)).status).toBe(401);
      const statuses = await Promise.all(keys.map(async (k) => (await send(k)).status));
      expect(statuses.sort()).toEqual([200, 401]);

      const now = new Date();
      const inDays = (n: number) => new Date(now.getTime() + n * 86_400_000);
      await external.updateExternalAgent(id, { cadence: "daily" });
      expect((await externalAgentHealth(orgId, "UTC", now)).size).toBe(0);
      expect((await externalAgentHealth(orgId, "UTC", inDays(2))).get(id)).toBe("overdue");
      await external.revokeExternalAgentKey(id);
      expect((await externalAgentHealth(orgId, "UTC", now)).get(id)).toBe("key_revoked");
    } finally {
      await cleanup();
    }
  });

  it("drops a deleted agent's events, settings, key and figures, and only then", async () => {
    const { db, orgId, project, agent, cleanup } = await setup();
    const schema = await import("~/db/schema");
    const { mintAgentEventKey } = await import("~/value/agent-key.server");
    const chart = await import("~/value/chart.server");
    const external = await import("~/value/external.server");
    const { saveValueSettings } = await import("~/value/settings.server");
    const { loadManagerPage } = await import("~/value/manager-page.server");
    const { syncProjectAgents } = await import("~/db/queries.server");
    try {
      const a = await agent("listings");
      await agent("keeper");
      const key = mintAgentEventKey(a.environmentId);
      const ceo = await chart.addPerson(orgId, null, person("Ceo"));
      await chart.placeAgent(orgId, ceo, a.ref, null);
      const ext = await external.connectExternalAgent(orgId, ceo, {
        name: "Deal scorer",
        software: "CRM",
        role: null,
      });
      await saveValueSettings(orgId, a.ref, RATES);
      await send(key, { revenue: 10 });
      await send(ext.key, { revenue: 1 });

      await db.delete(schema.agents).where(eq(schema.agents.id, a.id));
      expect((await send(key)).status).toBe(401);
      const page = await loadManagerPage(orgId, ceo, "all");
      expect(page?.figures.revenue).toBe(1);
      expect(page?.former).toEqual([]);
      expect(page?.reports.map((r) => r.id)).toEqual([ext.id]);

      // A repo sync can't reach an external agent.
      await syncProjectAgents(project.id, [{ name: "keeper", root: "agents/keeper/agent" }]);
      expect((await send(ext.key)).status).toBe(200);

      await external.deleteExternalAgent(ext.id);
      expect((await send(ext.key)).status).toBe(401);
      for (const table of [
        schema.agentEvents,
        schema.agentValueSettings,
        schema.agentReportingLines,
        schema.externalAgents,
      ]) {
        expect(await db.select().from(table).where(eq(table.orgId, orgId))).toEqual([]);
      }
    } finally {
      await cleanup();
    }
  });

  it("buckets by the workspace's days, not UTC's", async () => {
    const { orgId, agent, cleanup } = await setup();
    const { mintAgentEventKey } = await import("~/value/agent-key.server");
    const { loadAgentOverview } = await import("~/value/agent-page.server");
    const { getWorkspaceTimezone, setWorkspaceTimezone } = await import(
      "~/value/timezone.server"
    );
    try {
      const a = await agent("listings");
      expect(await getWorkspaceTimezone(orgId)).toEqual({ timeZone: "UTC", isSet: false });
      expect((await setWorkspaceTimezone(orgId, "Mars/Olympus")).ok).toBe(false);
      expect((await setWorkspaceTimezone(orgId, "Australia/Sydney")).ok).toBe(true);
      const { timeZone } = await getWorkspaceTimezone(orgId);
      expect(timeZone).toBe("Australia/Sydney");

      // 9am Monday 1 June in Sydney is still Sunday 31 May in UTC.
      await send(mintAgentEventKey(a.environmentId), {
        occurredAt: "2026-06-01T09:00:00+10:00",
        revenue: 10,
      });
      const now = new Date("2026-06-03T00:00:00Z");
      const sydney = await loadAgentOverview(orgId, a.id, "this-month", timeZone, now);
      expect(sydney.figures.revenue).toBe(10);
      expect(sydney.trend.at(-1)).toEqual({ week: "2026-06-01", net: 10 });
      const utc = await loadAgentOverview(orgId, a.id, "last-month", "UTC", now);
      expect(utc.figures.revenue).toBe(10);
      expect(utc.trend.at(-1)).toEqual({ week: "2026-06-01", net: 0 });
      expect(utc.trend.at(-2)).toEqual({ week: "2026-05-25", net: 10 });
    } finally {
      await cleanup();
    }
  });

  it("starts a day at its first midnight when the clocks go back over it", async () => {
    const { orgId, agent, cleanup } = await setup();
    const { mintAgentEventKey } = await import("~/value/agent-key.server");
    const { loadAgentOverview } = await import("~/value/agent-page.server");
    try {
      const a = await agent("listings");
      // Havana runs 00:00 to 01:00 on 1 November 2020 twice. This is the first time through.
      await send(mintAgentEventKey(a.environmentId), {
        occurredAt: "2020-11-01T00:30:00-04:00",
        revenue: 10,
      });
      const figures = async (now: string) =>
        (await loadAgentOverview(orgId, a.id, "this-month", "America/Havana", new Date(now)))
          .figures.revenue;
      expect(await figures("2020-11-15T12:00:00Z")).toBe(10);
      expect(await figures("2020-10-15T12:00:00Z")).toBe(0);
    } finally {
      await cleanup();
    }
  });

  it("refuses a key revoked while its request was still arriving", async () => {
    const { orgId, cleanup } = await setup();
    const { connectExternalAgent, revokeExternalAgentKey } = await import(
      "~/value/external.server"
    );
    const { addPerson } = await import("~/value/chart.server");
    const { listAgentEvents } = await import("~/value/agent-page.server");
    const { action } = await import("~/routes/api.events");
    try {
      const boss = await addPerson(orgId, null, person("Ceo"));
      const scout = { name: "Scout", software: "HubSpot", role: null };
      const { id, key } = await connectExternalAgent(orgId, boss, scout);
      const event = {
        key: "slow",
        event: "contact.added",
        status: "succeeded",
        quantity: 1,
        occurredAt: new Date().toISOString(),
      };
      const body = new ReadableStream<Uint8Array>({
        async pull(controller) {
          await revokeExternalAgentKey(id);
          controller.enqueue(new TextEncoder().encode(JSON.stringify(event)));
          controller.close();
        },
      });
      const request = new Request("http://localhost/api/events", {
        method: "POST",
        headers: { authorization: `Bearer ${key}` },
        body,
        duplex: "half",
      } as RequestInit);
      await expect(
        Promise.resolve(action({ request, params: {} } as unknown as Parameters<typeof action>[0])),
      ).rejects.toMatchObject({ init: { status: 401 } });
      expect((await listAgentEvents(id, { limit: 10 })).total).toBe(0);
    } finally {
      await cleanup();
    }
  });
});
