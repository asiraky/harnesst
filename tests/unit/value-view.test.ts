/** Client-safe logic behind the value screens (#435): chart geometry, event rows, request text. */
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";

import type { AgentEvent } from "~/db/schema";
import { parseEventBody } from "~/value/event-body";
import {
  eventsHref,
  isCostOnly,
  parsePage,
  parseStatusFilter,
  ratesApplied,
  toEventRow,
} from "~/value/event-view";
import { parseExternalAgentDetails } from "~/value/external-form";
import { curlRequest } from "~/value/request";
import { trendScale } from "~/value/trend";

describe("trendScale", () => {
  it("has nothing to draw when every week is zero", () => {
    expect(trendScale([0, 0])).toBeNull();
  });

  it("puts positive weeks on the zero line and negative weeks under it", () => {
    const scale = trendScale([300, -100, 0])!;
    expect(scale.zero).toBe(75);
    expect(scale.bars[0]).toEqual({ top: 0, height: 75 });
    expect(scale.bars[1]).toEqual({ top: 75, height: 25 });
    expect(scale.bars[2].height).toBe(0);
  });

  it("keeps zero at the edge when all weeks have the same sign", () => {
    expect(trendScale([10, 20])!.zero).toBe(100);
    expect(trendScale([-10, -20])!.zero).toBe(0);
  });

  it("keeps a tiny week visible without leaving the plot", () => {
    for (const values of [
      [1, 100_000],
      [-1, -100_000],
      [100_000, -1],
      [1, -100_000],
    ]) {
      for (const bar of trendScale(values)!.bars) {
        expect(bar.height).toBeGreaterThan(1);
        expect(bar.top).toBeGreaterThanOrEqual(0);
        expect(bar.top + bar.height).toBeLessThanOrEqual(100.0001);
      }
    }
  });
});

const rates = {
  trackValue: true,
  unit: "property",
  minutesPerUnit: 0.25,
  hourlyCost: 60,
  revenuePerUnit: 0.005,
};

describe("event rows", () => {
  it("writes out the rates without rounding a fraction of a cent away", () => {
    expect(ratesApplied({ ...rates, revenue: null })).toBe("0.25 min × $60/h, $0.005 per property");
  });

  it("doesn't quote a revenue rate the event's own revenue replaced", () => {
    expect(ratesApplied({ ...rates, revenue: 0 })).not.toContain("per property");
  });

  it("quotes no rates for a cost-only event", () => {
    expect(ratesApplied({ ...rates, trackValue: false, revenue: 5 })).not.toContain("$");
  });

  it("nets the stored value against the cost, and flags a name that wasn't configured", () => {
    const stored = {
      ...rates,
      event: "old.name",
      expectedEvent: "new.name",
      efficiencyValue: 10,
      revenueValue: 5,
      tokenCost: 2,
      orgId: "org",
    } as AgentEvent;
    const row = toEventRow(stored);
    expect(row.net).toBe(13);
    expect(row.nameExpected).toBe(false);
    expect(toEventRow({ ...stored, tokenCost: null }).net).toBe(15);
    expect(row).not.toHaveProperty("orgId");
  });
});

it("stays on the four figures while a cost-only agent's period still holds earned value", () => {
  const none = { efficiency: 0, revenue: 0 };
  expect(isCostOnly({ trackValue: false }, none)).toBe(true);
  expect(isCostOnly({ trackValue: false }, { ...none, revenue: 1 })).toBe(false);
  expect(isCostOnly({ trackValue: false }, { ...none, efficiency: 1 })).toBe(false);
  expect(isCostOnly({ trackValue: true }, none)).toBe(false);
  expect(isCostOnly(null, none)).toBe(false);
});

describe("the events URL", () => {
  it("falls back to the first page and no filter", () => {
    for (const bad of [null, "", "0", "-1", "1.5", "x", "99999999999"]) expect(parsePage(bad)).toBe(1);
    expect(parsePage("3")).toBe(3);
    expect(parseStatusFilter("pending")).toBeUndefined();
    expect(parseStatusFilter("failed")).toBe("failed");
  });

  it("round-trips the filter and page", () => {
    const { searchParams } = new URL(eventsHref("a1", { status: "failed", page: 2 }), "http://x");
    expect(parseStatusFilter(searchParams.get("status"))).toBe("failed");
    expect(parsePage(searchParams.get("page"))).toBe(2);
  });
});

it("gives a curl request a shell runs as written and the events API accepts", () => {
  const eventName = `it's "done" $(whoami)`;
  const command = curlRequest(
    { eventName, date: "2026-12-09" },
    { url: "https://h.example/api/events", occurredAt: "2026-12-09T00:00:00Z", apiKey: "k1" },
  );
  // Stand in for curl and print each argument it was given.
  const args = execFileSync("sh", ["-c", `curl() { printf '%s\\0' "$@"; }\n${command}`], {
    encoding: "utf8",
  }).split("\0");
  expect(args).toContain("https://h.example/api/events");
  expect(args).toContain("Authorization: Bearer k1");
  const body = JSON.parse(args[args.indexOf("-d") + 1]);
  const parsed = parseEventBody(body, new Date("2026-12-10T00:00:00Z"));
  expect(parsed).toMatchObject({ ok: true, event: { event: eventName } });
});

describe("parseExternalAgentDetails", () => {
  const form = (fields: Record<string, string>) => {
    const data = new FormData();
    const all = { name: " Scout ", software: "HubSpot", role: " ", cadence: "daily", ...fields };
    for (const [name, value] of Object.entries(all)) data.set(name, value);
    return data;
  };

  it("trims, and reads a blank role as none", () => {
    expect(parseExternalAgentDetails(form({}))).toEqual({
      ok: true,
      details: { name: "Scout", software: "HubSpot", role: null, cadence: "daily" },
    });
  });

  it.each<Record<string, string>>([
    { name: " " },
    { software: "" },
    { cadence: "hourly" },
    { role: "x".repeat(121) },
  ])("refuses %o", (fields) => {
    expect(parseExternalAgentDetails(form(fields)).ok).toBe(false);
  });
});
