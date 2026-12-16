/** The Value settings form behind both its pages: the agent's dashboard and its repo settings. */
import { data } from "react-router";

import { eventsImportSpecifier } from "~/eve/events-module";
import { appOrigin } from "~/lib/marketing-host.server";
import { recordAudit } from "~/managed/audit.server";

import { getLastReceivedEvent } from "./agent-page.server";
import { getWorkspaceAgent, type WorkspaceAgent } from "./agents.server";
import { parseValueSettings } from "./settings-form";
import { getValueSettings, saveValueSettings } from "./settings.server";
import { localDate } from "./time";
import { getWorkspaceTimezone } from "./timezone.server";
import { DEFAULT_VALUE_SETTINGS, type EventStatus, type ValueSettings } from "./types";
import type { WorkspaceMember } from "./viewer.server";

/** The last event's own figures, which the preview prices with the settings on screen. */
export interface PreviewEvent {
  status: EventStatus;
  quantity: number;
  revenue: number | null;
  tokenCost: number | null;
  occurredAt: Date;
}

export interface SendRequest {
  /** Where outside callers reach the events API. */
  url: string;
  /** How a harnesst agent's code imports the helper, from the agent's folder and one below it. */
  importFrom: string;
  importFromSubfolder: string;
  /** The current time, as an example `occurredAt` and the date for an example key. */
  occurredAt: string;
  date: string;
}

export interface ValueSettingsPage {
  agent: { id: string; name: string; source: WorkspaceAgent["source"] };
  settings: ValueSettings;
  lastEvent: PreviewEvent | null;
  timeZone: string;
  request: SendRequest;
}

/** The agent, or a 404 when this workspace has no such agent. */
export async function requireWorkspaceAgent(
  orgId: string,
  agentId: string,
): Promise<WorkspaceAgent> {
  const agent = await getWorkspaceAgent(orgId, agentId);
  if (!agent) throw data("Not found", { status: 404 });
  return agent;
}

export function sendRequest(
  request: Request,
  timeZone: string,
  now: Date = new Date(),
): SendRequest {
  const origin = appOrigin() ?? new URL(request.url).origin;
  return {
    url: `${origin}/api/events`,
    importFrom: eventsImportSpecifier(),
    importFromSubfolder: eventsImportSpecifier(1),
    occurredAt: now.toISOString().replace(/\.\d+Z$/, "Z"),
    date: localDate(now, timeZone),
  };
}

export async function loadValueSettingsPage(
  request: Request,
  orgId: string,
  agent: WorkspaceAgent,
): Promise<ValueSettingsPage> {
  const [settings, last, { timeZone }] = await Promise.all([
    getValueSettings(agent.id),
    getLastReceivedEvent(agent.id),
    getWorkspaceTimezone(orgId),
  ]);
  return {
    agent: { id: agent.id, name: agent.name, source: agent.source },
    settings: settings ?? DEFAULT_VALUE_SETTINGS,
    lastEvent: last && {
      status: last.status,
      quantity: last.quantity,
      revenue: last.revenue,
      tokenCost: last.tokenCost,
      occurredAt: last.occurredAt,
    },
    timeZone,
    request: sendRequest(request, timeZone),
  };
}

export type SaveResult = { ok: true } | { ok: false; error: string };

export async function saveValueSettingsForm(
  member: WorkspaceMember,
  agent: WorkspaceAgent,
  form: FormData,
): Promise<SaveResult> {
  const parsed = parseValueSettings(form);
  if (!parsed.ok) return parsed;
  await saveValueSettings(member.orgId, agent, parsed.settings);
  await recordAudit({
    orgId: member.orgId,
    actorUserId: member.userId,
    action: "agent_value_settings_updated",
    target: agent.id,
    meta: { agent: agent.name, source: agent.source, ...parsed.settings },
  });
  return { ok: true };
}
