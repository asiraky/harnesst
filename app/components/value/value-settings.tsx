/**
 * The Value settings form (issue #435 §2), shown on the agent's dashboard and in its repo settings.
 * It posts to whichever page it is on; both actions save through `saveValueSettingsForm`.
 */
import { useState, type ReactNode } from "react";
import { useFetcher } from "react-router";

import { Panel } from "~/components/usage";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { SendRequestExample } from "~/components/value/send-request";
import { SELECT_CLASS } from "~/components/value/select-class";
import { netValue, priceEvent } from "~/value/calc";
import { MAX_EVENT_NAME } from "~/value/event-body";
import { ratesApplied } from "~/value/event-view";
import { formatAud, formatDateTime, formatQuantity, formatTokenCost } from "~/value/format";
import { MAX_UNIT, parseValueSettings, type ParsedSettings } from "~/value/settings-form";
import type { PreviewEvent, SaveResult, ValueSettingsPage } from "~/value/settings-page.server";
import { VALUE_BASES, VALUE_BASIS_LABEL, type ValueSettings } from "~/value/types";

const SAMPLE_QUANTITY = 100;

function Field({
  id,
  label,
  hint,
  children,
}: {
  id: string;
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {hint && (
        <p id={`${id}-hint`} className="text-xs text-muted-foreground">
          {hint}
        </p>
      )}
    </div>
  );
}

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-4 border-b py-1.5 last:border-0">
      <dt className={strong ? "font-medium" : "text-muted-foreground"}>{label}</dt>
      <dd className={`tabular-nums ${strong ? "font-semibold" : ""}`}>{value}</dd>
    </div>
  );
}

function Preview({
  settings,
  lastEvent,
  timeZone,
}: {
  settings: ValueSettings;
  lastEvent: PreviewEvent | null;
  timeZone: string;
}) {
  const event = lastEvent ?? {
    status: "succeeded" as const,
    quantity: SAMPLE_QUANTITY,
    revenue: null,
    tokenCost: null,
  };
  const priced = priceEvent(event, settings);
  return (
    <div className="space-y-3 text-sm">
      <p className="text-muted-foreground">
        {lastEvent
          ? `The last event, from ${formatDateTime(lastEvent.occurredAt, timeZone)}, priced with the settings on this page. The event itself keeps the rates it arrived with.`
          : `No events have arrived yet, so this is a sample of ${SAMPLE_QUANTITY}.`}
      </p>
      <dl>
        <Row label="Quantity" value={`${formatQuantity(event.quantity)} ${settings.unit}`} />
        <Row label="Rates" value={ratesApplied({ ...settings, revenue: event.revenue })} />
        {settings.trackValue && (
          <>
            <Row label="Efficiency" value={formatAud(priced.efficiencyValue)} />
            <Row label="Revenue" value={formatAud(priced.revenueValue)} />
          </>
        )}
        <Row
          label="Token cost"
          value={formatTokenCost(event.tokenCost)}
          strong={!settings.trackValue}
        />
        {settings.trackValue && (
          <Row label="Net value" value={formatAud(netValue(priced, event.tokenCost))} strong />
        )}
      </dl>
      {event.status === "failed" && (
        <p className="text-muted-foreground">
          That event failed, so it earns no value. Its token cost still counts.
        </p>
      )}
    </div>
  );
}

