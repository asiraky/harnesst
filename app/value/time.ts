/**
 * Calendar maths for agent value tracking (issue #435 §1), all in the workspace's timezone.
 * Client-safe. A period is a pair of LOCAL dates ("2026-12-01"); Postgres turns an
 * event's instant into its local date to compare, so daylight saving is its problem and not ours.
 */
import type { ExpectedCadence } from "./types";

export const PERIODS = ["this-month", "last-month", "90-days", "all"] as const;
export type Period = (typeof PERIODS)[number];

export const PERIOD_LABEL: Record<Period, string> = {
  "this-month": "This month",
  "last-month": "Last month",
  "90-days": "Last 90 days",
  all: "Since start",
};

export const TREND_WEEKS = 13;

/** A local calendar date, `YYYY-MM-DD`. */
export type LocalDate = string;

/** Start inclusive, end exclusive; null = unbounded. */
export interface DateRange {
  from: LocalDate | null;
  to: LocalDate | null;
}

export function parsePeriod(value: string | null | undefined): Period {
  return (PERIODS as readonly string[]).includes(value ?? "")
    ? (value as Period)
    : "this-month";
}

/** The date it is in `timeZone` at `instant`. */
export function localDate(instant: Date, timeZone: string): LocalDate {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    calendar: "gregory",
    numberingSystem: "latn",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(instant);
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${part("year").padStart(4, "0")}-${part("month")}-${part("day")}`;
}

// Local dates carry no zone, so arithmetic on them happens at UTC midnight where no day is short.
const toUtc = (date: LocalDate) => new Date(`${date}T00:00:00Z`);
const fromUtc = (date: Date): LocalDate => date.toISOString().slice(0, 10);

export function addDays(date: LocalDate, days: number): LocalDate {
  const d = toUtc(date);
  d.setUTCDate(d.getUTCDate() + days);
  return fromUtc(d);
}

function startOfMonth(date: LocalDate, offset = 0): LocalDate {
  const d = toUtc(date);
  return fromUtc(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + offset, 1)));
}

/** 0 = Sunday … 6 = Saturday. */
const weekday = (date: LocalDate) => toUtc(date).getUTCDay();

/** The Monday on or before `date`. */
export function startOfWeek(date: LocalDate): LocalDate {
  return addDays(date, -((weekday(date) + 6) % 7));
}

export function periodRange(period: Period, now: Date, timeZone: string): DateRange {
  const today = localDate(now, timeZone);
  switch (period) {
    case "this-month":
      return { from: startOfMonth(today), to: startOfMonth(today, 1) };
    case "last-month":
      return { from: startOfMonth(today, -1), to: startOfMonth(today) };
    case "90-days":
      return { from: addDays(today, -89), to: null };
    case "all":
      return { from: null, to: null };
  }
}

/** The Mondays of the last 13 weeks, oldest first, ending with the current week. */
export function trendWeeks(now: Date, timeZone: string): LocalDate[] {
  const current = startOfWeek(localDate(now, timeZone));
  return Array.from({ length: TREND_WEEKS }, (_, i) =>
    addDays(current, (i - TREND_WEEKS + 1) * 7),
  );
}

/**
 * Whether an external agent has gone quiet for longer than its cadence allows: a whole day (or
 * whole weekday) has passed since it was last heard from, or more than seven days.
 */
export function isOverdue(
  cadence: ExpectedCadence,
  lastHeardAt: Date,
  now: Date,
  timeZone: string,
): boolean {
  const last = localDate(lastHeardAt, timeZone);
  const today = localDate(now, timeZone);
  switch (cadence) {
    case "none":
      return false;
    case "weekly":
      return today > addDays(last, 7);
    case "daily":
      return today > addDays(last, 1);
    case "weekdays": {
      let next = addDays(last, 1);
      while (weekday(next) === 0 || weekday(next) === 6) next = addDays(next, 1);
      return today > next;
    }
  }
}

/** Whether the runtime knows this IANA zone. */
export function isTimeZone(value: string): boolean {
  // Offsets like "+10:00" parse too, but they ignore daylight saving and Postgres flips their sign.
  if (!/^[A-Za-z]/.test(value)) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}
