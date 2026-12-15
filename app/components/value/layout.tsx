/** Page furniture shared by the value dashboards: breadcrumb, tabs, link filters, timezone note. */
import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router";

import { cn } from "~/lib/utils";
import { PERIODS, PERIOD_LABEL, type Period } from "~/value/time";

const TARGET = "max-sm:inline-flex max-sm:min-h-11 max-sm:items-center";

export function OrgChartCrumbs({ current }: { current: string }) {
  return (
    <nav aria-label="Breadcrumb" className="mb-4 flex min-w-0 items-center gap-1 text-sm">
      <Link
        to="/org-chart"
        className={cn("shrink-0 text-muted-foreground hover:text-foreground", TARGET)}
      >
        Org chart
      </Link>
      <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      <span aria-current="page" className="truncate font-medium">
        {current}
      </span>
    </nav>
  );
}

export interface LinkItem {
  label: string;
  to: string;
  active: boolean;
}

/** Tabs inside a page, in the style of the repo tabs in the header. */
export function TabStrip({ label, items }: { label: string; items: LinkItem[] }) {
  return (
    <div className="mb-6 border-b">
      <nav aria-label={label} className="-mb-px flex overflow-x-auto overflow-y-hidden">
        {items.map((item) => (
          <Link
            key={item.to}
            to={item.to}
            preventScrollReset
            aria-current={item.active ? "page" : undefined}
            className={cn(
              "inline-flex min-h-11 shrink-0 items-center whitespace-nowrap border-b-2 px-3 text-sm transition-colors sm:min-h-10",
              item.active
                ? "border-foreground font-medium text-foreground"
                : "border-transparent text-muted-foreground hover:text-foreground",
            )}
          >
            {item.label}
          </Link>
        ))}
      </nav>
    </div>
  );
}

/** An agent's repo settings are two pages: everything about its repo, and what its work is worth. */
export function AgentSettingsTabs({
  base,
  active,
}: {
  /** The agent's repo path, without a trailing slash. */
  base: string;
  active: "general" | "value";
}) {
  return (
    <TabStrip
      label="Settings sections"
      items={[
        { label: "General", to: `${base}/settings`, active: active === "general" },
        { label: "Value", to: `${base}/settings/value`, active: active === "value" },
      ]}
    />
  );
}

/** A short row of links where one is selected, such as a period or a status filter. */
export function LinkGroup({ label, items }: { label: string; items: LinkItem[] }) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-1 text-xs">
      {items.map((item) => (
        <Link
          key={item.to}
          to={item.to}
          preventScrollReset
          aria-current={item.active ? "true" : undefined}
          className={cn(
            "inline-flex min-h-11 items-center rounded-md border px-2.5 text-muted-foreground hover:text-foreground sm:min-h-8",
            item.active && "bg-muted font-medium text-foreground",
          )}
        >
          {item.label}
        </Link>
      ))}
    </div>
  );
}

export function PeriodPicker({ path, period }: { path: string; period: Period }) {
  return (
    <LinkGroup
      label="Period"
      items={PERIODS.map((p) => ({
        label: PERIOD_LABEL[p],
        to: p === "this-month" ? path : `${path}?period=${p}`,
        active: p === period,
      }))}
    />
  );
}

/** Says which timezone the dates are in, and where to change it when nobody has picked one. */
export function TimezoneNote({ timeZone, isSet }: { timeZone: string; isSet: boolean }) {
  return (
    <p className="mt-6 text-xs text-muted-foreground">
      {isSet ? (
        `Dates and periods are in ${timeZone}.`
      ) : (
        <>
          No workspace timezone is set, so dates and periods are in UTC. An owner or admin can pick
          one in{" "}
          <Link to="/settings" className="underline underline-offset-4 hover:text-foreground">
            workspace settings
          </Link>
          .
        </>
      )}
    </p>
  );
}

/** Label and value pairs under a page title; they wrap on a phone. */
export function Facts({ items }: { items: { label: string; value: ReactNode }[] }) {
  return (
    <dl className="flex flex-wrap gap-x-6 gap-y-3 text-sm">
      {items.map((item) => (
        <div key={item.label} className="min-w-0">
          <dt className="text-xs text-muted-foreground">{item.label}</dt>
          <dd className="mt-0.5 [overflow-wrap:anywhere]">{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}
