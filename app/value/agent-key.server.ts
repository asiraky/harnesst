/**
 * A harnesst agent's events API key (`HARNESST_EVENTS_KEY`), injected at deploy.
 *
 * The key names the ENVIRONMENT it was deployed into, and an environment belongs to exactly one
 * agent, so one lookup answers both "whose event is this" and "does it count" (only the project's
 * live environment does). Nothing in the event body has to say where it came from, so a staging
 * agent cannot report itself as live by leaving a field out.
 *
 * It is an HMAC keyed by `HARNESST_SECRETS_KEY`, like the delegation token: stable across deploys,
 * nothing stored, and dead the moment the agent (and so its environment row) is deleted. The signed
 * text is namespaced so no other harnesst token's signature can be replayed as this one.
 */
import crypto from "node:crypto";

import { decodeKey } from "~/seams/oss/secretbox";

export const AGENT_EVENT_KEY_PREFIX = "ednv_";

function signingKey(): Buffer {
  return decodeKey(process.env.HARNESST_SECRETS_KEY);
}

function sign(environmentId: string, key: Buffer): string {
  return crypto
    .createHmac("sha256", key)
    .update(`agent-events:v1:${environmentId}`)
    .digest("base64url");
}

export function mintAgentEventKey(
  environmentId: string,
  key: Buffer = signingKey(),
): string {
  return `${AGENT_EVENT_KEY_PREFIX}${environmentId}.${sign(environmentId, key)}`;
}

/** The environment id a key was minted for, or null when it is malformed or not ours. */
export function verifyAgentEventKey(
  token: string,
  key: Buffer = signingKey(),
): string | null {
  if (!token.startsWith(AGENT_EVENT_KEY_PREFIX)) return null;
  const body = token.slice(AGENT_EVENT_KEY_PREFIX.length);
  const dot = body.lastIndexOf(".");
  if (dot <= 0) return null;
  const environmentId = body.slice(0, dot);
  const provided = Buffer.from(body.slice(dot + 1));
  const expected = Buffer.from(sign(environmentId, key));
  if (provided.length !== expected.length) return null;
  return crypto.timingSafeEqual(provided, expected) ? environmentId : null;
}
