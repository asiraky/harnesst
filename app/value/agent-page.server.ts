/** An agent's dashboard (issue #435 §6): its whole history, whoever it reported to at the time. */
import { and, count, desc, eq, inArray, sql } from "drizzle-orm";

import { db } from "~/db/client.server";
import {
  agentEvents,
  agentReportingLines,
  orgNodes,
  projects,
  type AgentEvent,
} from "~/db/schema";
import { listTeamEnvNames, pickLiveEnvironment } from "~/deploy/environments.server";

import { getWorkspaceAgent, type WorkspaceAgent } from "./agents.server";
import { lastRuns, sumFigures, weeklyNet } from "./figures.server";
import { externalAgentHealth } from "./health.server";
import { getValueSettings } from "./settings.server";
import { periodRange, trendWeeks, type LocalDate, type Period } from "./time";
import { getWorkspaceTimezone, type WorkspaceTimezone } from "./timezone.server";
import type {
  ConnectionHealth,
  EventStatus,
  Figures,
  LastRun,
  ValueSettings,
} from "./types";

export interface LineSpan {
  /** Its manager, then each manager above, up to the top of the chart. */
  line: { id: string; name: string }[];
  from: Date;
  /** Null while it still reports there. */
  to: Date | null;
}

/** An event whose name isn't the one the agent is set up to send. */
export interface UnexpectedEvent {
  event: string;
  receivedAt: Date;
}

export interface AgentHeader {
  timezone: WorkspaceTimezone;
  agent: WorkspaceAgent;
  role: string | null;
  /** The agent's place on the chart, or null when it isn't on it. */
  node: { id: string; manager: { id: string; name: string } } | null;
  /** Null when nobody has saved any: only revenue the agent sends itself counts. */
  settings: ValueSettings | null;
  lastRun: LastRun | null;
  health: ConnectionHealth | null;
  /** Oldest first, one entry per stretch under the same managers. */
  history: LineSpan[];
  unexpected: UnexpectedEvent[];
  /** Nothing the agent sends counts until its repository has a live environment. */
  liveUndecided: boolean;
}

/** How long a wrong event name stays on the agent's page after the last one arrived. */
const UNEXPECTED_DAYS = 7;

async function unexpectedEvents(
  agentId: string,
  expected: string | null | undefined,
): Promise<UnexpectedEvent[]> {
  if (!expected) return [];
  // `expected_event` is what was configured when it arrived, so an event that was right at the
  // time doesn't start warning once the name is changed.
  const wrong = and(
    eq(agentEvents.subjectId, agentId),
    sql`${agentEvents.event} <> ${expected}`,
    sql`${agentEvents.event} is distinct from ${agentEvents.expectedEvent}`,
    sql`(${agentEvents.receivedAt} > now() - make_interval(days => ${UNEXPECTED_DAYS})
      or ${agentEvents.receivedAt} = (select max(latest.received_at) from ${agentEvents} latest where latest.subject_id = ${agentId}))`,
  );
  const rows = await db
    .selectDistinctOn([agentEvents.event], {
      event: agentEvents.event,
      receivedAt: agentEvents.receivedAt,
    })
    .from(agentEvents)
    .where(wrong)
    .orderBy(agentEvents.event, desc(agentEvents.receivedAt));
  return rows.sort((a, b) => b.receivedAt.getTime() - a.receivedAt.getTime());
}

async function reportingHistory(orgId: string, agentId: string): Promise<LineSpan[]> {
  const rows = await db
    .select()
    .from(agentReportingLines)
    .where(
      and(eq(agentReportingLines.orgId, orgId), eq(agentReportingLines.subjectId, agentId)),
    )
    .orderBy(agentReportingLines.startedAt);
  const managerIds = [...new Set(rows.flatMap((r) => r.line))];
  if (managerIds.length === 0) return [];
  const people = await db
    .select({ id: orgNodes.id, name: orgNodes.name })
    .from(orgNodes)
    .where(inArray(orgNodes.id, managerIds));
  const names = new Map(people.map((p) => [p.id, p.name ?? ""]));
  return rows.map((row) => ({
    line: row.line.map((id) => ({ id, name: names.get(id) ?? "" })),
    from: row.startedAt,
    to: row.endedAt,
  }));
}

