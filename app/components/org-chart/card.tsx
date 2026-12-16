/** One person or agent on the org chart: the canvas card, the phone row, and their shared parts. */
import {
  Bot,
  ChevronDown,
  ChevronUp,
  MoreHorizontal,
  Pencil,
  Plus,
  Trash2,
  UserRound,
} from "lucide-react";
import { Link } from "react-router";

import { Button } from "~/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "~/components/ui/dropdown-menu";
import { ExternalTag, HealthBadge, LastRunText } from "~/components/value/badges";
import { cn } from "~/lib/utils";
import { formatAud, formatTokenCost } from "~/value/format";
import type { ChartCard } from "~/value/org-chart-page.server";

export type CardAction = "add" | "edit" | "move" | "remove";

export interface ChartActions {
  timeZone: string;
  onAction: (action: CardAction, card: ChartCard) => void;
  onToggle: (nodeId: string) => void;
}

const agentCountText = (count: number) =>
  count === 0 ? "No agents" : count === 1 ? "1 agent" : `${count} agents`;

/** An agent always has a dashboard; a person only once an agent has reported through them. */
function dashboardHref(card: ChartCard): string | null {
  if (card.kind === "agent") return `/org-chart/agents/${card.agentId}`;
  return card.hasDashboard ? `/org-chart/people/${card.id}` : null;
}

function Mark({ card }: { card: ChartCard }) {
  return card.kind === "person" ? (
    <span
      aria-hidden
      className="flex size-9 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-medium text-primary"
    >
      {card.initials}
    </span>
  ) : (
    <span
      aria-hidden
      className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground"
    >
      <Bot className="size-4" />
    </span>
  );
}

/** The link's hit area is the whole card; the menu and toggle sit above it, not inside it. */
function NameAndRole({ card }: { card: ChartCard }) {
  const href = dashboardHref(card);
  const role = card.kind === "person" ? card.title : card.role;
  return (
    <div className="min-w-0 flex-1">
      {href ? (
        <Link
          to={href}
          title={card.name}
          draggable={false}
          className="block truncate text-sm leading-5 font-medium outline-none after:absolute after:inset-0 after:rounded-xl focus-visible:after:ring-3 focus-visible:after:ring-ring/50"
        >
          {card.name}
        </Link>
      ) : (
        <div className="truncate text-sm leading-5 font-medium" title={card.name}>
          {card.name}
        </div>
      )}
      <div className="flex h-5 items-center gap-1.5">
        {role && (
          <span className="truncate text-xs text-muted-foreground" title={role}>
            {role}
          </span>
        )}
        {card.kind === "agent" && card.source === "external" && <ExternalTag />}
      </div>
    </div>
  );
}

function Status({ card, timeZone }: { card: ChartCard; timeZone: string }) {
  if (card.kind === "person") {
    return <span className="text-muted-foreground">{agentCountText(card.agentCount)}</span>;
  }
  return (
    <>
      <LastRunText lastRun={card.lastRun} timeZone={timeZone} />
      {card.health && <HealthBadge health={card.health} />}
    </>
  );
}

function Money({ card }: { card: ChartCard }) {
  const costOnly = card.kind === "agent" && card.costOnly;
  const { net, tokenCost } = card.figures;
  return (
    <>
      <span className="text-muted-foreground">{costOnly ? "Token cost" : "Net value"}</span>
      <span
        className={cn(
          "truncate font-medium tabular-nums",
          costOnly && tokenCost === null && "font-normal text-muted-foreground",
          !costOnly && net < 0 && "text-destructive",
        )}
      >
        {costOnly ? formatTokenCost(tokenCost, { whole: true }) : formatAud(net, { whole: true })}
      </span>
    </>
  );
}

