/** The value calculation (issue #435 §3). Client-safe: the settings tab previews with it. */
import type { EventStatus, ValueRates } from "./types";

export interface PricedEvent {
  efficiencyMinutes: number;
  efficiencyValue: number;
  revenueValue: number;
}

/** A failed event, or one from a cost-only agent, earns nothing. */
export function priceEvent(
  event: { status: EventStatus; quantity: number; revenue: number | null },
  rates: ValueRates,
): PricedEvent {
  if (event.status !== "succeeded" || !rates.trackValue) {
    return { efficiencyMinutes: 0, efficiencyValue: 0, revenueValue: 0 };
  }
  const efficiencyMinutes = event.quantity * rates.minutesPerUnit;
  return {
    efficiencyMinutes,
    efficiencyValue: (efficiencyMinutes / 60) * rates.hourlyCost,
    revenueValue: event.revenue ?? event.quantity * rates.revenuePerUnit,
  };
}

export function netValue(
  priced: Pick<PricedEvent, "efficiencyValue" | "revenueValue">,
  tokenCost: number | null,
): number {
  return priced.efficiencyValue + priced.revenueValue - (tokenCost ?? 0);
}
