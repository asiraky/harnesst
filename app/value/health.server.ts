/** Whether each external agent is still reporting (issue #435 §7), judged from its events alone. */
import { and, eq, isNull, max } from "drizzle-orm";

import { db } from "~/db/client.server";
import { agentEvents, externalAgentKeys, externalAgents } from "~/db/schema";

import { isOverdue } from "./time";
import type { ConnectionHealth } from "./types";

/** Agents with nothing to flag are left out. */
export async function externalAgentHealth(
  orgId: string,
  timeZone: string,
  now: Date,
  externalAgentId?: string,
): Promise<Map<string, ConnectionHealth>> {
  const rows = await db
    .select({
      id: externalAgents.id,
      cadence: externalAgents.cadence,
      createdAt: externalAgents.createdAt,
      activeKey: externalAgentKeys.id,
      // Arrival, not `occurredAt`: an agent that just sent last month's results is connected.
      lastHeardAt: max(agentEvents.receivedAt),
    })
    .from(externalAgents)
    .leftJoin(
      externalAgentKeys,
      and(
        eq(externalAgentKeys.externalAgentId, externalAgents.id),
        isNull(externalAgentKeys.revokedAt),
      ),
    )
    .leftJoin(agentEvents, eq(agentEvents.subjectId, externalAgents.id))
    .where(
      and(
        eq(externalAgents.orgId, orgId),
        externalAgentId ? eq(externalAgents.id, externalAgentId) : undefined,
      ),
    )
    .groupBy(externalAgents.id, externalAgentKeys.id);
  const health = new Map<string, ConnectionHealth>();
  for (const row of rows) {
    if (!row.activeKey) health.set(row.id, "key_revoked");
    else if (isOverdue(row.cadence, row.lastHeardAt ?? row.createdAt, now, timeZone)) {
      health.set(row.id, "overdue");
    }
  }
  return health;
}
