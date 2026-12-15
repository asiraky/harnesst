/** Every event an agent has sent, with how each one was priced (issue #435 §6). */
import { Link, redirect, type LoaderFunctionArgs } from "react-router";

import { sessionLoader } from "~/auth/session.server";
import { Panel } from "~/components/usage";
import { Button } from "~/components/ui/button";
import { EventList } from "~/components/value/event-list";
import { LinkGroup } from "~/components/value/layout";
import { listAgentEvents } from "~/value/agent-page.server";
import {
  EVENTS_PER_PAGE,
  eventsHref,
  parsePage,
  parseStatusFilter,
  toEventRow,
} from "~/value/event-view";
import { requireWorkspaceAgent } from "~/value/settings-page.server";
import { getWorkspaceTimezone } from "~/value/timezone.server";
import { requireWorkspaceMember } from "~/value/viewer.server";
import type { Route } from "./+types/org-chart.agents.$agentId.events";

export const loader = (args: LoaderFunctionArgs) =>
  sessionLoader(
    args,
    async ({ auth }) => {
      const { orgId } = await requireWorkspaceMember(auth, args.request);
      const agent = await requireWorkspaceAgent(orgId, args.params.agentId ?? "");
      const params = new URL(args.request.url).searchParams;
      const status = parseStatusFilter(params.get("status"));
      const page = parsePage(params.get("page"));
      const [{ timeZone }, { events, total }] = await Promise.all([
        getWorkspaceTimezone(orgId),
        listAgentEvents(agent.id, {
          status,
          limit: EVENTS_PER_PAGE,
          offset: (page - 1) * EVENTS_PER_PAGE,
        }),
      ]);
      const pages = Math.max(1, Math.ceil(total / EVENTS_PER_PAGE));
      if (page > pages) throw redirect(eventsHref(agent.id, { status, page: pages }));
      return {
        agentId: agent.id,
        status: status ?? null,
        page,
        pages,
        total,
        timeZone,
        events: events.map(toEventRow),
      };
    },
    { ensureSignedIn: true },
  );

const FILTERS = [
  { label: "All", status: undefined },
  { label: "Succeeded", status: "succeeded" },
  { label: "Failed", status: "failed" },
] as const;

export default function AgentEvents({ loaderData }: Route.ComponentProps) {
  const { agentId, page, pages, total, timeZone, events } = loaderData;
  const status = loaderData.status ?? undefined;
  return (
    <>
      <LinkGroup
        label="Status"
        items={FILTERS.map((filter) => ({
          label: filter.label,
          to: eventsHref(agentId, { status: filter.status }),
          active: filter.status === status,
        }))}
      />
      <Panel
        title="Events"
        aside={`${total.toLocaleString("en-AU")} ${total === 1 ? "event" : "events"}, amounts in AUD`}
        className="mt-4"
      >
        {events.length > 0 ? (
          <EventList events={events} timeZone={timeZone} />
        ) : (
          <p className="text-sm text-muted-foreground">
            {status ? `No ${status} events.` : "No events yet."}
          </p>
        )}
      </Panel>
      {pages > 1 && (
        <nav
          aria-label="Event pages"
          className="mt-4 flex items-center justify-between gap-3 text-sm text-muted-foreground"
        >
          <PageLink
            label="Newer"
            to={page > 1 ? eventsHref(agentId, { status, page: page - 1 }) : null}
          />
          <span>
            Page {page} of {pages}
          </span>
          <PageLink
            label="Older"
            to={page < pages ? eventsHref(agentId, { status, page: page + 1 }) : null}
          />
        </nav>
      )}
    </>
  );
}

function PageLink({ label, to }: { label: string; to: string | null }) {
  return to ? (
    <Button asChild variant="outline" className="max-sm:min-h-11">
      <Link to={to}>{label}</Link>
    </Button>
  ) : (
    <Button variant="outline" disabled className="max-sm:min-h-11">
      {label}
    </Button>
  );
}
