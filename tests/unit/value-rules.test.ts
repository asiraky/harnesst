/** The pure rules of agent value tracking (issue #435). */
import { describe, expect, it } from "vitest";

import { netValue, priceEvent } from "~/value/calc";
import {
  assertCanAdd,
  assertCanMove,
  buildTree,
  ChartRuleError,
  initialsFor,
  planRemoval,
  reportingLine,
  type ChartNode,
} from "~/value/chart";
import { parseEventBody } from "~/value/event-body";
import { formatAud, formatTokenCost } from "~/value/format";
import { parseValueSettings } from "~/value/settings-form";
import { isOverdue, isTimeZone, periodRange, trendWeeks } from "~/value/time";
import type { ValueRates } from "~/value/types";

const rates: ValueRates = {
  trackValue: true,
  unit: "property",
  minutesPerUnit: 0.25,
  hourlyCost: 60,
  revenuePerUnit: 0.1,
  valueBasis: "estimated",
};

describe("pricing an event", () => {
  const event = { status: "succeeded" as const, quantity: 480, revenue: null };

  it("values time saved and revenue, less the token cost", () => {
    const priced = priceEvent(event, rates);
    expect(priced).toEqual({ efficiencyMinutes: 120, efficiencyValue: 120, revenueValue: 48 });
    expect(netValue(priced, 0.58)).toBeCloseTo(167.42);
    expect(netValue(priced, null)).toBe(168);
  });

  it("lets revenue on the event replace revenue per unit, including zero", () => {
    expect(priceEvent({ ...event, revenue: 500 }, rates).revenueValue).toBe(500);
    expect(priceEvent({ ...event, revenue: 0 }, rates).revenueValue).toBe(0);
  });

  it("earns nothing when it failed or the agent is cost only", () => {
    const nothing = { efficiencyMinutes: 0, efficiencyValue: 0, revenueValue: 0 };
    expect(priceEvent({ ...event, status: "failed", revenue: 9 }, rates)).toEqual(nothing);
    expect(priceEvent({ ...event, revenue: 9 }, { ...rates, trackValue: false })).toEqual(nothing);
  });
});

describe("event body", () => {
  const now = new Date("2026-12-10T00:00:00Z");
  const valid = {
    key: "listings/2026-12-09/daily",
    event: "listings.checked",
    status: "succeeded",
    quantity: 486,
    revenue: null,
    tokenCost: 0.58,
    occurredAt: "2026-12-09T07:52:00+11:00",
  };

  it("reads the documented body", () => {
    expect(parseEventBody(valid, now)).toEqual({
      ok: true,
      event: { ...valid, occurredAt: new Date("2026-12-08T20:52:00Z") },
    });
  });

  it("treats a missing revenue and token cost as not sent", () => {
    const { revenue: _r, tokenCost: _t, ...rest } = valid;
    expect(parseEventBody(rest, now)).toMatchObject({
      ok: true,
      event: { revenue: null, tokenCost: null },
    });
  });

  it.each([
    ["not an object", [valid]],
    ["no key", { ...valid, key: " " }],
    ["a NUL in the key", { ...valid, key: "a\u0000b" }],
    ["an unknown status", { ...valid, status: "skipped" }],
    ["a quantity sent as text", { ...valid, quantity: "486" }],
    ["a negative quantity", { ...valid, quantity: -1 }],
    ["a negative token cost", { ...valid, tokenCost: -0.1 }],
    ["an absurd amount", { ...valid, revenue: 1e300 }],
    ["a time without an offset", { ...valid, occurredAt: "2026-12-09T07:52:00" }],
    ["an impossible date", { ...valid, occurredAt: "2026-13-40T07:52:00Z" }],
    ["a time in the future", { ...valid, occurredAt: "2026-12-11T00:00:00Z" }],
  ])("refuses %s", (_name, body) => {
    expect(parseEventBody(body, now)).toMatchObject({ ok: false });
  });

  it("allows for a sender whose clock is slightly fast", () => {
    expect(
      parseEventBody({ ...valid, occurredAt: "2026-12-10T00:02:00Z" }, now).ok,
    ).toBe(true);
  });
});