/** Several environments and no saved choice between them, so `resolveEventSender` counts none. */
async function liveUndecided(projectId: string): Promise<boolean> {
  const [[project], names] = await Promise.all([
    db
      .select({ saved: projects.liveEnvironmentName })
      .from(projects)
      .where(eq(projects.id, projectId)),
    listTeamEnvNames(projectId),
  ]);
  return names.length > 0 && pickLiveEnvironment(project?.saved ?? null, names) === null;
}

export async function loadAgentHeader(
  orgId: string,
  agentId: string,
  now: Date = new Date(),
): Promise<AgentHeader | null> {
  const agent = await getWorkspaceAgent(orgId, agentId);
  if (!agent) return null;
  const timezone = await getWorkspaceTimezone(orgId);
  const [settings, [node], history, runs, health] = await Promise.all([
    getValueSettings(agentId),
    db
      .select({ id: orgNodes.id, title: orgNodes.title })
      .from(orgNodes)
      .where(and(eq(orgNodes.orgId, orgId), eq(orgNodes.subjectId, agentId)))
      .limit(1),
    reportingHistory(orgId, agentId),
    lastRuns(orgId, agentId),
    agent.source === "external"
      ? externalAgentHealth(orgId, timezone.timeZone, now, agentId)
      : null,
  ]);
  const open = history.find((span) => span.to === null);
  return {
    timezone,
    agent,
    role: agent.external ? agent.external.role : (node?.title ?? null),
    node: node && open ? { id: node.id, manager: open.line[0] } : null,
    settings,
    lastRun: runs.get(agentId) ?? null,
    health: health?.get(agentId) ?? null,
    history,
    unexpected: await unexpectedEvents(agentId, settings?.eventName),
    liveUndecided: agent.project ? await liveUndecided(agent.project.id) : false,
  };
}

export interface AgentOverview {
  figures: Figures;
  trend: { week: LocalDate; net: number }[];
  recent: AgentEvent[];
}

export async function loadAgentOverview(
  orgId: string,
  agentId: string,
  period: Period,
  timeZone: string,
  now: Date = new Date(),
): Promise<AgentOverview> {
  const scope = { orgId, timeZone, agentId };
  const [figures, trend, { events }] = await Promise.all([
    sumFigures({ ...scope, range: periodRange(period, now, timeZone) }),
    weeklyNet(scope, trendWeeks(now, timeZone)),
    listAgentEvents(agentId, { limit: 5 }),
  ]);
  return { figures, trend, recent: events };
}

/** Newest first, including those from environments that don't count. */
export async function listAgentEvents(
  agentId: string,
  { status, limit, offset = 0 }: { status?: EventStatus; limit: number; offset?: number },
): Promise<{ events: AgentEvent[]; total: number }> {
  const where = and(
    eq(agentEvents.subjectId, agentId),
    status ? eq(agentEvents.status, status) : undefined,
  );
  const [events, [{ total }]] = await Promise.all([
    db
      .select()
      .from(agentEvents)
      .where(where)
      .orderBy(desc(agentEvents.occurredAt), desc(agentEvents.receivedAt), desc(agentEvents.id))
      .limit(limit)
      .offset(offset),
    db.select({ total: count() }).from(agentEvents).where(where),
  ]);
  return { events, total };
}

/** What the settings tab previews against: the last event to arrive, live or not. */
export async function getLastReceivedEvent(agentId: string): Promise<AgentEvent | null> {
  const [row] = await db
    .select()
    .from(agentEvents)
    .where(eq(agentEvents.subjectId, agentId))
    .orderBy(desc(agentEvents.receivedAt))
    .limit(1);
  return row ?? null;
}
