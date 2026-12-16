/**
 * A manager's dashboard (issue #435 §5): what every agent in their team delivered, by the reporting
 * line stored on each event rather than today's chart. Open to everyone in the workspace.
 */
import type { ReactNode } from "react";
import { data, Link, type LoaderFunctionArgs } from "react-router";

import { sessionLoader } from "~/auth/session.server";
import { AppShell, PageHeader } from "~/components/shell";
import { Panel } from "~/components/usage";
import { Badge } from "~/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "~/components/ui/table";
import { ExternalTag } from "~/components/value/badges";
import { FigureTiles } from "~/components/value/figures";
import { OrgChartCrumbs, PeriodPicker, TimezoneNote } from "~/components/value/layout";
import { WeeklyTrend } from "~/components/value/weekly-trend";
import { noindexMeta } from "~/lib/seo";
import { formatAud, formatDay, formatHours, formatTokenCost } from "~/value/format";
import { loadManagerPage, type FormerAgentRow, type ReportRow } from "~/value/manager-page.server";
import { PERIOD_LABEL, parsePeriod } from "~/value/time";
import type { Figures } from "~/value/types";
import { requireWorkspaceMember } from "~/value/viewer.server";
import type { Route } from "./+types/org-chart.people.$nodeId";

export const loader = (args: LoaderFunctionArgs) =>
  sessionLoader(
    args,
    async ({ auth }) => {
      const { orgId } = await requireWorkspaceMember(auth, args.request);
      const period = parsePeriod(new URL(args.request.url).searchParams.get("period"));
      const page = await loadManagerPage(orgId, args.params.nodeId ?? "", period);
      if (!page) throw data("Not found", { status: 404 });
      return { period, ...page };
    },
    { ensureSignedIn: true },
  );

export function meta({ loaderData }: Route.MetaArgs) {
  return [{ title: `${loaderData?.person.name ?? "Team"} · harnesst` }, ...noindexMeta];
}

const LINK =
  "font-medium underline-offset-4 hover:underline max-sm:inline-flex max-sm:min-h-11 max-sm:items-center";

interface Row {
  id: string;
  /** The agent or person, and anything worth knowing about them. */
  identity: ReactNode;
  figures: Figures;
}

