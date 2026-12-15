/** Agents that live in other software: their record and their events API key (issue #435 §7). */
import { and, desc, eq, isNull } from "drizzle-orm";

import { hashEdnToken, mintEdnToken } from "~/auth/edn-token.server";
import { db } from "~/db/client.server";
import { externalAgentKeys, externalAgents } from "~/db/schema";

import { createExternalAgentOnChart } from "./chart.server";
import type { ExpectedCadence } from "./types";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export interface ExternalAgentInput {
  name: string;
  software: string;
  role: string | null;
}

async function issueKey(tx: Tx, externalAgentId: string): Promise<string> {
  const token = mintEdnToken();
  await tx
    .insert(externalAgentKeys)
    .values({ externalAgentId, tokenHash: hashEdnToken(token) });
  return token;
}

const revokeActive = (tx: Tx | typeof db, externalAgentId: string) =>
  tx
    .update(externalAgentKeys)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(externalAgentKeys.externalAgentId, externalAgentId),
        isNull(externalAgentKeys.revokedAt),
      ),
    );

/** Create the agent under a person. `key` is the only time the plaintext exists. */
export async function connectExternalAgent(
  orgId: string,
  parentId: string,
  input: ExternalAgentInput,
): Promise<{ id: string; key: string }> {
  let key = "";
  const id = await createExternalAgentOnChart(orgId, parentId, async (tx) => {
    const [row] = await tx
      .insert(externalAgents)
      .values({ orgId, ...input })
      .returning({ id: externalAgents.id });
    key = await issueKey(tx, row.id);
    return row.id;
  });
  return { id, key };
}

/** Replace the key. The old one stops working when this commits. */
export function rotateExternalAgentKey(externalAgentId: string): Promise<string> {
  return db.transaction(async (tx) => {
    // Two rotations at once would both revoke the same key and both insert; the row lock queues them.
    await tx
      .select({ id: externalAgents.id })
      .from(externalAgents)
      .where(eq(externalAgents.id, externalAgentId))
      .for("update");
    await revokeActive(tx, externalAgentId);
    return issueKey(tx, externalAgentId);
  });
}

export async function revokeExternalAgentKey(externalAgentId: string): Promise<void> {
  await revokeActive(db, externalAgentId);
}

export async function updateExternalAgent(
  externalAgentId: string,
  changes: Partial<ExternalAgentInput> & { cadence?: ExpectedCadence },
): Promise<void> {
  await db
    .update(externalAgents)
    .set({ ...changes, updatedAt: new Date() })
    .where(eq(externalAgents.id, externalAgentId));
}

/** Takes its key, settings, events, chart node and reporting history with it. */
export async function deleteExternalAgent(externalAgentId: string): Promise<void> {
  await db.delete(externalAgents).where(eq(externalAgents.id, externalAgentId));
}

export interface ExternalAgentKeyInfo {
  createdAt: Date;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
}

/** The agent's newest key: the active one, or the one that was revoked last. */
export async function getExternalAgentKey(
  externalAgentId: string,
): Promise<ExternalAgentKeyInfo | null> {
  const [row] = await db
    .select({
      createdAt: externalAgentKeys.createdAt,
      lastUsedAt: externalAgentKeys.lastUsedAt,
      revokedAt: externalAgentKeys.revokedAt,
    })
    .from(externalAgentKeys)
    .where(eq(externalAgentKeys.externalAgentId, externalAgentId))
    .orderBy(desc(isNull(externalAgentKeys.revokedAt)), desc(externalAgentKeys.createdAt))
    .limit(1);
  return row ?? null;
}
