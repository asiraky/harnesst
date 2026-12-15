/** A manager's dashboard (issue #435 §5), built from the reporting line stored on each event. */
import { and, eq, max, min, sql } from "drizzle-orm";

import { db } from "~/db/client.server";
import { agentReportingLines, orgNodes } from "~/db/schema";

import { listWorkspaceAgents } from "./agents.server";
import { initialsFor } from "./chart";
import { figuresByAgent, figuresByDirectReport, sumFigures, weeklyNet } from "./figures.server";
import { peopleWithAgents } from "./org-chart-page.server";
import { periodRange, trendWeeks, type LocalDate, type Period } from "./time";
import { getWorkspaceTimezone, type WorkspaceTimezone } from "./timezone.server";
import { EMPTY_FIGURES, type AgentSource, type Figures, type OrgNodeKind } from "./types";

export interface ReportRow {
  /** A person's node id, or an agent's id. */
  id: string;
  kind: OrgNodeKind;
  name: string;
  subtitle: string | null;
  source: AgentSource | null;
  /** False for someone who reported here when the events arrived and doesn't now. */
  current: boolean;
  /** Always true for an agent; for a person, whether any agent reports or once reported through them. */
  hasDashboard: boolean;
  figures: Figures;
}

export interface FormerAgentRow {
  id: string;
  name: string;
  source: AgentSource;
  from: Date;
  to: Date;
  /** Their whole time in this team, whatever period is selected. */
  figures: Figures;
}

export interface ManagerPage {
  timezone: WorkspaceTimezone;
  person: {
    id: string;
    name: string;
    title: string | null;
    initials: string;
    manager: { id: string; name: string; hasDashboard: boolean } | null;
    /** False once they have been taken off the chart. */
    onChart: boolean;
  };
  figures: Figures;
  trend: { week: LocalDate; net: number }[];
  reports: ReportRow[];
  former: FormerAgentRow[];
}

/** Null when there is no such person, or no agent has ever reported through them. */
export async function loadManagerPage(
  orgId: string,
  nodeId: string,
  period: Period,
  now: Date = new Date(),
): Promise<ManagerPage | null> {
  const through = and(
    eq(agentReportingLines.orgId, orgId),
    sql`${agentReportingLines.line} @> array[${nodeId}]::text[]`,
  );
  const [timezone, people, memberships] = await Promise.all([
    getWorkspaceTimezone(orgId),
    db
      .select()
      .from(orgNodes)
      .where(and(eq(orgNodes.orgId, orgId), eq(orgNodes.kind, "person"))),
    db
      .select({
        id: sql<string>`${agentReportingLines.subjectId}`,
        from: min(agentReportingLines.startedAt),
        to: max(agentReportingLines.endedAt),
        current: sql<boolean>`bool_or(${agentReportingLines.endedAt} is null)`,
      })
      .from(agentReportingLines)
      .where(through)
      .groupBy(agentReportingLines.subjectId),
  ]);
  const personById = new Map(people.map((p) => [p.id, p]));
  const person = personById.get(nodeId);
  if (!person || memberships.length === 0) return null;

  const { timeZone } = timezone;
  const scope = { orgId, timeZone, managerId: nodeId };
  const inPeriod = { ...scope, range: periodRange(period, now, timeZone) };
  const [figures, trend, byReport, allTime, agents, dashboards, directNodes] = await Promise.all([
    sumFigures(inPeriod),
    weeklyNet(scope, trendWeeks(now, timeZone)),
    figuresByDirectReport(inPeriod),
    figuresByAgent(scope),
    listWorkspaceAgents(orgId),
    peopleWithAgents(orgId),
    person.archivedAt
      ? []
      : db
          .select()
          .from(orgNodes)
          .where(and(eq(orgNodes.orgId, orgId), eq(orgNodes.parentId, nodeId))),
  ]);
  const agentById = new Map(agents.map((a) => [a.id, a]));

  const current = new Set<string>();
  for (const node of directNodes) current.add(node.subjectId ?? node.id);
  const roles = new Map(directNodes.map((n) => [n.subjectId, n.title]));
  const reports = [...new Set([...current, ...byReport.keys()])].flatMap((id): ReportRow[] => {
    const shared = {
      id,
      current: current.has(id),
      hasDashboard: agentById.has(id) || dashboards.has(id),
      figures: byReport.get(id) ?? EMPTY_FIGURES,
    };
    const agent = agentById.get(id);
    if (agent) {
      return [
        {
          ...shared,
          kind: "agent",
          name: agent.name,
          subtitle: agent.external?.role ?? roles.get(id) ?? null,
          source: agent.source,
        },
      ];
    }
    const report = personById.get(id);
    return report
      ? [
          {
            ...shared,
            kind: "person",
            name: report.name ?? "",
            subtitle: report.title,
            source: null,
          },
        ]
      : [];
  });
  reports.sort(
    (a, b) =>
      Number(b.current) - Number(a.current) ||
      b.figures.net - a.figures.net ||
      a.name.localeCompare(b.name),
  );

  const former = memberships.flatMap((m): FormerAgentRow[] => {
    const agent = agentById.get(m.id);
    if (m.current || !agent || !m.from || !m.to) return [];
    return [
      {
        id: m.id,
        name: agent.name,
        source: agent.source,
        from: m.from,
        to: m.to,
        figures: allTime.get(m.id) ?? EMPTY_FIGURES,
      },
    ];
  });
  former.sort((a, b) => b.to.getTime() - a.to.getTime());

  const manager = person.parentId ? personById.get(person.parentId) : undefined;
  return {
    timezone,
    person: {
      id: person.id,
      name: person.name ?? "",
      title: person.title,
      initials: person.initials || initialsFor(person.name ?? ""),
      manager: manager
        ? { id: manager.id, name: manager.name ?? "", hasDashboard: dashboards.has(manager.id) }
        : null,
      onChart: person.archivedAt === null,
    },
    figures,
    trend,
    reports,
    former,
  };
}
