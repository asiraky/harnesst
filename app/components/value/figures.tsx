/** The four figures (issue #435 §5 and §6), or just the token cost for a cost-only agent. */
import { StatTile } from "~/components/usage";
import { formatAud, formatHours, formatTokenCost } from "~/value/format";
import type { Figures } from "~/value/types";

/** Said wherever some events came without a cost, so the total isn't taken for all of it. */
function uncostedNote({ tokenCost, uncosted }: Figures): string | undefined {
  if (tokenCost === null || uncosted === 0) return undefined;
  return uncosted === 1 ? "1 event didn't report one" : `${uncosted} events didn't report one`;
}

export function FigureTiles({
  figures,
  costOnly = false,
}: {
  figures: Figures;
  costOnly?: boolean;
}) {
  const cost = (
    <StatTile
      label="Token cost"
      value={formatTokenCost(figures.tokenCost, { whole: true })}
      sub={uncostedNote(figures)}
    />
  );
  return (
    <div>
      {costOnly ? (
        <div className="grid gap-3 sm:grid-cols-2">
          {cost}
          <StatTile
            label="Value"
            value="Cost only"
            sub="Track value is off, so this agent's work earns no value."
          />
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <StatTile label="Net value" value={formatAud(figures.net, { whole: true })} />
          <StatTile
            label="Efficiency"
            value={formatAud(figures.efficiency, { whole: true })}
            sub={`${formatHours(figures.efficiencyMinutes)} saved`}
          />
          <StatTile label="Revenue" value={formatAud(figures.revenue, { whole: true })} />
          {cost}
        </div>
      )}
      <p className="mt-2 text-sm text-muted-foreground">
        {figures.events === 0
          ? "No events in this period."
          : `${figures.succeeded} of ${figures.events} ${figures.events === 1 ? "event" : "events"} succeeded.`}
      </p>
    </div>
  );
}
