/**
 * Net value by week for the last 13 weeks. Hand-drawn like the usage charts, with a zero line
 * because a week can cost more than it earned. The same figures are in a table underneath: bars
 * this narrow can't carry readable amounts on a phone.
 */
import { Panel } from "~/components/usage";
import { cn } from "~/lib/utils";
import { formatAud, formatLocalDate } from "~/value/format";
import type { LocalDate } from "~/value/time";
import { trendScale } from "~/value/trend";

export interface TrendPoint {
  week: LocalDate;
  net: number;
}

const axis = (amount: number) => formatAud(amount, { whole: true, code: false });

export function WeeklyTrend({ trend, note }: { trend: TrendPoint[]; note?: string }) {
  const scale = trendScale(trend.map((point) => point.net));
  return (
    <Panel title="Net value by week" aside="Last 13 weeks, AUD, weeks start Monday">
      {scale ? (
        <>
          <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2">
            <div
              aria-hidden
              className="relative flex h-40 flex-col justify-between text-right text-[11px] leading-none tabular-nums text-muted-foreground"
            >
              <span>{axis(scale.max)}</span>
              {scale.zero > 12 && scale.zero < 88 && (
                <span
                  className="absolute right-0 -translate-y-1/2"
                  style={{ top: `${scale.zero}%` }}
                >
                  {axis(0)}
                </span>
              )}
              <span>{axis(scale.min)}</span>
            </div>
            <svg
              role="img"
              aria-label={`Net value by week, from ${formatAud(Math.min(...trend.map((p) => p.net)), { whole: true })} to ${formatAud(Math.max(...trend.map((p) => p.net)), { whole: true })}. Every week is listed below.`}
              viewBox={`0 0 ${trend.length} 100`}
              preserveAspectRatio="none"
              className="h-40 w-full overflow-visible"
            >
              {trend.map((point, i) => (
                <rect
                  key={point.week}
                  x={i + 0.14}
                  width={0.72}
                  y={scale.bars[i].top}
                  height={scale.bars[i].height}
                  className={point.net < 0 ? "fill-destructive" : "fill-primary"}
                >
                  <title>{`Week of ${formatLocalDate(point.week)}: ${formatAud(point.net)}`}</title>
                </rect>
              ))}
              <line
                x1={0}
                x2={trend.length}
                y1={scale.zero}
                y2={scale.zero}
                vectorEffect="non-scaling-stroke"
                strokeWidth={1}
                className="stroke-muted-foreground"
              />
            </svg>
            <div aria-hidden className="col-start-2 mt-1.5 flex">
              {trend.map((point, i) => (
                <span
                  key={point.week}
                  className={cn(
                    "flex min-w-0 flex-1 justify-center whitespace-nowrap text-[11px] text-muted-foreground",
                    // Thirteen labels don't fit a phone; every fourth does.
                    i % 4 !== 0 && "max-lg:invisible",
                  )}
                >
                  {formatLocalDate(point.week)}
                </span>
              ))}
            </div>
          </div>
          <details className="mt-3 text-sm">
            <summary className="flex min-h-11 w-fit cursor-pointer items-center text-muted-foreground hover:text-foreground sm:min-h-8">
              Show weekly figures
            </summary>
            <table className="w-full max-w-sm tabular-nums">
              <thead>
                <tr className="border-b text-left text-xs text-muted-foreground">
                  <th scope="col" className="py-1.5 font-medium">
                    Week of
                  </th>
                  <th scope="col" className="py-1.5 text-right font-medium">
                    Net value
                  </th>
                </tr>
              </thead>
              <tbody>
                {[...trend].reverse().map((point, i) => (
                  <tr key={point.week} className="border-b last:border-0">
                    <td className="py-1.5">
                      {formatLocalDate(point.week)}
                      {i === 0 && <span className="text-muted-foreground"> (this week)</span>}
                    </td>
                    <td className="py-1.5 text-right">{formatAud(point.net)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        </>
      ) : (
        <p className="text-sm text-muted-foreground">No figures in the last 13 weeks.</p>
      )}
      {note && <p className="mt-2 text-xs text-muted-foreground">{note}</p>}
    </Panel>
  );
}