function CardMenu({
  card,
  onAction,
  className,
}: {
  card: ChartCard;
  onAction: ChartActions["onAction"];
  className?: string;
}) {
  const item = "max-md:min-h-11";
  const person = card.kind === "person";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={`Edit ${card.name}`}
          data-card-menu={card.id}
          className={cn("relative z-10 text-muted-foreground", className)}
        >
          <MoreHorizontal aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-44">
        {person && (
          <DropdownMenuItem className={item} onSelect={() => onAction("add", card)}>
            <Plus aria-hidden />
            Add a report
          </DropdownMenuItem>
        )}
        <DropdownMenuItem className={item} onSelect={() => onAction("edit", card)}>
          <Pencil aria-hidden />
          {person ? "Edit details" : "Edit role"}
        </DropdownMenuItem>
        {card.parentId && (
          <DropdownMenuItem className={item} onSelect={() => onAction("move", card)}>
            <UserRound aria-hidden />
            Change manager
          </DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          variant="destructive"
          className={item}
          onSelect={() => onAction("remove", card)}
        >
          <Trash2 aria-hidden />
          {person ? "Remove" : "Remove from chart"}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function Toggle({
  card,
  hidden,
  onToggle,
  className,
}: {
  card: ChartCard;
  hidden: number;
  onToggle: ChartActions["onToggle"];
  className?: string;
}) {
  const Icon = hidden > 0 ? ChevronDown : ChevronUp;
  return (
    <button
      type="button"
      aria-expanded={hidden === 0}
      aria-label={
        hidden > 0 ? `Show ${hidden} hidden under ${card.name}` : `Hide reports of ${card.name}`
      }
      onClick={() => onToggle(card.id)}
      className={cn(
        "z-10 inline-flex items-center justify-center gap-0.5 text-xs font-medium text-muted-foreground tabular-nums transition-colors outline-none hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50",
        className,
      )}
    >
      {hidden > 0 && <span>{hidden}</span>}
      <Icon className="size-3.5" aria-hidden />
    </button>
  );
}

interface CardProps extends ChartActions {
  card: ChartCard;
  /** Set when there are reports to show or hide; the number is how many are hidden now. */
  hidden: number | null;
}

const surface =
  "relative rounded-xl bg-card text-card-foreground ring-1 ring-foreground/10 transition-shadow has-[a:hover]:ring-foreground/25";

/** Fills the fixed-size box the layout gave it. */
export function CanvasCard({ card, hidden, timeZone, onAction, onToggle }: CardProps) {
  return (
    <>
      <div className={cn(surface, "flex h-full flex-col justify-between p-3 text-xs shadow-xs")}>
        <div className="flex items-start gap-2.5">
          <Mark card={card} />
          <NameAndRole card={card} />
          <CardMenu card={card} onAction={onAction} className="-mt-1 -mr-1" />
        </div>
        <div className="border-t pt-2">
          <div className="flex h-5 items-center justify-between gap-2">
            <Status card={card} timeZone={timeZone} />
          </div>
          <div className="flex h-5 items-center justify-between gap-2">
            <Money card={card} />
          </div>
        </div>
      </div>
      {hidden !== null && (
        <Toggle
          card={card}
          hidden={hidden}
          onToggle={onToggle}
          className="absolute top-full left-1/2 h-6 min-w-6 -translate-x-1/2 -translate-y-1/2 rounded-full border bg-card px-1.5"
        />
      )}
    </>
  );
}

export function ListCard({ card, hidden, timeZone, onAction, onToggle }: CardProps) {
  return (
    <div className={cn(surface, "flex flex-col gap-1 py-1.5 pr-1 pl-2.5 text-xs")}>
      <div className="flex items-center gap-2.5">
        <Mark card={card} />
        <NameAndRole card={card} />
        <div className="flex shrink-0">
          {hidden !== null && (
            <Toggle
              card={card}
              hidden={hidden}
              onToggle={onToggle}
              className="relative size-11 rounded-lg"
            />
          )}
          <CardMenu card={card} onAction={onAction} className="size-11" />
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 pr-2 pb-1">
        <div className="flex items-center gap-2">
          <Status card={card} timeZone={timeZone} />
        </div>
        <div className="flex items-center gap-1.5">
          <Money card={card} />
        </div>
      </div>
    </div>
  );
}
