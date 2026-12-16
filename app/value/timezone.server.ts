/** The workspace timezone (issue #435 §1): every value period, week and date is in it. */
import { eq, sql } from "drizzle-orm";

import { db } from "~/db/client.server";
import { workspaceSettings } from "~/db/schema";

import { isTimeZone } from "./time";

export interface WorkspaceTimezone {
  timeZone: string;
  /** False until someone picks one: figures are in UTC, and the screens say so. */
  isSet: boolean;
}

export async function getWorkspaceTimezone(orgId: string): Promise<WorkspaceTimezone> {
  const [row] = await db
    .select({ timezone: workspaceSettings.timezone })
    .from(workspaceSettings)
    .where(eq(workspaceSettings.orgId, orgId))
    .limit(1);
  return row?.timezone
    ? { timeZone: row.timezone, isSet: true }
    : { timeZone: "UTC", isSet: false };
}

/**
 * Both Node and Postgres work in this zone and ship their own copies of the zone list, so a zone
 * only one of them knows is refused here rather than failing every dashboard query later.
 */
export async function setWorkspaceTimezone(
  orgId: string,
  timezone: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const unknown = { ok: false as const, error: "Pick a timezone from the list." };
  if (!isTimeZone(timezone)) return unknown;
  try {
    await db.execute(sql`select now() at time zone ${timezone}`);
  } catch {
    return unknown;
  }
  await db
    .insert(workspaceSettings)
    .values({ orgId, timezone })
    .onConflictDoUpdate({
      target: workspaceSettings.orgId,
      set: { timezone, updatedAt: new Date() },
    });
  return { ok: true };
}
