/** Whether each external agent is still reporting (issue #435 §7), judged from its events alone. */
import { and, eq, sql } from "drizzle-orm";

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
      hasKey: sql<boolean>`exists (select 1 from ${externalAgentKeys} where ${externalAgentKeys.externalAgentId} = ${externalAgents.id} and ${externalAgentKeys.revokedAt} is null)`,
      // Arrival, not `occurredAt`: an agent that just sent last month's results is connected.
      lastHeardMs: sql<number | null>`(select extract(epoch from max(${agentEvents.receivedAt})) * 1000 from ${agentEvents} where ${agentEvents.subjectId} = ${externalAgents.id})::float8`,
    })
    .from(externalAgents)
    .where(
      and(
        eq(externalAgents.orgId, orgId),
        externalAgentId ? eq(externalAgents.id, externalAgentId) : undefined,
      ),
    );
  const health = new Map<string, ConnectionHealth>();
  for (const row of rows) {
    const heard = row.lastHeardMs === null ? row.createdAt : new Date(row.lastHeardMs);
    if (!row.hasKey) health.set(row.id, "key_revoked");
    else if (isOverdue(row.cadence, heard, now, timeZone)) health.set(row.id, "overdue");
  }
  return health;
}
