/** Parses the `POST /api/events` body (issue #435 §3). Pure. */
import { EVENT_STATUSES, type EventStatus } from "./types";

export interface IncomingEvent {
  key: string;
  event: string;
  status: EventStatus;
  quantity: number;
  revenue: number | null;
  tokenCost: number | null;
  occurredAt: Date;
}

export type ParsedEvent =
  | { ok: true; event: IncomingEvent }
  | { ok: false; error: string };

const MAX_KEY = 255;
export const MAX_EVENT_NAME = 120;
/** Beyond this a number is a bug in the sender, and one of them would swamp every total. */
const MAX_AMOUNT = 1_000_000_000;
/** How far ahead a sender's clock may run. */
const FUTURE_SLACK_MS = 5 * 60_000;
// A date, a time and an offset. Without the offset "09:00" would be read in the server's zone.
const ISO_WITH_OFFSET =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/i;

class Invalid extends Error {}

function text(value: unknown, field: string, max: number): string {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (!trimmed) throw new Invalid(`"${field}" must be a non-empty string.`);
  if (trimmed.length > max) {
    throw new Invalid(`"${field}" can be at most ${max} characters.`);
  }
  // Postgres text can't hold NUL, and no control character belongs in an id or a name.
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f]/.test(trimmed)) {
    throw new Invalid(`"${field}" can't contain control characters.`);
  }
  return trimmed;
}

function amount(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new Invalid(`"${field}" must be a number, zero or more.`);
  }
  if (value > MAX_AMOUNT) throw new Invalid(`"${field}" is too large.`);
  return value;
}

const optionalAmount = (value: unknown, field: string) =>
  value === undefined || value === null ? null : amount(value, field);

function instant(value: unknown, now: Date): Date {
  const date =
    typeof value === "string" && ISO_WITH_OFFSET.test(value) ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) {
    throw new Invalid(
      '"occurredAt" must be an ISO 8601 time with an offset, like 2026-12-09T07:52:00+11:00.',
    );
  }
  if (date.getTime() > now.getTime() + FUTURE_SLACK_MS) {
    throw new Invalid('"occurredAt" can\'t be in the future.');
  }
  return date;
}

export function parseEventBody(value: unknown, now: Date = new Date()): ParsedEvent {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { ok: false, error: "Send one event as a JSON object." };
  }
  const body = value as Record<string, unknown>;
  try {
    if (!EVENT_STATUSES.includes(body.status as EventStatus)) {
      throw new Invalid('"status" must be "succeeded" or "failed".');
    }
    return {
      ok: true,
      event: {
        key: text(body.key, "key", MAX_KEY),
        event: text(body.event, "event", MAX_EVENT_NAME),
        status: body.status as EventStatus,
        quantity: amount(body.quantity, "quantity"),
        revenue: optionalAmount(body.revenue, "revenue"),
        tokenCost: optionalAmount(body.tokenCost, "tokenCost"),
        occurredAt: instant(body.occurredAt, now),
      },
    };
  } catch (err) {
    if (err instanceof Invalid) return { ok: false, error: err.message };
    throw err;
  }
}