describe("periods in the workspace timezone", () => {
  // 1 December in Sydney, still 30 November in UTC.
  const now = new Date("2026-11-30T14:00:00Z");

  it("uses the local month", () => {
    expect(periodRange("this-month", now, "Australia/Sydney")).toEqual({
      from: "2026-12-01",
      to: "2027-01-01",
    });
    expect(periodRange("this-month", now, "UTC")).toEqual({
      from: "2026-11-01",
      to: "2026-12-01",
    });
    expect(periodRange("last-month", new Date("2026-01-15T00:00:00Z"), "UTC")).toEqual({
      from: "2025-12-01",
      to: "2026-01-01",
    });
  });

  it("counts today as one of the last 90 days", () => {
    expect(periodRange("90-days", new Date("2026-04-01T00:00:00Z"), "UTC").from).toBe(
      "2026-01-02",
    );
  });

  it("gives 13 Mondays ending with the current local week", () => {
    const weeks = trendWeeks(new Date("2026-12-13T14:00:00Z"), "Australia/Sydney");
    expect(weeks).toHaveLength(13);
    expect(weeks.at(-1)).toBe("2026-12-14");
    expect(weeks[0]).toBe("2026-09-21");
    expect(trendWeeks(new Date("2026-12-13T14:00:00Z"), "UTC").at(-1)).toBe("2026-12-07");
  });

  it("accepts named zones only", () => {
    expect(isTimeZone("Australia/Sydney")).toBe(true);
    expect(isTimeZone("UTC")).toBe(true);
    expect(isTimeZone("Mars/Olympus")).toBe(false);
    expect(isTimeZone("+10:00")).toBe(false);
  });
});

describe("overdue", () => {
  const friday = new Date("2026-12-11T09:00:00Z");
  const at = (iso: string) => new Date(iso);

  it("waits for a whole missed day", () => {
    expect(isOverdue("daily", friday, at("2026-12-12T23:59:00Z"), "UTC")).toBe(false);
    expect(isOverdue("daily", friday, at("2026-12-13T00:00:00Z"), "UTC")).toBe(true);
  });

  it("doesn't count the weekend against a weekday agent", () => {
    expect(isOverdue("weekdays", friday, at("2026-12-14T23:00:00Z"), "UTC")).toBe(false);
    expect(isOverdue("weekdays", friday, at("2026-12-15T00:00:00Z"), "UTC")).toBe(true);
  });

  it("gives a weekly agent seven days, and one with no schedule forever", () => {
    expect(isOverdue("weekly", friday, at("2026-12-18T23:00:00Z"), "UTC")).toBe(false);
    expect(isOverdue("weekly", friday, at("2026-12-19T00:00:00Z"), "UTC")).toBe(true);
    expect(isOverdue("none", friday, at("2030-01-01T00:00:00Z"), "UTC")).toBe(false);
  });

  it("judges days in the workspace timezone", () => {
    const now = at("2026-12-12T14:00:00Z");
    expect(isOverdue("daily", friday, now, "Australia/Sydney")).toBe(true);
    expect(isOverdue("daily", friday, now, "UTC")).toBe(false);
  });
});

