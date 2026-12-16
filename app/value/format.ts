/**
 * Money and dates as the value screens show them. Locale and timezone are always explicit, so the
 * server and the browser render the same text and "today" means the workspace's today.
 */
import type { LocalDate } from "./time";

const LOCALE = "en-AU";

const CENTS = new Intl.NumberFormat(LOCALE, {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const TENTHS = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 1 });
const WHOLE = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 0 });

/** "$1,234.50 AUD"; `whole` drops the cents for headline figures. */
export function formatAud(
  amount: number,
  { whole = false, code = true }: { whole?: boolean; code?: boolean } = {},
): string {
  // A sub-dollar amount keeps its cents: "$0" would read as nothing.
  const digits = whole && Math.abs(amount) >= 1 ? 0 : 2;
  const text = (digits ? CENTS : WHOLE).format(Math.abs(amount));
  // Below a hundredth of a cent it is float dust, not money.
  const value = Math.abs(amount) < 0.0001 ? 0 : amount;
  const tiny = value !== 0 && !/[1-9]/.test(text);
  const sign = value < 0 ? "−" : "";
  return `${sign}${tiny ? "<$0.01" : `$${text}`}${code ? " AUD" : ""}`;
}

/** A missing token cost is "Not reported", never $0. */
export function formatTokenCost(
  cost: number | null,
  options?: { whole?: boolean; code?: boolean },
): string {
  return cost === null ? "Not reported" : formatAud(cost, options);
}

const QUANTITY = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 2 });

export function formatQuantity(quantity: number): string {
  return QUANTITY.format(quantity);
}

/** Minutes as hours: "2 h", "0.3 h", "1,204 h". */
export function formatHours(minutes: number): string {
  const hours = minutes / 60;
  return `${(hours < 10 ? TENTHS : WHOLE).format(hours)} h`;
}

type DateInput = Date | string;

export function formatDateTime(value: DateInput, timeZone: string): string {
  return new Intl.DateTimeFormat(LOCALE, {
    timeZone,
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(value));
}

export function formatDay(value: DateInput, timeZone: string): string {
  return new Intl.DateTimeFormat(LOCALE, {
    timeZone,
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(new Date(value));
}

const LOCAL_DAY = new Intl.DateTimeFormat(LOCALE, {
  timeZone: "UTC",
  day: "numeric",
  month: "short",
});

/** A week or month boundary, which is already a local date: "7 Dec". */
export function formatLocalDate(date: LocalDate): string {
  return LOCAL_DAY.format(new Date(`${date}T00:00:00Z`));
}
