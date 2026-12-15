/** What the value screens say about one event or one set of figures (issue #435 §6). Client-safe. */
import type { AgentEvent } from "~/db/schema";

import { netValue } from "./calc";
import { EVENT_STATUSES, type EventStatus, type Figures, type ValueRates } from "./types";

export const EVENTS_PER_PAGE = 50;

/** The event columns the browser needs. */
export type EventRow = Pick<
  AgentEvent,
  | "id"
  | "key"
  | "event"
  | "status"
  | "quantity"
  | "revenue"
  | "tokenCost"
  | "occurredAt"
  | "environment"
  | "live"
  | "efficiencyValue"
  | "revenueValue"
  | "trackValue"
  | "unit"
  | "minutesPerUnit"
  | "hourlyCost"
  | "revenuePerUnit"
> & { net: number; nameExpected: boolean };

export function toEventRow(event: AgentEvent): EventRow {
  return {
    id: event.id,
    key: event.key,
    event: event.event,
    status: event.status,
    quantity: event.quantity,
    revenue: event.revenue,
    tokenCost: event.tokenCost,
    occurredAt: event.occurredAt,
    environment: event.environment,
    live: event.live,
    efficiencyValue: event.efficiencyValue,
    revenueValue: event.revenueValue,
    trackValue: event.trackValue,
    unit: event.unit,
    minutesPerUnit: event.minutesPerUnit,
    hourlyCost: event.hourlyCost,
    revenuePerUnit: event.revenuePerUnit,
    net: netValue(event, event.tokenCost),
    nameExpected: event.event === event.expectedEvent,
  };
}

// Rates can be fractions of a cent, so they are never rounded to one.
const RATE = new Intl.NumberFormat("en-AU", { maximumFractionDigits: 6 });
const rate = (value: number) => RATE.format(value);

/** The rates an event was priced with: "0.25 min × $60/h, $0 per property". */
export function ratesApplied(
  event: Omit<ValueRates, "valueBasis"> & { revenue: number | null },
): string {
  if (!event.trackValue) return "Cost only";
  const revenue =
    event.revenue === null
      ? `$${rate(event.revenuePerUnit)} per ${event.unit}`
      : "revenue sent with the event";
  return `${rate(event.minutesPerUnit)} min × $${rate(event.hourlyCost)}/h, ${revenue}`;
}

/** A cost-only agent still shows the value of events priced before tracking was turned off. */
export function isCostOnly(
  settings: { trackValue: boolean } | null,
  figures: Pick<Figures, "efficiency" | "revenue">,
): boolean {
  return settings?.trackValue === false && figures.efficiency === 0 && figures.revenue === 0;
}

export function parseStatusFilter(value: string | null): EventStatus | undefined {
  return EVENT_STATUSES.find((status) => status === value);
}

/** 1-based; anything that isn't a page number is the first page. */
export function parsePage(value: string | null): number {
  return value && /^[1-9]\d{0,6}$/.test(value) ? Number(value) : 1;
}

export function eventsHref(
  agentId: string,
  { status, page = 1 }: { status?: EventStatus; page?: number } = {},
): string {
  const params = new URLSearchParams();
  if (status) params.set("status", status);
  if (page > 1) params.set("page", String(page));
  const query = params.toString();
  return `/org-chart/agents/${agentId}/events${query ? `?${query}` : ""}`;
}
