import { defineTool } from "eve/tools";
import { z } from "zod";
import { ledgerRpc } from "../lib/ledger.js";
export default defineTool({
  description:
    "Send an item waiting at a human approval back for changes because a human asked for them: in conversation with you, in a reply to your notification, or anywhere else outside the approval page. " +
    "This is the same rejection as Reject on the approval page. The ledger records who asked and their words, marks the open approval rejected by them via you, answers any open block on the item, moves it to the gate's rejection stage (build for merge approval) and wakes that stage's owner with the feedback. " +
    "Use it as soon as the request is clear enough to build. Recap it with the human if you need to, but do not block the item on a clarifying question first: the human tests the next preview. " +
    "It never approves. Only the human approves, on the approval page. Only the human proxy can call it, and only while the item is at a human gate (allowed_actions.request_changes).",
  inputSchema: z.object({
    item_id: z.string().uuid(),
    expected_version: z
      .number()
      .int()
      .positive()
      .describe(
        "Version returned by your latest item read; re-read after stale errors.",
      ),
    requested_by: z
      .string()
      .min(1)
      .describe("Name of the human who asked for the changes."),
    feedback: z
      .string()
      .min(1)
      .describe(
        "The changes they asked for, in their words, numbered when there are several. The builder works from this text, so include everything they said that affects the work.",
      ),
  }),
  execute: (input, ctx) => ledgerRpc("request_changes", input, ctx),
});
