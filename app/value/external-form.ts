/** Parses an external agent's details form (issue #435 §7). Client-safe. */
import { MAX_DETAIL } from "./chart";
import { EXPECTED_CADENCES, type ExpectedCadence } from "./types";

/** What a new external agent needs; its cadence is set later, on its Connection tab. */
export interface ExternalAgentInput {
  name: string;
  software: string;
  role: string | null;
}

export interface ExternalAgentDetails extends ExternalAgentInput {
  cadence: ExpectedCadence;
}

type Parsed<T> = { ok: true; details: T } | { ok: false; error: string };

const field = (form: FormData, name: string) => String(form.get(name) ?? "").trim();

export function parseExternalAgent(form: FormData): Parsed<ExternalAgentInput> {
  const name = field(form, "name");
  const software = field(form, "software");
  const role = field(form, "role");
  if (!name) return { ok: false, error: "Enter the agent's name." };
  if (!software) return { ok: false, error: "Enter the software the agent runs in." };
  if ([name, software, role].some((value) => value.length > MAX_DETAIL)) {
    return { ok: false, error: `Name, software and role can be at most ${MAX_DETAIL} characters.` };
  }
  return { ok: true, details: { name, software, role: role || null } };
}

export function parseExternalAgentDetails(form: FormData): Parsed<ExternalAgentDetails> {
  const parsed = parseExternalAgent(form);
  if (!parsed.ok) return parsed;
  const cadence = EXPECTED_CADENCES.find((c) => c === field(form, "cadence"));
  if (!cadence) return { ok: false, error: "Pick how often events are expected." };
  return { ok: true, details: { ...parsed.details, cadence } };
}
