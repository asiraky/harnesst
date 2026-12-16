/** An agent's events: a table where there is room, stacked cards where there isn't. */
import type { ReactNode } from "react";

import { Badge } from "~/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "~/components/ui/table";
import { EventStatusText } from "~/components/value/badges";
import { cn } from "~/lib/utils";
import { ratesApplied, type EventRow } from "~/value/event-view";
import { formatAud, formatDateTime, formatQuantity, formatTokenCost } from "~/value/format";

/** The event's key, plus anything unusual about it. */
function EventIdentity({ event }: { event: EventRow }) {
  return (
    <div className="space-y-1">
      <div className="break-all font-mono text-xs">{event.key}</div>
      {!event.nameExpected && (
        <div className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
          Event name <span className="font-mono">{event.event}</span>
        </div>
      )}
      {!event.live && (
        <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
          <Badge variant="outline">Not live</Badge>
          <span>
            {event.environment ? `From ${event.environment}. ` : ""}Doesn&apos;t count towards any
            figure.
          </span>
        </div>
      )}
    </div>
  );
}

function Amount({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="tabular-nums">{children}</dd>
    </div>
  );
}

const quantity = (event: EventRow) => `${formatQuantity(event.quantity)} ${event.unit}`;

export function EventList({ events, timeZone }: { events: EventRow[]; timeZone: string }) {
  return (
    <div className="@container">
      <div className="hidden @3xl:block">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Time</TableHead>
              <TableHead>Event</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="text-right">Quantity</TableHead>
              <TableHead className="text-right">Efficiency</TableHead>
              <TableHead className="text-right">Revenue</TableHead>
              <TableHead className="text-right">Token cost</TableHead>
              <TableHead className="text-right">Net (AUD)</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody className="tabular-nums">
            {events.map((event) => (
              <TableRow
                key={event.id}
                className={cn("[&>td]:align-top", !event.live && "text-muted-foreground")}
              >
                <TableCell className="text-xs">
                  {formatDateTime(event.occurredAt, timeZone)}
                </TableCell>
                <TableCell className="min-w-48 whitespace-normal">
                  <EventIdentity event={event} />
                  <div className="mt-1 text-xs text-muted-foreground">{ratesApplied(event)}</div>
                </TableCell>
                <TableCell>
                  <EventStatusText status={event.status} />
                </TableCell>
                <TableCell className="text-right whitespace-normal">{quantity(event)}</TableCell>
                <TableCell className="text-right">
                  {formatAud(event.efficiencyValue, { code: false })}
                </TableCell>
                <TableCell className="text-right">
                  {formatAud(event.revenueValue, { code: false })}
                </TableCell>
                <TableCell className="text-right">
                  {formatTokenCost(event.tokenCost, { code: false })}
                </TableCell>
                <TableCell className={cn("text-right", event.live && "font-medium")}>
                  {formatAud(event.net, { code: false })}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <ul className="divide-y @3xl:hidden">
        {events.map((event) => (
          <li
            key={event.id}
            className={cn(
              "space-y-2 py-3 text-sm first:pt-0 last:pb-0",
              !event.live && "text-muted-foreground",
            )}
          >
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
              <EventStatusText status={event.status} />
              <span className="text-xs text-muted-foreground">
                {formatDateTime(event.occurredAt, timeZone)}
              </span>
            </div>
            <EventIdentity event={event} />
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2">
              <Amount label="Net value">
                <span className={cn(event.live && "font-medium")}>{formatAud(event.net)}</span>
              </Amount>
              <Amount label="Quantity">{quantity(event)}</Amount>
              <Amount label="Efficiency">{formatAud(event.efficiencyValue)}</Amount>
              <Amount label="Revenue">{formatAud(event.revenueValue)}</Amount>
              <Amount label="Token cost">{formatTokenCost(event.tokenCost)}</Amount>
              <Amount label="Rates">{ratesApplied(event)}</Amount>
            </dl>
          </li>
        ))}
      </ul>
    </div>
  );
}
