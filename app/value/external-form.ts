/** Parses an external agent's details form (issue #435 §7). Client-safe. */
import { EXPECTED_CADENCES, type ExpectedCadence } from "./types";

export interface ExternalAgentDetails {
  name: string;
  software: string;
  role: string | null;
  cadence: ExpectedCadence;
}

export type ParsedDetails =
  | { ok: true; details: ExternalAgentDetails }
  | { ok: false; error: string };

export const MAX_DETAIL = 120;

export function parseExternalAgentDetails(form: FormData): ParsedDetails {
  const text = (name: string) => String(form.get(name) ?? "").trim();
  const name = text("name");
  const software = text("software");
  const role = text("role");
  const cadence = EXPECTED_CADENCES.find((c) => c === text("cadence"));
  if (!name) return { ok: false, error: "Enter the agent's name." };
  if (!software) return { ok: false, error: "Enter the software the agent runs in." };
  if ([name, software, role].some((value) => value.length > MAX_DETAIL)) {
    return { ok: false, error: `Name, software and role can be at most ${MAX_DETAIL} characters.` };
  }
  if (!cadence) return { ok: false, error: "Pick how often events are expected." };
  return { ok: true, details: { name, software, role: role || null, cadence } };
}
