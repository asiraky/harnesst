/** An agent's figures for a period, its last 13 weeks, and its newest events (issue #435 §6). */
import { Link, type LoaderFunctionArgs } from "react-router";

import { sessionLoader } from "~/auth/session.server";
import { Panel } from "~/components/usage";
import { EventList } from "~/components/value/event-list";
import { FigureTiles } from "~/components/value/figures";
import { PeriodPicker } from "~/components/value/layout";
import { WeeklyTrend } from "~/components/value/weekly-trend";
import { loadAgentOverview } from "~/value/agent-page.server";
import { eventsHref, isCostOnly, toEventRow } from "~/value/event-view";
import { requireWorkspaceAgent } from "~/value/settings-page.server";
import { getValueSettings } from "~/value/settings.server";
import { parsePeriod } from "~/value/time";
import { getWorkspaceTimezone } from "~/value/timezone.server";
import { requireWorkspaceMember } from "~/value/viewer.server";
import type { Route } from "./+types/org-chart.agents.$agentId.overview";

export const loader = (args: LoaderFunctionArgs) =>
  sessionLoader(
    args,
    async ({ auth }) => {
      const { orgId } = await requireWorkspaceMember(auth, args.request);
      const agent = await requireWorkspaceAgent(orgId, args.params.agentId ?? "");
      const period = parsePeriod(new URL(args.request.url).searchParams.get("period"));
      const [{ timeZone }, settings] = await Promise.all([
        getWorkspaceTimezone(orgId),
        getValueSettings(agent.id),
      ]);
      const { figures, trend, recent } = await loadAgentOverview(
        orgId,
        agent.id,
        period,
        timeZone,
      );
      return {
        agentId: agent.id,
        period,
        timeZone,
        figures,
        trend,
        costOnly: isCostOnly(settings, figures),
        recent: recent.map(toEventRow),
      };
    },
    { ensureSignedIn: true },
  );

export default function AgentOverview({ loaderData }: Route.ComponentProps) {
  const { agentId, period, timeZone, figures, trend, costOnly, recent } = loaderData;
  return (
    <>
      <div className="mb-4">
        <PeriodPicker path={`/org-chart/agents/${agentId}`} period={period} />
      </div>
      <FigureTiles figures={figures} costOnly={costOnly} />
      <WeeklyTrend
        trend={trend}
        note={
          costOnly ? "This agent is cost only, so its token cost shows below zero." : undefined
        }
      />
      <Panel
        title="Recent events, in AUD"
        aside={
          recent.length > 0 && (
            <Link
              to={eventsHref(agentId)}
              className="inline-flex items-center underline underline-offset-4 hover:text-foreground max-sm:min-h-11"
            >
              All events
            </Link>
          )
        }
      >
        {recent.length > 0 ? (
          <EventList events={recent} timeZone={timeZone} />
        ) : (
          <p className="text-sm text-muted-foreground">
            No events yet. The request this agent sends is under{" "}
            <Link
              to={`/org-chart/agents/${agentId}/value`}
              className="underline underline-offset-4 hover:text-foreground"
            >
              Value settings
            </Link>
            .
          </p>
        )}
      </Panel>
    </>
  );
}
