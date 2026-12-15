/** The request an agent sends, written out to copy (issue #435 §2 and §7). Client-safe. */
export const KEY_PLACEHOLDER = "YOUR_API_KEY";
const EVENT_PLACEHOLDER = "your.event";

export interface RequestExample {
  /** The agent's configured event name, when it has one. */
  eventName: string | null;
  /** Today in the workspace's timezone, as an example of what belongs in a key. */
  date: string;
}

/** The call a harnesst agent's own code makes, through the helper harnesst writes into its repo. */
export function helperCall({ eventName, date }: RequestExample, importFrom: string): string {
  return `import { sendAgentEvent } from ${JSON.stringify(importFrom)};

await sendAgentEvent({
  key: ${JSON.stringify(`daily/${date}`)},
  event: ${JSON.stringify(eventName ?? EVENT_PLACEHOLDER)},
  status: "succeeded",
  quantity: 1,
  tokenCost: 0.58,
});`;
}

/** Inside single quotes a shell reads everything literally except the quote itself. */
const shellQuote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

export function curlRequest(
  { eventName, date }: RequestExample,
  { url, occurredAt, apiKey }: { url: string; occurredAt: string; apiKey?: string },
): string {
  const body = JSON.stringify(
    {
      key: `daily/${date}`,
      event: eventName ?? EVENT_PLACEHOLDER,
      status: "succeeded",
      quantity: 1,
      revenue: null,
      tokenCost: 0.58,
      occurredAt,
    },
    null,
    2,
  );
  return [
    `curl -X POST ${shellQuote(url)}`,
    `  -H ${shellQuote(`Authorization: Bearer ${apiKey ?? KEY_PLACEHOLDER}`)}`,
    `  -H 'Content-Type: application/json'`,
    `  -d ${shellQuote(body)}`,
  ].join(" \\\n");
}
