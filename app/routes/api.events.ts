/**
 * `POST /api/events`: an agent reports one thing it did (issue #435 §3). The bearer key belongs to
 * one agent and decides whose event it is; nothing in the body does.
 *
 * A repeat `key` and an unexpected `event` name are both a 200, because the sender has nothing to
 * retry. 401 is only ever a bad or revoked key, 400 a body that can never be accepted.
 *
 * Resource route (action only).
 */
import { data, type ActionFunctionArgs } from "react-router";

import { ednBearerToken } from "~/auth/edn-token.server";
import { readBoundedBody } from "~/lib/bounded-body.server";
import { parseEventBody } from "~/value/event-body";
import { recordAgentEvent, resolveEventSender } from "~/value/ingest.server";

const MAX_BODY_BYTES = 16 * 1024;

const refuse = (status: number, error: string) => data({ ok: false, error }, { status });

export async function action({ request }: ActionFunctionArgs) {
  if (request.method !== "POST") throw refuse(405, "Send a POST request.");

  // Body first: a key revoked while a slow body was still arriving must not get its event in.
  const body = await readBoundedBody(request, MAX_BODY_BYTES);
  const token = ednBearerToken(request);
  const sender = token ? await resolveEventSender(token) : null;
  if (!sender) throw refuse(401, "This key is missing, wrong or revoked.");

  if (body.over) throw refuse(413, "The event is too large.");
  let value: unknown;
  try {
    value = JSON.parse(body.text);
  } catch {
    throw refuse(400, "The body is not valid JSON.");
  }
  const parsed = parseEventBody(value);
  if (!parsed.ok) throw refuse(400, parsed.error);

  return data({ ok: true, ...(await recordAgentEvent(sender, parsed.event)) });
}
