/**
 * An external agent's connection (issue #435 §7): its API key, how often it should be heard from,
 * its details, and deleting it. A harnesst agent has none of this, so the page is a 404 for one.
 *
 * A new key travels once, in the response to the action that made it. It is never stored, logged,
 * audited or put in a URL.
 */
import { useState } from "react";
import {
  data,
  redirect,
  useFetcher,
  type ActionFunctionArgs,
  type LoaderFunctionArgs,
} from "react-router";

import { getSessionAuth, sessionLoader } from "~/auth/session.server";
import { ConfirmDialog } from "~/components/confirm-dialog";
import { Panel } from "~/components/usage";
import { Alert, AlertDescription, AlertTitle } from "~/components/ui/alert";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { Facts } from "~/components/value/layout";
import { OneTimeKey } from "~/components/value/one-time-key";
import { SELECT_CLASS } from "~/components/value/select-class";
import { SendRequestExample } from "~/components/value/send-request";
import { recordAudit } from "~/managed/audit.server";
import { MAX_DETAIL } from "~/value/chart";
import { parseExternalAgentDetails } from "~/value/external-form";
import {
  deleteExternalAgent,
  getExternalAgentKey,
  revokeExternalAgentKey,
  rotateExternalAgentKey,
  updateExternalAgent,
} from "~/value/external.server";
import { formatDateTime } from "~/value/format";
import { requireWorkspaceAgent, sendRequest } from "~/value/settings-page.server";
import { getValueSettings } from "~/value/settings.server";
import { getWorkspaceTimezone } from "~/value/timezone.server";
import { CADENCE_LABEL, EXPECTED_CADENCES } from "~/value/types";
import { requireWorkspaceMember } from "~/value/viewer.server";
import type { Route } from "./+types/org-chart.agents.$agentId.connection";

async function requireExternalAgent(orgId: string, agentId: string) {
  const agent = await requireWorkspaceAgent(orgId, agentId);
  if (!agent.external) throw data("Not found", { status: 404 });
  return { id: agent.id, name: agent.name, ...agent.external };
}

export const loader = (args: LoaderFunctionArgs) =>
  sessionLoader(
    args,
    async ({ auth }) => {
      const { orgId } = await requireWorkspaceMember(auth, args.request);
      const agent = await requireExternalAgent(orgId, args.params.agentId ?? "");
      const [keyInfo, settings, { timeZone }] = await Promise.all([
        getExternalAgentKey(agent.id),
        getValueSettings(agent.id),
        getWorkspaceTimezone(orgId),
      ]);
      return {
        agent,
        keyInfo,
        eventName: settings?.eventName ?? null,
        timeZone,
        request: sendRequest(args.request, timeZone),
      };
    },
    { ensureSignedIn: true },
  );

type ConnectionResult = { ok: true; apiKey?: string } | { ok: false; error: string };

export async function action(args: ActionFunctionArgs): Promise<ConnectionResult> {
  const auth = await getSessionAuth(args);
  if (!auth.user) throw redirect("/login");
  const { orgId, userId } = await requireWorkspaceMember(auth, args.request);
  const agent = await requireExternalAgent(orgId, args.params.agentId ?? "");
  const form = await args.request.formData();
  const audit = (action: string, meta: Record<string, unknown> = {}) =>
    recordAudit({
      orgId,
      actorUserId: userId,
      action,
      target: agent.id,
      meta: { agent: agent.name, ...meta },
    });

  switch (form.get("intent")) {
    case "rotate-key": {
      const apiKey = await rotateExternalAgentKey(agent.id);
      await audit("external_agent_key_rotated");
      return { ok: true, apiKey };
    }
    case "revoke-key":
      await revokeExternalAgentKey(agent.id);
      await audit("external_agent_key_revoked");
      return { ok: true };
    case "update": {
      const parsed = parseExternalAgentDetails(form);
      if (!parsed.ok) return parsed;
      await updateExternalAgent(agent.id, parsed.details);
      await audit("external_agent_updated", { ...parsed.details });
      return { ok: true };
    }
    case "delete":
      await deleteExternalAgent(agent.id);
      await audit("external_agent_deleted");
      throw redirect("/org-chart");
    default:
      return { ok: false, error: "Unknown action." };
  }
}

type LoaderData = Route.ComponentProps["loaderData"];

// Keyed so that a key issued for one agent can't still be on screen for the next.
export default function AgentConnection({ loaderData }: Route.ComponentProps) {
  return <Connection key={loaderData.agent.id} {...loaderData} />;
}

