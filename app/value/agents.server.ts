/**
 * Every agent a workspace can put on its org chart: the members of its projects' rosters, and the
 * external agents it has connected. Repo access is deliberately not applied: the whole workspace
 * sees the chart and every dashboard (issue #435 §4).
 */
import { and, eq } from "drizzle-orm";

import { db } from "~/db/client.server";
import { agents, externalAgents, projects } from "~/db/schema";

import type { AgentRef, ExpectedCadence } from "./types";

export interface WorkspaceAgent extends AgentRef {
  name: string;
  /** Harnesst agents only. `agentName` is null in a single-agent repo, whose URLs leave it out. */
  project: { id: string; slug: string; name: string; agentName: string | null } | null;
  /** External agents only. */
  external: {
    software: string;
    role: string | null;
    cadence: ExpectedCadence;
    createdAt: Date;
  } | null;
}

async function load(orgId: string, id?: string): Promise<WorkspaceAgent[]> {
  const [members, external] = await Promise.all([
    db
      .select({
        id: agents.id,
        agentName: agents.name,
        projectId: projects.id,
        slug: projects.slug,
        projectName: projects.name,
        layout: projects.layout,
      })
      .from(agents)
      .innerJoin(projects, eq(projects.id, agents.projectId))
      .where(
        and(
          eq(projects.orgId, orgId),
          eq(agents.kind, "member"),
          id ? eq(agents.id, id) : undefined,
        ),
      ),
    db
      .select()
      .from(externalAgents)
      .where(
        and(eq(externalAgents.orgId, orgId), id ? eq(externalAgents.id, id) : undefined),
      ),
  ]);
  return [
    ...members.map((m): WorkspaceAgent => {
      const team = m.layout === "team";
      return {
        source: "harnesst",
        id: m.id,
        name: team ? m.agentName : m.projectName,
        project: {
          id: m.projectId,
          slug: m.slug,
          name: m.projectName,
          agentName: team ? m.agentName : null,
        },
        external: null,
      };
    }),
    ...external.map(
      (e): WorkspaceAgent => ({
        source: "external",
        id: e.id,
        name: e.name,
        project: null,
        external: {
          software: e.software,
          role: e.role,
          cadence: e.cadence,
          createdAt: e.createdAt,
        },
      }),
    ),
  ].sort((a, b) => a.name.localeCompare(b.name));
}

export const listWorkspaceAgents = (orgId: string) => load(orgId);

export async function getWorkspaceAgent(
  orgId: string,
  id: string,
): Promise<WorkspaceAgent | null> {
  return (await load(orgId, id))[0] ?? null;
}

/** The pair of subject columns an agent's value rows carry. */
export function subjectColumns(ref: AgentRef) {
  return ref.source === "harnesst"
    ? { agentId: ref.id, externalAgentId: null }
    : { agentId: null, externalAgentId: ref.id };
}
