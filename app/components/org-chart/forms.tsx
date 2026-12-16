/** The pieces every org chart edit is made of: one form, the person's fields, and a pick list. */
import { Search } from "lucide-react";
import { useEffect, useId, useState, type ReactNode } from "react";
import { useFetcher, type FetcherWithComponents } from "react-router";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { cn } from "~/lib/utils";
import { initialsFor, MAX_DETAIL, MAX_INITIALS } from "~/value/chart";

/** What the org chart route's action answers with. */
export type ChartActionResult =
  | { error: string }
  | { ok: true }
  /** Connecting an external agent: the only time its key can be read. */
  | { ok: true; agentId: string; key: string };

/** 44px to touch on a phone, the normal size above it. */
const TOUCH = "max-md:min-h-11";
const SEARCH_FROM = 8;

/** A fetcher for one edit; `onDone` runs once it has saved and the chart has caught up. */
export function useChartEdit(onDone?: () => void) {
  const fetcher = useFetcher<ChartActionResult>();
  const saved = fetcher.state === "idle" && !!fetcher.data && "ok" in fetcher.data;
  useEffect(() => {
    if (saved) onDone?.();
  }, [saved, onDone]);
  return fetcher;
}

export function EditForm({
  fetcher,
  intent,
  values,
  submitLabel,
  canSubmit = true,
  onBack,
  children,
}: {
  fetcher: FetcherWithComponents<ChartActionResult>;
  intent: string;
  values?: Record<string, string>;
  submitLabel: string;
  canSubmit?: boolean;
  onBack?: () => void;
  children: ReactNode;
}) {
  const busy = fetcher.state !== "idle";
  const error = !busy && fetcher.data && "error" in fetcher.data ? fetcher.data.error : null;
  return (
    <fetcher.Form method="post" className="grid min-w-0 gap-4">
      <input type="hidden" name="intent" value={intent} />
      {Object.entries(values ?? {}).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      {children}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        {onBack && (
          <Button
            type="button"
            variant="ghost"
            className={cn("mr-auto", TOUCH)}
            disabled={busy}
            onClick={onBack}
          >
            Back
          </Button>
        )}
        <Button type="submit" className={TOUCH} disabled={busy || !canSubmit}>
          {busy ? "Saving…" : submitLabel}
        </Button>
      </div>
    </fetcher.Form>
  );
}

export function Field({
  label,
  hint,
  ...input
}: { label: string; hint?: string } & React.ComponentProps<typeof Input>) {
  const id = useId();
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        maxLength={MAX_DETAIL}
        autoComplete="off"
        aria-describedby={hint ? `${id}-hint` : undefined}
        {...input}
        className={cn(TOUCH, input.className)}
      />
      {hint && (
        <p id={`${id}-hint`} className="text-xs text-muted-foreground">
          {hint}
        </p>
      )}
    </div>
  );
}

export function PersonFields({
  person,
  autoFocus,
  titleExample = "Head of Sales",
}: {
  person?: { name: string; title: string | null; initials: string };
  autoFocus?: boolean;
  titleExample?: string;
}) {
  const [name, setName] = useState(person?.name ?? "");
  // Initials that came from the name are left blank, so they follow it if it changes.
  const ownInitials =
    person && person.initials !== initialsFor(person.name) ? person.initials : "";
  return (
    <>
      <Field
        label="Name"
        name="name"
        required
        autoFocus={autoFocus}
        value={name}
        onChange={(event) => setName(event.target.value)}
      />
      <Field
        label="Title (optional)"
        name="title"
        placeholder={titleExample}
        defaultValue={person?.title ?? ""}
      />
      <Field
        label="Initials (optional)"
        name="initials"
        maxLength={MAX_INITIALS}
        className="w-24"
        placeholder={initialsFor(name)}
        defaultValue={ownInitials}
        hint={`Up to ${MAX_INITIALS} characters. Taken from the name if left blank.`}
      />
    </>
  );
}

export interface Choice {
  value: string;
  label: string;
  detail: string | null;
}

/** Pick one from a list that may be long: radio buttons, with a search box once there are many. */
export function PickList({
  legend,
  choices,
  value,
  onChange,
}: {
  legend: string;
  choices: Choice[];
  value: string | null;
  onChange: (value: string) => void;
}) {
  const name = useId();
  const [query, setQuery] = useState("");
  const wanted = query.trim().toLowerCase();
  const shown = wanted
    ? choices.filter((c) => `${c.label} ${c.detail ?? ""}`.toLowerCase().includes(wanted))
    : choices;
  return (
    <fieldset className="grid min-w-0 gap-2">
      <legend className="mb-2 text-sm leading-none font-medium">{legend}</legend>
      {choices.length >= SEARCH_FROM && (
        <div className="relative">
          <Search
            className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden
          />
          <Input
            type="search"
            aria-label="Search"
            placeholder="Search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            // Enter would submit the form with whatever was picked before.
            onKeyDown={(event) => {
              if (event.key === "Enter") event.preventDefault();
            }}
            className={cn("pl-8", TOUCH)}
          />
        </div>
      )}
      <div className="max-h-64 divide-y overflow-y-auto rounded-lg border">
        {shown.map((choice) => (
          <label
            key={choice.value}
            className="flex min-h-11 cursor-pointer items-center gap-3 px-3 py-2 hover:bg-muted/50 has-checked:bg-accent has-checked:text-accent-foreground"
          >
            <input
              type="radio"
              name={name}
              value={choice.value}
              checked={choice.value === value}
              onChange={() => onChange(choice.value)}
              className="size-4 shrink-0 accent-primary"
            />
            <span className="min-w-0">
              <span className="block truncate font-medium">{choice.label}</span>
              {choice.detail && (
                <span className="block truncate text-xs opacity-80">{choice.detail}</span>
              )}
            </span>
          </label>
        ))}
        {shown.length === 0 && (
          <p className="px-3 py-4 text-center text-muted-foreground">Nothing matches.</p>
        )}
      </div>
    </fieldset>
  );
}
