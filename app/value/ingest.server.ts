/** Accepting an agent's event (issue #435 §3): whose it is, what it is worth, who it counts for. */
import { and, eq, isNull } from "drizzle-orm";

import { hashEdnToken, isEdnToken } from "~/auth/edn-token.server";
import { db } from "~/db/client.server";
import {
  agentEvents,
  agentReportingLines,
  agents,
  environments,
  externalAgentKeys,
  externalAgents,
  projects,
} from "~/db/schema";
import { listTeamEnvNames, pickLiveEnvironment } from "~/deploy/environments.server";

import { AGENT_EVENT_KEY_PREFIX, verifyAgentEventKey } from "./agent-key.server";
import { subjectColumns } from "./agents.server";
import { priceEvent } from "./calc";
import type { IncomingEvent } from "./event-body";
import { getEffectiveValueSettings } from "./settings.server";
import type { AgentRef } from "./types";

/** The agent a key speaks for, and whether what it says counts. */
export interface EventSender {
  orgId: string;
  agent: AgentRef;
  /** Null for an external agent. */
  environment: string | null;
  live: boolean;
}

async function harnesstSender(token: string): Promise<EventSender | null> {
  const environmentId = verifyAgentEventKey(token);
  if (!environmentId) return null;
  const [row] = await db
    .select({
      agentId: agents.id,
      environment: environments.name,
      projectId: projects.id,
      orgId: projects.orgId,
      liveEnvironmentName: projects.liveEnvironmentName,
    })
    .from(environments)
    .innerJoin(agents, eq(agents.id, environments.agentId))
    .innerJoin(projects, eq(projects.id, agents.projectId))
    .where(and(eq(environments.id, environmentId), eq(agents.kind, "member")))
    .limit(1);
  if (!row) return null;
  const live = pickLiveEnvironment(
    row.liveEnvironmentName,
    await listTeamEnvNames(row.projectId),
  );
  return {
    orgId: row.orgId,
    agent: { source: "harnesst", id: row.agentId },
    environment: row.environment,
    live: live === row.environment,
  };
}

async function externalSender(token: string): Promise<EventSender | null> {
  if (!isEdnToken(token)) return null;
  // The update is the lookup, so a key revoked a moment ago can't also be marked as used.
  const [key] = await db
    .update(externalAgentKeys)
    .set({ lastUsedAt: new Date() })
    .where(
      and(
        eq(externalAgentKeys.tokenHash, hashEdnToken(token)),
        isNull(externalAgentKeys.revokedAt),
      ),
    )
    .returning({ externalAgentId: externalAgentKeys.externalAgentId });
  if (!key) return null;
  const [row] = await db
    .select({ orgId: externalAgents.orgId })
    .from(externalAgents)
    .where(eq(externalAgents.id, key.externalAgentId))
    .limit(1);
  return row
    ? {
        orgId: row.orgId,
        agent: { source: "external", id: key.externalAgentId },
        environment: null,
        live: true,
      }
    : null;
}

/** Null for a key that is unknown, revoked, or whose agent is gone. */
export function resolveEventSender(token: string): Promise<EventSender | null> {
  return token.startsWith(AGENT_EVENT_KEY_PREFIX)
    ? harnesstSender(token)
    : externalSender(token);
}

export interface RecordedEvent {
  /** The key was already used, so this one was ignored. */
  duplicate: boolean;
  live: boolean;
  /** Set when the event name is not the one this agent is configured to send. */
  warning?: string;
}

export async function recordAgentEvent(
  sender: EventSender,
  incoming: IncomingEvent,
): Promise<RecordedEvent> {
  const [settings, [line]] = await Promise.all([
    getEffectiveValueSettings(sender.agent.id),
    db
      .select({ line: agentReportingLines.line })
      .from(agentReportingLines)
      .where(
        and(
          eq(agentReportingLines.subjectId, sender.agent.id),
          isNull(agentReportingLines.endedAt),
        ),
      )
      .limit(1),
  ]);
  const { eventName, ...rates } = settings;
  const inserted = await db
    .insert(agentEvents)
    .values({
      orgId: sender.orgId,
      ...subjectColumns(sender.agent),
      ...incoming,
      environment: sender.environment,
      live: sender.live,
      expectedEvent: eventName,
      ...rates,
      ...priceEvent(incoming, rates),
      reportingLine: line?.line ?? [],
    })
    .onConflictDoNothing({
      target: [agentEvents.subjectId, agentEvents.live, agentEvents.key],
    })
    .returning({ id: agentEvents.id });
  return {
    duplicate: inserted.length === 0,
    live: sender.live,
    ...(eventName && eventName !== incoming.event
      ? {
          warning: `This agent is set up to send "${eventName}", not "${incoming.event}". The event was accepted anyway.`,
        }
      : {}),
  };
}
