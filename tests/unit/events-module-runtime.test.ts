/** Runs the generated `harnesst/events.ts` itself, the way an agent's own code would call it. */
import { runInNewContext } from "node:vm";

import ts from "typescript";
import { describe, expect, it, vi } from "vitest";

import { eventsModuleSource } from "~/eve/events-module";
import { parseEventBody } from "~/value/event-body";

const COORDINATES = {
  HARNESST_EVENTS_URL: "https://control.test/api/events",
  HARNESST_EVENTS_KEY: "ednv_env_1.signature",
};
const EVENT = {
  key: "ivy/2026-12-09/report",
  event: "report.sent",
  status: "succeeded",
  quantity: 2,
};

type Reply = { status: number; body: unknown } | Error;
const ok = (extra: Record<string, unknown> = {}): Reply => ({
  status: 200,
  body: { ok: true, duplicate: false, live: true, ...extra },
});

/** Each request takes the next reply; the last one repeats. */
function runtime(replies: Reply[], env: Record<string, string> = COORDINATES) {
  const queue = [...replies];
  const fetch = vi.fn(async (_url: string, _init: RequestInit) => {
    const reply = queue.length > 1 ? queue.shift()! : queue[0];
    if (reply instanceof Error) throw reply;
    return new Response(
      typeof reply.body === "string" ? reply.body : JSON.stringify(reply.body),
      { status: reply.status },
    );
  });
  const warn = vi.fn();
  const exports: Record<string, unknown> = {};
  const js = ts.transpileModule(eventsModuleSource(), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  runInNewContext(js, {
    exports,
    process: { env },
    fetch,
    AbortSignal,
    Date,
    Error,
    console: { warn },
    setTimeout: (resume: () => void) => setTimeout(resume, 0),
  });
  return {
    fetch,
    warn,
    send: exports.sendAgentEvent as (event: unknown) => Promise<unknown>,
    sentBody: (call = 0) => JSON.parse(String(fetch.mock.calls[call][1].body)),
  };
}

describe("sendAgentEvent", () => {
  it("posts an event the endpoint accepts, authenticated with the deployment's key", async () => {
    const env = runtime([ok()]);

    expect(await env.send(EVENT)).toEqual({ sent: true, duplicate: false, live: true });

    const [url, init] = env.fetch.mock.calls[0];
    expect(url).toBe(COORDINATES.HARNESST_EVENTS_URL);
    expect(new Headers(init.headers).get("authorization")).toBe(
      `Bearer ${COORDINATES.HARNESST_EVENTS_KEY}`,
    );
    const parsed = parseEventBody(env.sentBody());
    expect(parsed).toMatchObject({ ok: true, event: EVENT });
    if (!parsed.ok) return;
    expect(Math.abs(parsed.event.occurredAt.getTime() - Date.now())).toBeLessThan(5_000);
  });

  it("takes occurredAt as a Date or as a string", async () => {
    const env = runtime([ok()]);
    await env.send({ ...EVENT, occurredAt: new Date("2026-12-09T07:52:00+11:00") });
    await env.send({ ...EVENT, occurredAt: "2026-12-09T07:52:00+11:00" });

    expect(env.sentBody(0).occurredAt).toBe("2026-12-08T20:52:00.000Z");
    expect(env.sentBody(1).occurredAt).toBe("2026-12-09T07:52:00+11:00");
  });

  it.each([
    ["no coordinates", {}],
    ["no key", { HARNESST_EVENTS_URL: COORDINATES.HARNESST_EVENTS_URL }],
    ["a blank URL", { ...COORDINATES, HARNESST_EVENTS_URL: " " }],
  ])("sends nothing and stays quiet with %s", async (_name, vars) => {
    const env = runtime([ok()], vars as Record<string, string>);

    expect(await env.send(EVENT)).toMatchObject({ sent: false });
    expect(env.fetch).not.toHaveBeenCalled();
    expect(env.warn).not.toHaveBeenCalled();
  });

  it.each([
    ["a network error", new Error("ECONNRESET")],
    ["a server error", { status: 503, body: "<html>bad gateway</html>" }],
    ["a rate limit", { status: 429, body: { ok: false, error: "slow down" } }],
  ])("retries %s with the identical event", async (_name, failure) => {
    const env = runtime([failure as Reply, ok({ duplicate: true })]);

    expect(await env.send(EVENT)).toEqual({ sent: true, duplicate: true, live: true });
    expect(env.fetch).toHaveBeenCalledTimes(2);
    expect(env.sentBody(1)).toEqual(env.sentBody(0));
  });

  it("gives up after three attempts, without throwing, and never logs the key", async () => {
    const env = runtime([new Error("ECONNREFUSED")]);

    expect(await env.send(EVENT)).toEqual({ sent: false, reason: "ECONNREFUSED" });
    expect(env.fetch).toHaveBeenCalledTimes(3);
    expect(env.warn).toHaveBeenCalledTimes(1);
    expect(String(env.warn.mock.calls[0][0])).not.toContain(COORDINATES.HARNESST_EVENTS_KEY);
  });

  it.each([400, 401, 413])("doesn't retry a %i, and says why", async (status) => {
    const env = runtime([{ status, body: { ok: false, error: "the reason" } }]);

    const result = (await env.send(EVENT)) as { sent: boolean; reason: string };
    expect(result.sent).toBe(false);
    expect(result.reason).toContain("the reason");
    expect(env.fetch).toHaveBeenCalledTimes(1);
    expect(String(env.warn.mock.calls[0][0])).toContain("the reason");
  });

  it("doesn't count another server's success page as delivered", async () => {
    const env = runtime([{ status: 200, body: "<html>sign in</html>" }]);
    expect(await env.send(EVENT)).toMatchObject({ sent: false });
  });

  it("surfaces the endpoint's warning", async () => {
    const env = runtime([ok({ warning: "unknown event name" })]);
    expect(await env.send(EVENT)).toMatchObject({ sent: true, warning: "unknown event name" });
    expect(String(env.warn.mock.calls[0][0])).toContain("unknown event name");
  });

  it("reports an unusable event instead of throwing into the agent's work", async () => {
    const env = runtime([ok()]);
    expect(await env.send({ ...EVENT, occurredAt: new Date("nonsense") })).toMatchObject({
      sent: false,
    });
    expect(await env.send(undefined)).toMatchObject({ sent: false });
    expect(env.fetch).not.toHaveBeenCalled();
  });
});
