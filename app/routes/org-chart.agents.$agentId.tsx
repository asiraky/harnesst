/**
 * An agent's dashboard (issue #435 §6): the header and tabs around its overview, events, value
 * settings and, for an external agent, its connection. Open to everyone in the workspace. The child
 * loaders run alongside this one, so each of them checks the agent for itself.
 */
import { TriangleAlert } from "lucide-react";
import { Fragment } from "react";
import { data, Link, Outlet, useLocation, type LoaderFunctionArgs } from "react-router";

import { sessionLoader } from "~/auth/session.server";
import { AppShell, PageHeader } from "~/components/shell";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { ExternalTag, HealthBadge, LastRunText } from "~/components/value/badges";
import { Facts, OrgChartCrumbs, TabStrip, TimezoneNote } from "~/components/value/layout";
import { noindexMeta } from "~/lib/seo";
import { loadAgentHeader, type LineSpan } from "~/value/agent-page.server";
import { formatDateTime, formatDay } from "~/value/format";
import { VALUE_BASIS_LABEL } from "~/value/types";
import { requireWorkspaceMember } from "~/value/viewer.server";
import type { Route } from "./+types/org-chart.agents.$agentId";

export const loader = (args: LoaderFunctionArgs) =>
  sessionLoader(
    args,
    async ({ auth }) => {
      const { orgId } = await requireWorkspaceMember(auth, args.request);
      const header = await loadAgentHeader(orgId, args.params.agentId ?? "");
      if (!header) throw data("Not found", { status: 404 });
      return header;
    },
    { ensureSignedIn: true },
  );

export function meta({ loaderData }: Route.MetaArgs) {
  return [{ title: `${loaderData?.agent.name ?? "Agent"} · harnesst` }, ...noindexMeta];
}

const LINK = "underline underline-offset-4 hover:text-foreground max-sm:inline-block max-sm:py-2";

function ReportingHistory({ history, timeZone }: { history: LineSpan[]; timeZone: string }) {
  if (history.length === 0) return null;
  return (
    <details className="mt-3 text-sm">
      <summary className="flex min-h-11 w-fit cursor-pointer items-center text-muted-foreground hover:text-foreground sm:min-h-8">
        Reporting history
      </summary>
      <ol className="space-y-1 border-l pl-4">
        {[...history].reverse().map((span) => (
          <li key={span.from.getTime()}>
            {span.line.map((manager, i) => (
              <Fragment key={manager.id}>
                {i > 0 && <span className="text-muted-foreground">, under </span>}
                <Link to={`/org-chart/people/${manager.id}`} className={LINK}>
                  {manager.name}
                </Link>
              </Fragment>
            ))}{" "}
            <span className="text-muted-foreground">
              {span.to
                ? `${formatDay(span.from, timeZone)} to ${formatDay(span.to, timeZone)}`
                : `since ${formatDay(span.from, timeZone)}`}
            </span>
          </li>
        ))}
      </ol>
    </details>
  );
}

export default function AgentDashboard({ loaderData }: Route.ComponentProps) {
  const { agent, role, node, settings, lastRun, health, history, timezone } = loaderData;
  const { unexpected, liveUndecided } = loaderData;
  const { pathname } = useLocation();
  const base = `/org-chart/agents/${agent.id}`;
  const tabs = [
    { label: "Overview", to: base },
    { label: "Events", to: `${base}/events` },
    { label: "Value settings", to: `${base}/value` },
    ...(agent.external ? [{ label: "Connection", to: `${base}/connection` }] : []),
  ].map((tab) => ({ ...tab, active: pathname.replace(/\/$/, "") === tab.to }));
  return (
    <AppShell>
      <OrgChartCrumbs current={agent.name} />
      <div className="mb-6 [&>div:first-child]:mb-4">
        <PageHeader
          title={
            <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
              {agent.name}
              {agent.external && <ExternalTag />}
              {health && <HealthBadge health={health} />}
            </span>
          }
          description={role}
        />
        <Facts
          items={[
            {
              label: "Reports to",
              value: node ? (
                <Link to={`/org-chart/people/${node.manager.id}`} className={LINK}>
                  {node.manager.name}
                </Link>
              ) : (
                "Not on the org chart"
              ),
            },
            {
              label: "Last run",
              value: (
                <span className="flex flex-wrap items-center gap-x-1.5">
                  <LastRunText lastRun={lastRun} timeZone={timezone.timeZone} />
                  {lastRun && (
                    <span className="text-muted-foreground">
                      {formatDateTime(lastRun.occurredAt, timezone.timeZone)}
                    </span>
                  )}
                </span>
              ),
            },
            {
              label: "Value basis",
              value: settings ? VALUE_BASIS_LABEL[settings.valueBasis] : "Not set",
            },
            ...(agent.external ? [{ label: "Runs in", value: agent.external.software }] : []),
          ]}
        />
        <ReportingHistory history={history} timeZone={timezone.timeZone} />
      </div>
      {liveUndecided && (
        <Alert className="mb-6 border-amber-500/50">
          <TriangleAlert className="text-amber-600 dark:text-amber-500" aria-hidden />
          <AlertTitle>No live environment chosen</AlertTitle>
          <AlertDescription>
            {agent.project?.name} has more than one environment, and only events from the live one
            count. Until one is chosen, this agent&apos;s events are stored as Not live. Publish
            asks which one it is.
          </AlertDescription>
        </Alert>
      )}
      {unexpected.length > 0 && settings?.eventName && (
        <Alert className="mb-6 border-amber-500/50">
          <TriangleAlert className="text-amber-600 dark:text-amber-500" aria-hidden />
          <AlertTitle>Unexpected event name</AlertTitle>
          <AlertDescription className="[overflow-wrap:anywhere]">
            This agent is set up to send <code className="font-mono">{settings.eventName}</code>,
            but it also sent{" "}
            {unexpected.map((event, i) => (
              <span key={event.event}>
                {i > 0 && ", "}
                <code className="font-mono">{event.event}</code> (last on{" "}
                {formatDay(event.receivedAt, timezone.timeZone)})
              </span>
            ))}
            . The wrong name doesn&apos;t stop an event from counting. Change it in{" "}
            <Link to={`${base}/value`}>Value settings</Link> or in the agent.
          </AlertDescription>
        </Alert>
      )}
      {!settings && (
        <Alert className="mb-6">
          <AlertTitle>No value settings yet</AlertTitle>
          <AlertDescription>
            Until you set what this agent&apos;s work is worth, only revenue it sends itself counts
            as value. <Link to={`${base}/value`}>Set value settings</Link>. They apply to events
            that arrive from then on.
          </AlertDescription>
        </Alert>
      )}
      <TabStrip label="Agent sections" items={tabs} />
      <Outlet />
      <TimezoneNote {...timezone} />
    </AppShell>
  );
}