describe("org chart rules", () => {
  const node = (
    id: string,
    parentId: string | null,
    kind: ChartNode["kind"] = "person",
    sortOrder = 0,
  ): ChartNode => ({ id, parentId, kind, sortOrder });
  const chart = (...nodes: ChartNode[]) => new Map(nodes.map((n) => [n.id, n]));
  const team = chart(
    node("ceo", null),
    node("bot", "ceo", "agent", 0),
    node("ops", "ceo", "person", 1),
    node("lead", "ops"),
    node("bot2", "lead", "agent"),
  );

  it("reads the line nearest manager first", () => {
    expect(reportingLine(team, "bot2")).toEqual(["lead", "ops", "ceo"]);
    expect(reportingLine(team, "ceo")).toEqual([]);
  });

  it("puts people before agents whatever order they were added in", () => {
    expect(buildTree([...team.values()])?.children.map((c) => c.id)).toEqual(["ops", "bot"]);
    expect(buildTree([])).toBeNull();
  });

  it("keeps agents at the bottom and one person at the top", () => {
    expect(() => assertCanAdd(team, "bot", "person")).toThrow(ChartRuleError);
    expect(() => assertCanAdd(team, null, "person")).toThrow(ChartRuleError);
    expect(() => assertCanAdd(chart(), null, "agent")).toThrow(ChartRuleError);
    expect(() => assertCanAdd(chart(), null, "person")).not.toThrow();
    expect(() => assertCanAdd(team, "gone", "agent")).toThrow(ChartRuleError);
  });

  it("refuses a move that would cut a branch off the chart", () => {
    expect(() => assertCanMove(team, "ops", "lead")).toThrow(ChartRuleError);
    expect(() => assertCanMove(team, "ops", "ops")).toThrow(ChartRuleError);
    expect(() => assertCanMove(team, "ceo", "lead")).toThrow(ChartRuleError);
    expect(() => assertCanMove(team, "lead", "bot")).toThrow(ChartRuleError);
    expect(() => assertCanMove(team, "lead", "ceo")).not.toThrow();
  });

  it("sends a removed person's reports to their manager", () => {
    expect(planRemoval(team, "ops")).toEqual({ reports: ["lead"], newParentId: "ceo" });
  });

  it("removes the top person only when one person can take over", () => {
    expect(() => planRemoval(team, "ceo")).toThrow(ChartRuleError);
    expect(() => planRemoval(chart(node("a", null), node("b", "a", "agent")), "a")).toThrow(
      ChartRuleError,
    );
    expect(planRemoval(chart(node("a", null), node("b", "a")), "a")).toEqual({
      reports: ["b"],
      newParentId: null,
    });
    expect(planRemoval(chart(node("a", null)), "a")).toEqual({ reports: [], newParentId: null });
  });

  it("makes initials from the first and last name", () => {
    expect(initialsFor("Priya van Nair")).toBe("PN");
    expect(initialsFor("cher")).toBe("C");
    expect(initialsFor("  ")).toBe("");
  });
});

describe("value settings form", () => {
  const form = (over: Record<string, string> = {}) => {
    const data = new FormData();
    const fields = {
      trackValue: "on",
      eventName: " listings.checked ",
      unit: "",
      minutesPerUnit: "0.25",
      hourlyCost: "60",
      revenuePerUnit: "",
      valueBasis: "measured",
      ...over,
    };
    for (const [k, v] of Object.entries(fields)) data.set(k, v);
    return data;
  };

  it("reads the fields, with blanks as their defaults", () => {
    expect(parseValueSettings(form())).toEqual({
      ok: true,
      settings: {
        trackValue: true,
        eventName: "listings.checked",
        unit: "unit",
        minutesPerUnit: 0.25,
        hourlyCost: 60,
        revenuePerUnit: 0,
        valueBasis: "measured",
      },
    });
  });

  it.each<Record<string, string>>([
    { hourlyCost: "-1" },
    { hourlyCost: "sixty" },
    { minutesPerUnit: "Infinity" },
    { valueBasis: "guessed" },
  ])("refuses %o", (over) => {
    expect(parseValueSettings(form(over)).ok).toBe(false);
  });
});

describe("money", () => {
  it("never shows a real amount as zero, or float dust as an amount", () => {
    expect(formatAud(0.004)).not.toBe(formatAud(0));
    expect(formatAud(1e-12)).toBe(formatAud(0));
    expect(formatAud(0.58, { whole: true })).toBe("$0.58 AUD");
  });

  it("shows a loss as one", () => {
    expect(formatAud(-1234.5)).toBe("−$1,234.50 AUD");
  });

  it("tells an unreported cost from a free one", () => {
    expect(formatTokenCost(null)).not.toBe(formatTokenCost(0));
  });
});