/** One line of figures per report: a table where there is room, stacked cards where there isn't. */
function FiguresTable({ heading, rows }: { heading: string; rows: Row[] }) {
  return (
    <div className="@container">
      <div className="hidden @2xl:block">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{heading}</TableHead>
              <TableHead className="text-right">Net value</TableHead>
              <TableHead className="text-right">Efficiency</TableHead>
              <TableHead className="text-right">Revenue</TableHead>
              <TableHead className="text-right">Token cost</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody className="tabular-nums">
            {rows.map(({ id, identity, figures }) => (
              <TableRow key={id} className="[&>td]:align-top">
                <TableCell className="whitespace-normal">{identity}</TableCell>
                <TableCell className="text-right font-medium">
                  {formatAud(figures.net, { code: false })}
                </TableCell>
                <TableCell className="text-right">
                  {formatAud(figures.efficiency, { code: false })}
                  <div className="text-xs text-muted-foreground">
                    {formatHours(figures.efficiencyMinutes)}
                  </div>
                </TableCell>
                <TableCell className="text-right">
                  {formatAud(figures.revenue, { code: false })}
                </TableCell>
                <TableCell className="text-right">
                  {formatTokenCost(figures.tokenCost, { code: false })}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <ul className="divide-y @2xl:hidden">
        {rows.map(({ id, identity, figures }) => (
          <li key={id} className="space-y-2 py-3 text-sm first:pt-0 last:pb-0">
            {identity}
            <dl className="grid grid-cols-2 gap-x-4 gap-y-2 tabular-nums">
              {[
                ["Net value", formatAud(figures.net)],
                [
                  "Efficiency",
                  `${formatAud(figures.efficiency)} (${formatHours(figures.efficiencyMinutes)})`,
                ],
                ["Revenue", formatAud(figures.revenue)],
                ["Token cost", formatTokenCost(figures.tokenCost)],
              ].map(([label, value]) => (
                <div key={label}>
                  <dt className="text-xs text-muted-foreground">{label}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
          </li>
        ))}
      </ul>
    </div>
  );
}

function ReportIdentity({ report }: { report: ReportRow }) {
  const path = report.kind === "agent" ? "agents" : "people";
  return (
    <div>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {report.hasDashboard ? (
          <Link to={`/org-chart/${path}/${report.id}`} className={LINK}>
            {report.name}
          </Link>
        ) : (
          <span className="font-medium">{report.name}</span>
        )}
        <span className="text-xs text-muted-foreground">
          {report.kind === "agent" ? "Agent" : "Person"}
        </span>
        {report.source === "external" && <ExternalTag />}
        {!report.current && <Badge variant="outline">Former direct report</Badge>}
      </div>
      {report.subtitle && <div className="text-xs text-muted-foreground">{report.subtitle}</div>}
    </div>
  );
}

function FormerIdentity({ agent, timeZone }: { agent: FormerAgentRow; timeZone: string }) {
  return (
    <div>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Link to={`/org-chart/agents/${agent.id}`} className={LINK}>
          {agent.name}
        </Link>
        {agent.source === "external" && <ExternalTag />}
      </div>
      <div className="text-xs text-muted-foreground">
        {formatDay(agent.from, timeZone)} to {formatDay(agent.to, timeZone)}
      </div>
    </div>
  );
}

export default function ManagerDashboard({ loaderData }: Route.ComponentProps) {
  const { period, person, figures, trend, reports, former, timezone } = loaderData;
  return (
    <AppShell>
      <OrgChartCrumbs current={person.name} />
      <div className="flex items-start gap-3">
        <span
          aria-hidden
          className="flex size-11 shrink-0 items-center justify-center rounded-full bg-muted text-sm font-medium"
        >
          {person.initials}
        </span>
        <div className="min-w-0 flex-1 [&>div:first-child]:mb-6">
          <PageHeader
            title={
              <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                {person.name}
                {!person.onChart && <Badge variant="outline">No longer on the chart</Badge>}
              </span>
            }
            description={
              <>
                {person.title}
                {person.title && person.manager && ". "}
                {person.manager && (
                  <>
                    Reports to{" "}
                    {person.manager.hasDashboard ? (
                      <Link
                        to={`/org-chart/people/${person.manager.id}`}
                        className="underline underline-offset-4 hover:text-foreground max-sm:inline-block max-sm:py-2"
                      >
                        {person.manager.name}
                      </Link>
                    ) : (
                      person.manager.name
                    )}
                  </>
                )}
              </>
            }
          />
        </div>
      </div>
      <div className="mb-4">
        <PeriodPicker path={`/org-chart/people/${person.id}`} period={period} />
      </div>
      <FigureTiles figures={figures} />
      <WeeklyTrend trend={trend} />
      <Panel title="By direct report" aside={`${PERIOD_LABEL[period]}, AUD`}>
        {reports.length > 0 ? (
          <FiguresTable
            heading="Direct report"
            rows={reports.map((report) => ({
              id: report.id,
              identity: <ReportIdentity report={report} />,
              figures: report.figures,
            }))}
          />
        ) : (
          <p className="text-sm text-muted-foreground">
            Nobody reports to {person.name} now, and no events came through them in this period.
          </p>
        )}
      </Panel>
      {former.length > 0 && (
        <Panel title="Previously in this team" aside="Their whole time here, AUD">
          <FiguresTable
            heading="Agent"
            rows={former.map((agent) => ({
              id: agent.id,
              identity: <FormerIdentity agent={agent} timeZone={timezone.timeZone} />,
              figures: agent.figures,
            }))}
          />
        </Panel>
      )}
      <TimezoneNote {...timezone} />
    </AppShell>
  );
}
