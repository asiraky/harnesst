/** Geometry of the weekly net value chart, where a week can be below zero. Client-safe. */
export interface TrendBar {
  /** Percent from the top of the plot. */
  top: number;
  /** Percent of the plot's height. */
  height: number;
}

export interface TrendScale {
  max: number;
  min: number;
  /** Where zero sits, in percent from the top. */
  zero: number;
  bars: TrendBar[];
}

/** The smallest bar that can still be seen, so a small week doesn't look like an empty one. */
const MIN_BAR = 1.5;

/** Null when every week is zero: there is nothing to draw. */
export function trendScale(values: number[]): TrendScale | null {
  const max = Math.max(0, ...values);
  const min = Math.min(0, ...values);
  const span = max - min;
  if (span === 0) return null;
  const zero = (max / span) * 100;
  return {
    max,
    min,
    zero,
    bars: values.map((value) => {
      if (value === 0) return { top: zero, height: 0 };
      const height = Math.max((Math.abs(value) / span) * 100, MIN_BAR);
      return { top: value > 0 ? Math.max(zero - height, 0) : Math.min(zero, 100 - height), height };
    }),
  };
}
