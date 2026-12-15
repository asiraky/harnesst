/** Reading and saving an agent's value settings (issue #435 §2). */
import { eq } from "drizzle-orm";

import { db } from "~/db/client.server";
import { agentValueSettings } from "~/db/schema";

import { subjectColumns } from "./agents.server";
import { DEFAULT_VALUE_SETTINGS, type AgentRef, type ValueSettings } from "./types";

const COLUMNS = {
  trackValue: agentValueSettings.trackValue,
  eventName: agentValueSettings.eventName,
  unit: agentValueSettings.unit,
  minutesPerUnit: agentValueSettings.minutesPerUnit,
  hourlyCost: agentValueSettings.hourlyCost,
  revenuePerUnit: agentValueSettings.revenuePerUnit,
  valueBasis: agentValueSettings.valueBasis,
};

/** The agent's settings, or null when nobody has saved any. */
export async function getValueSettings(agentId: string): Promise<ValueSettings | null> {
  const [row] = await db
    .select(COLUMNS)
    .from(agentValueSettings)
    .where(eq(agentValueSettings.subjectId, agentId))
    .limit(1);
  return row ?? null;
}

export async function getEffectiveValueSettings(agentId: string): Promise<ValueSettings> {
  return (await getValueSettings(agentId)) ?? DEFAULT_VALUE_SETTINGS;
}

/** Applies to events that arrive from now on; stored events keep the rates they arrived with. */
export async function saveValueSettings(
  orgId: string,
  agent: AgentRef,
  settings: ValueSettings,
): Promise<void> {
  await db
    .insert(agentValueSettings)
    .values({ orgId, ...subjectColumns(agent), ...settings })
    .onConflictDoUpdate({
      target: agentValueSettings.subjectId,
      set: { ...settings, updatedAt: new Date() },
    });
}
