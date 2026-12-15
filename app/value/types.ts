/** Shared, client-safe vocabulary for agent value tracking (issue #435). */

export const VALUE_BASES = ["estimated", "measured", "client_signed_off"] as const;
export type ValueBasis = (typeof VALUE_BASES)[number];

export const VALUE_BASIS_LABEL: Record<ValueBasis, string> = {
  estimated: "Estimated",
  measured: "Measured",
  client_signed_off: "Client signed off",
};

export const EVENT_STATUSES = ["succeeded", "failed"] as const;
export type EventStatus = (typeof EVENT_STATUSES)[number];

export const EXPECTED_CADENCES = ["daily", "weekdays", "weekly", "none"] as const;
export type ExpectedCadence = (typeof EXPECTED_CADENCES)[number];

export const CADENCE_LABEL: Record<ExpectedCadence, string> = {
  daily: "Daily",
  weekdays: "Weekdays",
  weekly: "Weekly",
  none: "No schedule",
};

export type OrgNodeKind = "person" | "agent";

/** Which table an agent's id points into: `agents`, or `external_agents`. */
export type AgentSource = "harnesst" | "external";

export interface AgentRef {
  source: AgentSource;
  id: string;
}

/** What one unit of an agent's work is worth. */
export interface ValueRates {
  trackValue: boolean;
  unit: string;
  minutesPerUnit: number;
  hourlyCost: number;
  revenuePerUnit: number;
  valueBasis: ValueBasis;
}

export interface ValueSettings extends ValueRates {
  eventName: string | null;
}

/** What an agent with no saved settings is priced with: only revenue it sends itself counts. */
export const DEFAULT_VALUE_SETTINGS: ValueSettings = {
  trackValue: true,
  eventName: null,
  unit: "unit",
  minutesPerUnit: 0,
  hourlyCost: 0,
  revenuePerUnit: 0,
  valueBasis: "estimated",
};

/** Summed figures over a set of live events. Money is AUD. */
export interface Figures {
  /** Efficiency + revenue − token cost. */
  net: number;
  efficiency: number;
  efficiencyMinutes: number;
  revenue: number;
  /** Null when no event in the set reported one: "Not reported", never $0. */
  tokenCost: number | null;
  events: number;
  succeeded: number;
  /** Events that did not report a token cost. */
  uncosted: number;
}

export const EMPTY_FIGURES: Figures = {
  net: 0,
  efficiency: 0,
  efficiencyMinutes: 0,
  revenue: 0,
  tokenCost: null,
  events: 0,
  succeeded: 0,
  uncosted: 0,
};

/** The newest live event, which is all "last run" can mean for an agent that runs plain code. */
export interface LastRun {
  status: EventStatus;
  occurredAt: Date;
}

/** Why an external agent needs attention. Harnesst can't see inside the other software. */
export type ConnectionHealth = "overdue" | "key_revoked";
