/**
 * Adding up stored events (issue #435). Only live events count, and every figure comes from what
 * each event stored on arrival: never from today's rates or today's chart.
 */
import { and, desc, eq, sql, type SQL } from "drizzle-orm";

import { db } from "~/db/client.server";
import { agentEvents } from "~/db/schema";

import type { DateRange, LocalDate } from "./time";
import { EMPTY_FIGURES, type Figures, type LastRun } from "./types";

const e = agentEvents;

const FIGURES = {
  net: sql<number>`(sum(${e.efficiencyValue}) + sum(${e.revenueValue}) - coalesce(sum(${e.tokenCost}), 0))::float8`,
  efficiency: sql<number>`sum(${e.efficiencyValue})::float8`,
  efficiencyMinutes: sql<number>`sum(${e.efficiencyMinutes})::float8`,
  revenue: sql<number>`sum(${e.revenueValue})::float8`,
  tokenCost: sql<number | null>`sum(${e.tokenCost})::float8`,
  events: sql<number>`count(*)::int`,
  succeeded: sql<number>`(count(*) filter (where ${e.status} = 'succeeded'))::int`,
  uncosted: sql<number>`(count(*) filter (where ${e.tokenCost} is null))::int`,
};

/** Which events a figure covers. */
export interface EventScope {
  orgId: string;
  timeZone: string;
  /** Only this agent's. */
  agentId?: string;
  /** Only those that counted for this person when they arrived. */
  managerId?: string;
  range?: DateRange;
}

function counted({ orgId, timeZone, agentId, managerId, range }: EventScope): SQL | undefined {
  // Compared as local dates. Turning a local midnight into an instant goes wrong in the zones where
  // clocks change at midnight, which have days with two of them or none.
  const day = sql`(${e.occurredAt} at time zone ${timeZone})::date`;
  return and(
    eq(e.orgId, orgId),
    eq(e.live, true),
    agentId ? eq(e.subjectId, agentId) : undefined,
    managerId ? sql`${e.reportingLine} @> array[${managerId}]::text[]` : undefined,
    range?.from ? sql`${day} >= ${range.from}::date` : undefined,
    range?.to ? sql`${day} < ${range.to}::date` : undefined,
  );
}

export async function sumFigures(scope: EventScope): Promise<Figures> {
  const [row] = await db.select(FIGURES).from(e).where(counted(scope));
  // `sum` over no rows is null, not zero.
  return row.events > 0 ? row : EMPTY_FIGURES;
}

/** Net value for each of `weeks` (Mondays, oldest first), zero where nothing happened. */
export async function weeklyNet(
  scope: EventScope,
  weeks: readonly LocalDate[],
): Promise<{ week: LocalDate; net: number }[]> {
  const rows = await db
    .select({
      week: sql<LocalDate>`date_trunc('week', ${e.occurredAt} at time zone ${scope.timeZone})::date::text`,
      net: FIGURES.net,
    })
    .from(e)
    .where(counted({ ...scope, range: { from: weeks[0], to: null } }))
    .groupBy(sql`1`);
  const byWeek = new Map(rows.map((r) => [r.week, r.net]));
  return weeks.map((week) => ({ week, net: byWeek.get(week) ?? 0 }));
}

function byId(rows: ({ id: string } & Figures)[]): Map<string, Figures> {
  return new Map(rows.map(({ id, ...figures }) => [id, figures]));
}

/** Figures per agent, for agents with at least one event in scope. */
export async function figuresByAgent(scope: EventScope): Promise<Map<string, Figures>> {
  return byId(
    await db
      .select({ id: sql<string>`${e.subjectId}`, ...FIGURES })
      .from(e)
      .where(counted(scope))
      .groupBy(e.subjectId),
  );
}

/** Figures per person, over everyone below them when each event arrived. */
export async function figuresByManager(scope: EventScope): Promise<Map<string, Figures>> {
  return byId(
    await db
      .select({ id: sql<string>`manager.id`, ...FIGURES })
      .from(e)
      .innerJoin(sql`unnest(${e.reportingLine}) as manager(id)`, sql`true`)
      .where(counted(scope))
      .groupBy(sql`1`),
  );
}

/**
 * A manager's figures split by who was directly under them in each event's line: the agent itself,
 * or the person the agent reported through. Keys are agent ids and person node ids.
 */
export async function figuresByDirectReport(
  scope: EventScope & { managerId: string },
): Promise<Map<string, Figures>> {
  const position = sql`array_position(${e.reportingLine}, ${scope.managerId}::text)`;
  return byId(
    await db
      .select({
        id: sql<string>`case when ${position} = 1 then ${e.subjectId} else ${e.reportingLine}[${position} - 1] end`,
        ...FIGURES,
      })
      .from(e)
      .where(counted(scope))
      .groupBy(sql`1`),
  );
}

/** Each agent's newest live event. */
export async function lastRuns(
  orgId: string,
  agentId?: string,
): Promise<Map<string, LastRun>> {
  const rows = await db
    .selectDistinctOn([e.subjectId], {
      id: sql<string>`${e.subjectId}`,
      status: e.status,
      occurredAt: e.occurredAt,
    })
    .from(e)
    .where(
      and(
        eq(e.orgId, orgId),
        eq(e.live, true),
        agentId ? eq(e.subjectId, agentId) : undefined,
      ),
    )
    .orderBy(e.subjectId, desc(e.occurredAt), desc(e.receivedAt));
  return new Map(rows.map(({ id, ...run }) => [id, run]));
}
