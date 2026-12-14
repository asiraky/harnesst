import { defineTool } from "eve/tools";
import { z } from "zod";
import { ledgerRpc } from "../lib/ledger.js";

const blockedBy = z
  .array(z.string().min(1))
  .describe(
    "Tickets that must merge first: ids of tickets under this issue, or keys of tickets this call creates.",
  );

export default defineTool({
  description:
    "Replan an issue's tickets while the issue is in build, blocked or not: create tickets under it and edit open tickets' title, spec or blocked_by, in one atomic call. " +
    "Use it when the build owner asks for resequencing (a ticket stalled and others could go ahead, requirements should move between tickets, a ticket should stop or start blocking another) instead of asking an operator. " +
    "Edits never move a ticket's stage; merged tickets cannot be edited, and the issue's own spec never changes here (that is ledger-update-spec). " +
    "Every blocked_by names a ticket under the same issue, and the ledger refuses a change that makes the dependencies circular. " +
    "A spec change on a ticket that already has a PR unbinds that PR's head, so the PR cannot close the ticket until it gets a push after the replan. " +
    "Each ticket touched records one event with your note; the result lists only the tickets this call created or changed. Nobody is woken: when the build owner blocked the issue for this change, resolve that block with ledger-resolve-block afterwards, saying what changed. " +
    "Intake (the human proxy) only (allowed_actions.replan_tickets on the issue).",
  inputSchema: z.object({
    item_id: z.string().uuid().describe("The issue (feature or bug), not a ticket."),
    expected_version: z
      .number()
      .int()
      .positive()
      .describe(
        "The issue's version from your latest read; re-read after stale errors.",
      ),
    note: z
      .string()
      .min(1)
      .describe("Why the tickets are being replanned, and who asked."),
    create: z
      .array(
        z.object({
          key: z
            .string()
            .min(1)
            .describe(
              "A short name for this new ticket, unique in the call, so blocked_by entries can point at it before it has an id.",
            ),
          title: z.string().min(1),
          spec: z
            .record(z.string(), z.unknown())
            .describe("The ticket's Markdown in body."),
          blocked_by: blockedBy.optional(),
        }),
      )
      .optional(),
    update: z
      .array(
        z.object({
          ticket_id: z.string().uuid(),
          expected_version: z
            .number()
            .int()
            .positive()
            .describe("This ticket's version from your latest read."),
          title: z.string().min(1).optional(),
          spec: z
            .record(z.string(), z.unknown())
            .optional()
            .describe("Replaces the ticket's whole spec; put its Markdown in body."),
          blocked_by: blockedBy
            .optional()
            .describe(
              "Replaces the ticket's whole blocked_by list. Pass [] to clear it; omit to keep it.",
            ),
        }),
      )
      .optional(),
  }),
  execute: (input, ctx) => ledgerRpc("replan_tickets", input, ctx),
});
