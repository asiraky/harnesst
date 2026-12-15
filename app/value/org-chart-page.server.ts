/** What the org chart page shows: the nodes, with this month's figures on each card. */
import { eq } from "drizzle-orm";

import { db } from "~/db/client.server";
import { agentReportingLines, agentValueSettings } from "~/db/schema";

import { listWorkspaceAgents, type WorkspaceAgent } from "./agents.server";
import { initialsFor, reportingLine, type ChartNode } from "./chart";
import { listChartNodes } from "./chart.server";
import { isCostOnly } from "./event-view";
import { figuresByAgent, figuresByManager, lastRuns } from "./figures.server";
import { externalAgentHealth } from "./health.server";
import { periodRange } from "./time";
import { getWorkspaceTimezone, type WorkspaceTimezone } from "./timezone.server";
import {
  EMPTY_FIGURES,
  type AgentSource,
  type ConnectionHealth,
  type Figures,
  type LastRun,
} from "./types";

export interface PersonCard extends ChartNode {
  kind: "person";
  name: string;
  title: string | null;
  initials: string;
  /** Agents anywhere below them today. */
  agentCount: number;
  figures: Figures;
  /** An agent reports, or once reported, through them. */
  hasDashboard: boolean;
}

export interface AgentCard extends ChartNode {
  kind: "agent";
  agentId: string;
  source: AgentSource;
  name: string;
  role: string | null;
  /** The other software, for an external agent. */
  software: string | null;
  costOnly: boolean;
  figures: Figures;
  lastRun: LastRun | null;
  health: ConnectionHealth | null;
}

export type ChartCard = PersonCard | AgentCard;

export interface UnplacedAgent {
  source: AgentSource;
  id: string;
  name: string;
  /** Its repository, or the software it runs in. */
  from: string;
}

export interface OrgChartPage {
  timezone: WorkspaceTimezone;
  cards: ChartCard[];
  unplaced: UnplacedAgent[];
}

const unplaced = (agent: WorkspaceAgent): UnplacedAgent => ({
  source: agent.source,
  id: agent.id,
  name: agent.name,
  from: agent.external?.software ?? agent.project?.name ?? "",
});

/** Everyone any agent has ever reported through. */
export async function peopleWithAgents(orgId: string): Promise<Set<string>> {
  const rows = await db
    .selectDistinct({ line: agentReportingLines.line })
    .from(agentReportingLines)
    .where(eq(agentReportingLines.orgId, orgId));
  return new Set(rows.flatMap((r) => r.line));
}

export async function loadOrgChartPage(
  orgId: string,
  now: Date = new Date(),
): Promise<OrgChartPage> {
  const timezone = await getWorkspaceTimezone(orgId);
  const { timeZone } = timezone;
  const scope = { orgId, timeZone, range: periodRange("this-month", now, timeZone) };
  const [nodes, agents, byAgent, byManager, runs, health, managers, trackingRows] =
    await Promise.all([
      listChartNodes(orgId),
      listWorkspaceAgents(orgId),
      figuresByAgent(scope),
      figuresByManager(scope),
      lastRuns(orgId),
      externalAgentHealth(orgId, timeZone, now),
      peopleWithAgents(orgId),
      db
        .select({ id: agentValueSettings.subjectId, trackValue: agentValueSettings.trackValue })
        .from(agentValueSettings)
        .where(eq(agentValueSettings.orgId, orgId)),
    ]);
  const trackingOff = new Set(trackingRows.filter((r) => !r.trackValue).map((r) => r.id));
  const agentById = new Map(agents.map((a) => [a.id, a]));
  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const agentCounts = new Map<string, number>();
  for (const node of nodes) {
    if (node.kind !== "agent") continue;
    for (const id of reportingLine(nodeById, node.id)) {
      agentCounts.set(id, (agentCounts.get(id) ?? 0) + 1);
    }
  }

  const cards: ChartCard[] = [];
  for (const { id, parentId, sortOrder, ...node } of nodes) {
    const base = { id, parentId, sortOrder };
    if (node.kind === "person") {
      const name = node.name ?? "";
      cards.push({
        ...base,
        kind: "person",
        name,
        title: node.title,
        initials: node.initials || initialsFor(name),
        agentCount: agentCounts.get(id) ?? 0,
        figures: byManager.get(id) ?? EMPTY_FIGURES,
        hasDashboard: managers.has(id),
      });
      continue;
    }
    const agent = agentById.get(node.subjectId ?? "");
    if (!agent) continue;
    agentById.delete(agent.id);
    const figures = byAgent.get(agent.id) ?? EMPTY_FIGURES;
    cards.push({
      ...base,
      kind: "agent",
      agentId: agent.id,
      source: agent.source,
      name: agent.name,
      role: agent.external ? agent.external.role : node.title,
      software: agent.external?.software ?? null,
      costOnly: isCostOnly({ trackValue: !trackingOff.has(agent.id) }, figures),
      figures,
      lastRun: runs.get(agent.id) ?? null,
      health: health.get(agent.id) ?? null,
    });
  }
  return { timezone, cards, unplaced: [...agentById.values()].map(unplaced) };
}