function Connection({ agent, keyInfo, eventName, timeZone, request }: LoaderData) {
  const fetcher = useFetcher<ConnectionResult>();
  const result = fetcher.data;
  const apiKey = result?.ok ? result.apiKey : undefined;
  const busy = fetcher.state !== "idle";
  const pending = fetcher.formData?.get("intent");
  const active = keyInfo !== null && keyInfo.revokedAt === null;
  const submit = (intent: "rotate-key" | "revoke-key") =>
    fetcher.submit({ intent }, { method: "post" });
  return (
    <>
      <Panel title="API key" className="mt-0">
        <div className="space-y-4">
          <Facts
            items={[
              {
                label: "Status",
                value: active ? (
                  <Badge variant="success">Active</Badge>
                ) : (
                  <Badge variant="destructive">{keyInfo ? "Revoked" : "No key"}</Badge>
                ),
              },
              ...(keyInfo
                ? [
                    { label: "Created", value: formatDateTime(keyInfo.createdAt, timeZone) },
                    {
                      label: "Last used",
                      value: keyInfo.lastUsedAt
                        ? formatDateTime(keyInfo.lastUsedAt, timeZone)
                        : "Never",
                    },
                  ]
                : []),
              ...(keyInfo?.revokedAt
                ? [{ label: "Revoked", value: formatDateTime(keyInfo.revokedAt, timeZone) }]
                : []),
            ]}
          />
          {apiKey && <OneTimeKey apiKey={apiKey} />}
          <div className="flex flex-wrap gap-2">
            {active ? (
              <>
                <ConfirmDialog
                  trigger={
                    <Button variant="outline" disabled={busy} className="max-sm:min-h-11">
                      {pending === "rotate-key" ? "Rotating…" : "Rotate key"}
                    </Button>
                  }
                  title="Rotate this key?"
                  description={`The current key stops working at once. ${agent.name} can't send events until you put the new key into ${agent.software}.`}
                  confirmLabel="Rotate key"
                  onConfirm={() => submit("rotate-key")}
                />
                <ConfirmDialog
                  trigger={
                    <Button variant="outline" disabled={busy} className="max-sm:min-h-11">
                      {pending === "revoke-key" ? "Revoking…" : "Revoke key"}
                    </Button>
                  }
                  title="Revoke this key?"
                  description={`The key stops working at once and ${agent.name} can't send events until you issue a new one. Events it has already sent stay.`}
                  confirmLabel="Revoke key"
                  onConfirm={() => submit("revoke-key")}
                />
              </>
            ) : (
              <Button
                disabled={busy}
                className="max-sm:min-h-11"
                onClick={() => submit("rotate-key")}
              >
                {busy ? "Issuing…" : "Issue a new key"}
              </Button>
            )}
          </div>
        </div>
      </Panel>
      <Panel title="The request to send">
        <SendRequestExample
          source="external"
          eventName={eventName}
          request={request}
          apiKey={apiKey}
        />
      </Panel>
      <DetailsPanel agent={agent} />
      <DeletePanel name={agent.name} />
    </>
  );
}

function DetailsPanel({ agent }: { agent: LoaderData["agent"] }) {
  const fetcher = useFetcher<ConnectionResult>();
  const [touched, setTouched] = useState(false);
  const saving = fetcher.state !== "idle";
  const result = saving || touched ? undefined : fetcher.data;
  return (
    <Panel title="Agent details">
      <fetcher.Form
        method="post"
        className="max-w-2xl space-y-5"
        onChange={() => setTouched(true)}
        onSubmit={() => setTouched(false)}
      >
        <input type="hidden" name="intent" value="update" />
        <div className="grid gap-5 sm:grid-cols-2">
          <DetailField name="name" label="Name" value={agent.name} required />
          <DetailField name="software" label="Software it runs in" value={agent.software} required />
          <DetailField name="role" label="Role" value={agent.role ?? ""} />
          <div className="space-y-1.5">
            <Label htmlFor="cadence">Expected cadence</Label>
            <select
              id="cadence"
              name="cadence"
              defaultValue={agent.cadence}
              aria-describedby="cadence-hint"
              className={SELECT_CLASS}
            >
              {EXPECTED_CADENCES.map((cadence) => (
                <option key={cadence} value={cadence}>
                  {CADENCE_LABEL[cadence]}
                </option>
              ))}
            </select>
          </div>
        </div>
        <p id="cadence-hint" className="text-sm text-muted-foreground">
          harnesst can&apos;t see inside the other software, so it goes by events. The agent shows
          as Overdue once a whole day passes without one (Daily), a whole weekday (Weekdays) or more
          than seven days (Weekly). With No schedule it never does.
        </p>
        {result && !result.ok && (
          <Alert variant="destructive">
            <AlertTitle>Details not saved</AlertTitle>
            <AlertDescription>{result.error}</AlertDescription>
          </Alert>
        )}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <Button type="submit" disabled={saving} className="max-sm:min-h-11">
            {saving ? "Saving…" : "Save"}
          </Button>
          <p role="status" className="text-sm text-muted-foreground">
            {result?.ok ? "Saved." : ""}
          </p>
        </div>
      </fetcher.Form>
    </Panel>
  );
}

function DetailField({
  name,
  label,
  value,
  required,
}: {
  name: string;
  label: string;
  value: string;
  required?: boolean;
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={name}>{label}</Label>
      <Input
        id={name}
        name={name}
        defaultValue={value}
        required={required}
        maxLength={MAX_DETAIL}
        autoComplete="off"
        className="max-sm:h-11"
      />
    </div>
  );
}

function DeletePanel({ name }: { name: string }) {
  const fetcher = useFetcher();
  const deleting = fetcher.state !== "idle";
  return (
    <Panel title="Delete agent">
      <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
        <p className="max-w-prose text-muted-foreground">
          Its key stops working, and all its events and figures are deleted everywhere, past periods
          included. To keep its history, remove it from the org chart instead.
        </p>
        <ConfirmDialog
          trigger={
            <Button variant="destructive" disabled={deleting} className="max-sm:min-h-11">
              {deleting ? "Deleting…" : "Delete agent"}
            </Button>
          }
          title={`Delete ${name}?`}
          description="Its key stops working at once. All its events and figures are deleted everywhere, past periods and its managers' totals included. This can't be undone."
          confirmLabel="Delete agent"
          onConfirm={() => fetcher.submit({ intent: "delete" }, { method: "post" })}
        />
      </div>
    </Panel>
  );
}
