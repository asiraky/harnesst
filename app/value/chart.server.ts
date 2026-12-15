/**
 * The org chart in Postgres (issue #435 §4). Every edit runs under one workspace lock, checks the
 * rules in `./chart` against the rows it is about to change, and then brings
 * `agent_reporting_lines` up to date, which is what an arriving event copies.
 */
import { and, eq, isNull, sql } from "drizzle-orm";

import { db } from "~/db/client.server";
import {
  agentReportingLines,
  agents,
  externalAgents,
  orgNodes,
  projects,
  type OrgNode,
} from "~/db/schema";

import { subjectColumns } from "./agents.server";
import {
  assertCanAdd,
  assertCanMove,
  ChartRuleError,
  planRemoval,
  reportingLine,
} from "./chart";
import type { AgentRef } from "./types";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export interface PersonInput {
  name: string;
  title: string | null;
  initials: string;
}

const onChart = (orgId: string) =>
  and(eq(orgNodes.orgId, orgId), isNull(orgNodes.archivedAt));

/** Everything on the chart now; archived people are not. */
export function listChartNodes(orgId: string): Promise<OrgNode[]> {
  return db.select().from(orgNodes).where(onChart(orgId));
}

async function editChart<T>(
  orgId: string,
  edit: (tx: Tx, nodes: Map<string, OrgNode>) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    // Two edits that are each fine can make a loop together, so they take turns.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`org-chart:${orgId}`}))`);
    const rows = await tx.select().from(orgNodes).where(onChart(orgId));
    const result = await edit(tx, new Map(rows.map((r) => [r.id, r])));
    await syncReportingLines(tx, orgId);
    return result;
  });
}

/** Close the line of every agent whose managers changed, and open its new one. */
async function syncReportingLines(tx: Tx, orgId: string): Promise<void> {
  const [rows, open] = await Promise.all([
    tx.select().from(orgNodes).where(onChart(orgId)),
    tx
      .select()
      .from(agentReportingLines)
      .where(and(eq(agentReportingLines.orgId, orgId), isNull(agentReportingLines.endedAt))),
  ]);
  const nodes = new Map(rows.map((r) => [r.id, r]));
  const unplaced = new Map(open.map((o) => [o.subjectId, o]));
  for (const node of rows) {
    if (node.kind !== "agent") continue;
    const line = reportingLine(nodes, node.id);
    const current = unplaced.get(node.subjectId);
    unplaced.delete(node.subjectId);
    if (current && current.line.join() === line.join()) continue;
    if (current) await closeLine(tx, current.id);
    await tx.insert(agentReportingLines).values({
      orgId,
      agentId: node.agentId,
      externalAgentId: node.externalAgentId,
      line,
    });
  }
  for (const line of unplaced.values()) await closeLine(tx, line.id);
}

async function closeLine(tx: Tx, id: string): Promise<void> {
  await tx
    .update(agentReportingLines)
    .set({ endedAt: sql`now()` })
    .where(eq(agentReportingLines.id, id));
}

function nextSortOrder(nodes: ReadonlyMap<string, OrgNode>, parentId: string | null): number {
  const orders = [...nodes.values()]
    .filter((n) => n.parentId === parentId)
    .map((n) => n.sortOrder);
  return orders.length ? Math.max(...orders) + 1 : 0;
}

/** `parentId` null adds the person at the top, which only an empty chart allows. */
export function addPerson(
  orgId: string,
  parentId: string | null,
  person: PersonInput,
): Promise<string> {
  return editChart(orgId, async (tx, nodes) => {
    assertCanAdd(nodes, parentId, "person");
    const [row] = await tx
      .insert(orgNodes)
      .values({
        orgId,
        parentId,
        kind: "person",
        sortOrder: nextSortOrder(nodes, parentId),
        ...person,
      })
      .returning({ id: orgNodes.id });
    return row.id;
  });
}

async function placeAgentNode(
  tx: Tx,
  nodes: ReadonlyMap<string, OrgNode>,
  orgId: string,
  parentId: string,
  agent: AgentRef,
  role: string | null,
): Promise<void> {
  assertCanAdd(nodes, parentId, "agent");
  if ([...nodes.values()].some((n) => n.subjectId === agent.id)) {
    throw new ChartRuleError("That agent is already on the chart.");
  }
  await tx.insert(orgNodes).values({
    orgId,
    parentId,
    kind: "agent",
    ...subjectColumns(agent),
    title: role,
    sortOrder: nextSortOrder(nodes, parentId),
  });
}

