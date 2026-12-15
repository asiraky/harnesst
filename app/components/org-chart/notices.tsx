/** What the org chart page says around the chart: the first step, and what is missing from it. */
import { Network } from "lucide-react";
import { useId, useState } from "react";
import { Link } from "react-router";

import { Button } from "~/components/ui/button";
import type { UnplacedAgent } from "~/value/org-chart-page.server";

import { EditForm, PersonFields, useChartEdit } from "./forms";

const NAMES_SHOWN = 5;

export function UnplacedBanner({ unplaced }: { unplaced: UnplacedAgent[] }) {
  const [all, setAll] = useState(false);
  const listId = useId();
  if (unplaced.length === 0) return null;
  const many = unplaced.length > NAMES_SHOWN;
  const shown = all ? unplaced : unplaced.slice(0, NAMES_SHOWN);
  return (
    <section
      aria-label="Agents not on the chart yet"
      className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border bg-card px-3 py-2 text-sm"
    >
      <p className="font-medium">
        {unplaced.length === 1
          ? "1 agent isn't on the chart yet"
          : `${unplaced.length} agents aren't on the chart yet`}
      </p>
      <ul
        id={listId}
        className="flex max-h-32 min-w-0 flex-wrap gap-x-3 overflow-y-auto text-muted-foreground"
      >
        {shown.map((agent) => (
          <li key={agent.id} className="max-w-full truncate" title={agent.from}>
            <Link
              to={`/org-chart/agents/${agent.id}`}
              className="underline-offset-4 hover:text-foreground hover:underline max-md:inline-block max-md:py-3"
            >
              {agent.name}
            </Link>
          </li>
        ))}
      </ul>
      {many && (
        <Button
          variant="ghost"
          size="sm"
          className="max-md:min-h-11"
          aria-expanded={all}
          aria-controls={listId}
          onClick={() => setAll(!all)}
        >
          {all ? "Show fewer" : `Show ${unplaced.length - NAMES_SHOWN} more`}
        </Button>
      )}
    </section>
  );
}

export function TimezoneNote() {
  return (
    <p className="text-xs text-muted-foreground">
      Dates use UTC until a timezone is set for this workspace in{" "}
      <Link to="/settings" className="underline underline-offset-4 hover:text-foreground">
        Settings
      </Link>
      .
    </p>
  );
}

export function FirstPerson({ unplaced }: { unplaced: number }) {
  return (
    <div className="m-auto w-full max-w-sm px-4 py-8">
      <div className="mb-5">
        <Network className="mb-3 size-5 text-muted-foreground" aria-hidden />
        <h2 className="text-base font-semibold tracking-tight">Start with the person at the top</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Add the person everyone reports to, normally the CEO. After that you can add people and
          agents under them
          {unplaced > 0 &&
            `, including the ${unplaced === 1 ? "agent" : `${unplaced} agents`} already in this workspace`}
          .
        </p>
      </div>
      <EditForm
        fetcher={useChartEdit()}
        intent="add-person"
        values={{ parentId: "" }}
        submitLabel="Add to the chart"
      >
        <PersonFields titleExample="Chief executive" />
      </EditForm>
    </div>
  );
}
