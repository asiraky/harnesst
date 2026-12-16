/** Parses the Value settings form. Client-safe: the live preview runs it on every keystroke. */
import { MAX_EVENT_NAME } from "./event-body";
import { VALUE_BASES, type ValueBasis, type ValueSettings } from "./types";

export type ParsedSettings =
  | { ok: true; settings: ValueSettings }
  | { ok: false; error: string };

export const MAX_UNIT = 60;
const MAX_RATE = 1_000_000;

export function parseValueSettings(form: FormData): ParsedSettings {
  const text = (name: string) => String(form.get(name) ?? "").trim();
  const errors: string[] = [];
  const rate = (name: string, label: string) => {
    const value = Number(text(name) || "0");
    if (!Number.isFinite(value) || value < 0 || value > MAX_RATE) {
      errors.push(`${label} must be a number between 0 and ${MAX_RATE.toLocaleString("en-AU")}.`);
    }
    return value;
  };
  const eventName = text("eventName");
  const unit = text("unit");
  const basis = text("valueBasis");
  if (eventName.length > MAX_EVENT_NAME) {
    errors.push(`Event name can be at most ${MAX_EVENT_NAME} characters.`);
  }
  if (unit.length > MAX_UNIT) errors.push(`Unit can be at most ${MAX_UNIT} characters.`);
  if (!(VALUE_BASES as readonly string[]).includes(basis)) errors.push("Pick a value basis.");
  const settings: ValueSettings = {
    trackValue: text("trackValue") === "on",
    eventName: eventName || null,
    unit: unit || "unit",
    minutesPerUnit: rate("minutesPerUnit", "Human minutes per unit"),
    hourlyCost: rate("hourlyCost", "Human hourly cost"),
    revenuePerUnit: rate("revenuePerUnit", "Revenue per unit"),
    valueBasis: basis as ValueBasis,
  };
  return errors.length ? { ok: false, error: errors[0] } : { ok: true, settings };
}