export function ValueSettingsPanels({ page }: { page: ValueSettingsPage }) {
  const { agent, settings, lastEvent, timeZone, request } = page;
  const fetcher = useFetcher<SaveResult>();
  const saving = fetcher.state !== "idle";
  const [edited, setEdited] = useState<ParsedSettings>({ ok: true, settings });
  // What the preview shows while a field is half typed: the last settings that made sense.
  const [valid, setValid] = useState(settings);
  const [trackValue, setTrackValue] = useState(settings.trackValue);
  // "Saved" is about the form as it was sent, so the next edit takes it away.
  const [touched, setTouched] = useState(false);

  function recalculate(form: HTMLFormElement) {
    const values = new FormData(form);
    const parsed = parseValueSettings(values);
    setEdited(parsed);
    if (parsed.ok) setValid(parsed.settings);
    setTrackValue(values.get("trackValue") === "on");
    setTouched(true);
  }

  const rateHint = trackValue ? undefined : "Not used while Track value is off.";
  const result = saving || touched ? undefined : fetcher.data;

  return (
    <>
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Panel title="What this agent's work is worth" className="mt-0">
          <fetcher.Form
            method="post"
            className="space-y-5"
            onChange={(e) => recalculate(e.currentTarget)}
            onSubmit={() => setTouched(false)}
          >
            <Field
              id="trackValue"
              label="Track value"
              hint="When off, the agent's token cost still counts, for it and for its managers, but its work earns no value."
            >
              <select
                id="trackValue"
                name="trackValue"
                defaultValue={settings.trackValue ? "on" : "off"}
                aria-describedby="trackValue-hint"
                className={SELECT_CLASS}
              >
                <option value="on">On</option>
                <option value="off">Off (cost only)</option>
              </select>
            </Field>
            <div className="grid gap-5 sm:grid-cols-2">
              <Field
                id="eventName"
                label="Event name"
                hint="A different name doesn't stop an event from counting. It puts a warning on the agent's page."
              >
                <Input
                  id="eventName"
                  name="eventName"
                  defaultValue={settings.eventName ?? ""}
                  placeholder="listings.checked"
                  maxLength={MAX_EVENT_NAME}
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  aria-describedby="eventName-hint"
                  className="max-sm:h-11"
                />
              </Field>
              <Field id="unit" label="Unit" hint="What one of the quantity is, such as property.">
                <Input
                  id="unit"
                  name="unit"
                  defaultValue={settings.unit}
                  maxLength={MAX_UNIT}
                  autoComplete="off"
                  aria-describedby="unit-hint"
                  className="max-sm:h-11"
                />
              </Field>
              <NumberField
                id="minutesPerUnit"
                label="Human minutes per unit"
                value={settings.minutesPerUnit}
                hint={rateHint}
              />
              <NumberField
                id="hourlyCost"
                label="Human hourly cost (AUD)"
                value={settings.hourlyCost}
                hint={rateHint}
              />
              <NumberField
                id="revenuePerUnit"
                label="Revenue per unit (AUD)"
                value={settings.revenuePerUnit}
                hint={rateHint ?? "Used when an event doesn't send its own revenue."}
              />
              <Field
                id="valueBasis"
                label="Value basis"
                hint="Where these rates came from. It doesn't change any figure."
              >
                <select
                  id="valueBasis"
                  name="valueBasis"
                  defaultValue={settings.valueBasis}
                  aria-describedby="valueBasis-hint"
                  className={SELECT_CLASS}
                >
                  {VALUE_BASES.map((basis) => (
                    <option key={basis} value={basis}>
                      {VALUE_BASIS_LABEL[basis]}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
            {result && !result.ok && (
              <Alert variant="destructive">
                <AlertTitle>Settings not saved</AlertTitle>
                <AlertDescription>{result.error}</AlertDescription>
              </Alert>
            )}
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <Button type="submit" disabled={saving} className="max-sm:min-h-11">
                {saving ? "Saving…" : "Save"}
              </Button>
              <p role="status" className="text-sm text-muted-foreground">
                {result?.ok
                  ? "Saved. Events that arrive from now on use these settings."
                  : "Saving affects only events that arrive from then on."}
              </p>
            </div>
          </fetcher.Form>
        </Panel>
        <Panel title={lastEvent ? "Preview on the last event" : "Preview on a sample"} className="mt-0">
          <Preview settings={valid} lastEvent={lastEvent} timeZone={timeZone} />
          {!edited.ok && (
            <p role="status" className="mt-3 text-sm text-destructive">
              {edited.error}
            </p>
          )}
        </Panel>
      </div>
      <Panel title="The request this agent sends">
        <SendRequestExample
          source={agent.source}
          eventName={valid.eventName}
          request={request}
        />
      </Panel>
    </>
  );
}

function NumberField({
  id,
  label,
  value,
  hint,
}: {
  id: string;
  label: string;
  value: number;
  hint?: string;
}) {
  return (
    <Field id={id} label={label} hint={hint}>
      <Input
        id={id}
        name={id}
        type="number"
        inputMode="decimal"
        min={0}
        step="any"
        defaultValue={value}
        aria-describedby={hint ? `${id}-hint` : undefined}
        className="max-sm:h-11"
      />
    </Field>
  );
}