export function placeAgent(
  orgId: string,
  parentId: string,
  agent: AgentRef,
  role: string | null,
): Promise<void> {
  return editChart(orgId, async (tx, nodes) => {
    const [owned] =
      agent.source === "harnesst"
        ? await tx
            .select({ id: agents.id })
            .from(agents)
            .innerJoin(projects, eq(projects.id, agents.projectId))
            .where(
              and(
                eq(agents.id, agent.id),
                eq(agents.kind, "member"),
                eq(projects.orgId, orgId),
              ),
            )
        : await tx
            .select({ id: externalAgents.id })
            .from(externalAgents)
            .where(and(eq(externalAgents.id, agent.id), eq(externalAgents.orgId, orgId)));
    if (!owned) throw new ChartRuleError("That agent no longer exists.");
    // An external agent keeps its role on its own row, where it survives leaving the chart.
    await placeAgentNode(
      tx,
      nodes,
      orgId,
      parentId,
      agent,
      agent.source === "harnesst" ? role : null,
    );
  });
}

/** Create an external agent and put it on the chart, or do neither. */
export function createExternalAgentOnChart(
  orgId: string,
  parentId: string,
  create: (tx: Tx) => Promise<string>,
): Promise<string> {
  return editChart(orgId, async (tx, nodes) => {
    const id = await create(tx);
    await placeAgentNode(tx, nodes, orgId, parentId, { source: "external", id }, null);
    return id;
  });
}

export async function updatePerson(
  orgId: string,
  nodeId: string,
  person: PersonInput,
): Promise<void> {
  const updated = await db
    .update(orgNodes)
    .set({ ...person, updatedAt: new Date() })
    .where(and(onChart(orgId), eq(orgNodes.id, nodeId), eq(orgNodes.kind, "person")))
    .returning({ id: orgNodes.id });
  if (updated.length === 0) {
    throw new ChartRuleError("That person is no longer on the chart.");
  }
}

/** The role shown for a harnesst agent. */
export async function updateAgentRole(
  orgId: string,
  nodeId: string,
  role: string | null,
): Promise<void> {
  await db
    .update(orgNodes)
    .set({ title: role, updatedAt: new Date() })
    .where(and(onChart(orgId), eq(orgNodes.id, nodeId), eq(orgNodes.kind, "agent")));
}

/** Change a node's manager; its whole branch comes with it. */
export function moveNode(orgId: string, nodeId: string, parentId: string): Promise<void> {
  return editChart(orgId, async (tx, nodes) => {
    assertCanMove(nodes, nodeId, parentId);
    if (nodes.get(nodeId)?.parentId === parentId) return;
    await tx
      .update(orgNodes)
      .set({
        parentId,
        sortOrder: nextSortOrder(nodes, parentId),
        updatedAt: new Date(),
      })
      .where(eq(orgNodes.id, nodeId));
  });
}

/**
 * Take a node off the chart. A person's reports move up to their manager; nobody's events change.
 */
export function removeNode(orgId: string, nodeId: string): Promise<void> {
  return editChart(orgId, async (tx, nodes) => {
    const { reports, newParentId } = planRemoval(nodes, nodeId);
    const node = nodes.get(nodeId);
    if (node?.kind === "agent") {
      await tx.delete(orgNodes).where(eq(orgNodes.id, nodeId));
      return;
    }
    // Archive first: while both exist, a root's promoted report would be a second root.
    await tx
      .update(orgNodes)
      .set({ archivedAt: new Date(), parentId: null, updatedAt: new Date() })
      .where(eq(orgNodes.id, nodeId));
    let sortOrder = nextSortOrder(nodes, newParentId);
    for (const id of reports) {
      await tx
        .update(orgNodes)
        .set({ parentId: newParentId, sortOrder: sortOrder++, updatedAt: new Date() })
        .where(eq(orgNodes.id, id));
    }
  });
}
