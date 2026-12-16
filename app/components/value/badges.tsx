/** Small status marks shared by the org chart and the value dashboards (issue #435). */
import { Badge } from "~/components/ui/badge";
import { cn } from "~/lib/utils";
import { formatDateTime } from "~/value/format";
import type { ConnectionHealth, EventStatus, LastRun } from "~/value/types";

const STATUS_LABEL: Record<EventStatus, string> = {
  succeeded: "Succeeded",
  failed: "Failed",
};

export function EventStatusText({
  status,
  className,
}: {
  status: EventStatus;
  className?: string;
}) {
  return (
    <span className={cn("inline-flex items-center gap-1.5", className)}>
      <span
        aria-hidden
        className={cn(
          "size-1.5 shrink-0 rounded-full",
          status === "succeeded" ? "bg-emerald-500" : "bg-destructive",
        )}
      />
      {STATUS_LABEL[status]}
    </span>
  );
}

/** How the agent's newest live event went. */
export function LastRunText({
  lastRun,
  timeZone,
  className,
}: {
  lastRun: LastRun | null;
  timeZone: string;
  className?: string;
}) {
  if (!lastRun) {
    return <span className={cn("text-muted-foreground", className)}>No events yet</span>;
  }
  return (
    <span title={`Last run ${formatDateTime(lastRun.occurredAt, timeZone)}`}>
      <EventStatusText status={lastRun.status} className={className} />
    </span>
  );
}

export function ExternalTag() {
  return <Badge variant="outline">External</Badge>;
}

export function HealthBadge({ health }: { health: ConnectionHealth }) {
  return health === "overdue" ? (
    <Badge variant="warning">Overdue</Badge>
  ) : (
    <Badge variant="destructive">Key revoked</Badge>
  );
}
