/** The org chart's edit dialogs. Each is mounted while open and works on the card as it was then. */
import { Bot, Plug, UserRound, type LucideIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { Link, useFetcher } from "react-router";
import { toast } from "sonner";

import { ConfirmDialog } from "~/components/confirm-dialog";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "~/components/ui/dialog";
import { OneTimeKey } from "~/components/value/one-time-key";
import { ChartRuleError, planRemoval, type TreeNode } from "~/value/chart";
import type {
  AgentCard,
  ChartCard,
  PersonCard,
  UnplacedAgent,
} from "~/value/org-chart-page.server";

import {
  EditForm,
  Field,
  PersonFields,
  PickList,
  useChartEdit,
  type ChartActionResult,
} from "./forms";
import { managerChoices } from "./tree";

function EditDialog({
  title,
  description,
  onClose,
  holdOpen = false,
  children,
}: {
  title: string;
  description?: ReactNode;
  onClose: () => void;
  /** Ignore clicks outside, for something that can't be shown twice. */
  holdOpen?: boolean;
  children: ReactNode;
}) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="sm:max-w-md"
        onInteractOutside={(event) => holdOpen && event.preventDefault()}
        {...(description ? {} : { "aria-describedby": undefined })}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>
        {children}
      </DialogContent>
    </Dialog>
  );
}

type ReportKind = "person" | "agent" | "external";

const REPORT_KINDS: { kind: ReportKind; icon: LucideIcon; label: string; detail: string }[] = [
  { kind: "person", icon: UserRound, label: "A person", detail: "Name and title. They don't need an account." },
  { kind: "agent", icon: Bot, label: "An agent", detail: "One from this workspace that isn't on the chart yet." },
  { kind: "external", icon: Plug, label: "Connect an external agent", detail: "One that runs in other software, such as your CRM." },
];

export function AddReportDialog({
  manager,
  unplaced,
  onClose,
}: {
  manager: PersonCard;
  unplaced: UnplacedAgent[];
  onClose: () => void;
}) {
  const [kind, setKind] = useState<ReportKind | null>(null);
  // Held here rather than in its form: the key lives in its answer until the dialog closes.
  const connect = useFetcher<ChartActionResult>();
  const connected = connect.data && "key" in connect.data ? connect.data : null;
  const back = () => setKind(null);

  if (connected) {
    return (
      <EditDialog
        title="External agent connected"
        description="It sends its results to harnesst with this API key."
        onClose={onClose}
        holdOpen
      >
        <OneTimeKey apiKey={connected.key} />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Link
            to={`/org-chart/agents/${connected.agentId}/connection`}
            className="inline-flex items-center text-sm underline underline-offset-4 max-md:min-h-11"
          >
            See the request to send
          </Link>
          <Button className="max-md:min-h-11" onClick={onClose}>
            Done
          </Button>
        </div>
      </EditDialog>
    );
  }

  const connecting = connect.state !== "idle";
  return (
    <EditDialog
      title={kind === "external" ? "Connect an external agent" : `Add a report to ${manager.name}`}
      description={
        kind === "external"
          ? `For an agent that runs in other software. It will report to ${manager.name}.`
          : undefined
      }
      // Closing mid-request would throw away the key it is about to answer with.
      onClose={() => !connecting && onClose()}
    >
      {kind === null && (
        <div className="grid gap-2">
          {REPORT_KINDS.map(({ kind, icon: Icon, label, detail }) => (
            <button
              key={kind}
              type="button"
              onClick={() => setKind(kind)}
              className="flex items-center gap-3 rounded-lg border p-3 text-left transition-colors outline-none hover:bg-muted/50 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              <span>
                <span className="block font-medium">{label}</span>
                <span className="block text-xs text-muted-foreground">{detail}</span>
              </span>
            </button>
          ))}
        </div>
      )}
      {kind === "person" && <AddPerson managerId={manager.id} onBack={back} onDone={onClose} />}
      {kind === "agent" && (
        <PlaceAgent managerId={manager.id} unplaced={unplaced} onBack={back} onDone={onClose} />
      )}
      {kind === "external" && (
        <EditForm
          fetcher={connect}
          intent="connect-external"
          values={{ parentId: manager.id }}
          submitLabel="Connect"
          onBack={back}
        >
          <Field label="Name" name="name" required autoFocus placeholder="Lead scoring agent" />
          <Field label="Software it runs in" name="software" required placeholder="HubSpot" />
          <Field label="Role (optional)" name="role" placeholder="Scores new leads" />
        </EditForm>
      )}
    </EditDialog>
  );
}

function AddPerson({
  managerId,
  onBack,
  onDone,
}: {
  managerId: string;
  onBack: () => void;
  onDone: () => void;
}) {
  return (
    <EditForm
      fetcher={useChartEdit(onDone)}
      intent="add-person"
      values={{ parentId: managerId }}
      submitLabel="Add person"
      onBack={onBack}
    >
      <PersonFields autoFocus />
    </EditForm>
  );
}

function PlaceAgent({
  managerId,
  unplaced,
  onBack,
  onDone,
}: {
  managerId: string;
  unplaced: UnplacedAgent[];
  onBack: () => void;
  onDone: () => void;
}) {
  const fetcher = useChartEdit(onDone);
  const [agentId, setAgentId] = useState<string | null>(null);
  const agent = unplaced.find((a) => a.id === agentId);
  if (unplaced.length === 0) {
    return (
      <div className="grid gap-4">
        <p className="text-muted-foreground">
          There are no agents left to add. Agents you build in this workspace show up here until
          they are on the chart.
        </p>
        <Button variant="ghost" className="justify-self-start max-md:min-h-11" onClick={onBack}>
          Back
        </Button>
      </div>
    );
  }
  return (
    <EditForm
      fetcher={fetcher}
      intent="place-agent"
      values={{ parentId: managerId, source: agent?.source ?? "", agentId: agent?.id ?? "" }}
      submitLabel="Add agent"
      canSubmit={!!agent}
      onBack={onBack}
    >
      <PickList
        legend="Agent"
        choices={unplaced.map((a) => ({
          value: a.id,
          label: a.name,
          detail: a.source === "external" ? `External, runs in ${a.from}` : `Repository ${a.from}`,
        }))}
        value={agentId}
        onChange={setAgentId}
      />
      {/* An external agent already has its role. */}
      {agent?.source !== "external" && (
        <Field label="Role (optional)" name="role" placeholder="Checks listings every morning" />
      )}
    </EditForm>
  );
}

export function EditPersonDialog({ person, onClose }: { person: PersonCard; onClose: () => void }) {
  return (
    <EditDialog title={`Edit ${person.name}`} onClose={onClose}>
      <EditForm
        fetcher={useChartEdit(onClose)}
        intent="update-person"
        values={{ nodeId: person.id }}
        submitLabel="Save"
      >
        <PersonFields person={person} />
      </EditForm>
    </EditDialog>
  );
}

export function EditRoleDialog({ agent, onClose }: { agent: AgentCard; onClose: () => void }) {
  return (
    <EditDialog title={`Edit the role of ${agent.name}`} onClose={onClose}>
      <EditForm
        fetcher={useChartEdit(onClose)}
        intent="update-agent-role"
        values={{ nodeId: agent.id }}
        submitLabel="Save"
      >
        <Field
          label="Role"
          name="role"
          defaultValue={agent.role ?? ""}
          hint="What it does, in a few words. Leave blank for none."
        />
      </EditForm>
    </EditDialog>
  );
}

export function ChangeManagerDialog({
  card,
  root,
  onClose,
}: {
  card: ChartCard;
  root: TreeNode<ChartCard> | null;
  onClose: () => void;
}) {
  const fetcher = useChartEdit(onClose);
  const [parentId, setParentId] = useState<string | null>(null);
  const choices = managerChoices(root, card.id).map((person) => ({
    value: person.id,
    label: person.name,
    detail: person.kind === "person" ? person.title : null,
  }));
  return (
    <EditDialog
      title={`Change who ${card.name} reports to`}
      description={
        card.kind === "person"
          ? "Everyone under them moves too. Past figures stay with the managers they had at the time."
          : "Past figures stay with the managers it had at the time."
      }
      onClose={onClose}
    >
      {choices.length === 0 ? (
        <p className="text-muted-foreground">There is nobody else on the chart to report to.</p>
      ) : (
        <EditForm
          fetcher={fetcher}
          intent="move"
          values={{ nodeId: card.id, parentId: parentId ?? "" }}
          submitLabel="Change manager"
          canSubmit={choices.some((c) => c.value === parentId)}
        >
          <PickList legend="New manager" choices={choices} value={parentId} onChange={setParentId} />
        </EditForm>
      )}
    </EditDialog>
  );
}

/** What taking a card off the chart does, or why the chart's rules won't allow it. */
function describeRemoval(
  card: ChartCard,
  cards: ReadonlyMap<string, ChartCard>,
): { blocked: string } | { description: string } {
  if (card.kind === "agent") {
    return {
      description: `${card.name} comes off the chart. The agent itself isn't deleted, and its past figures are kept.`,
    };
  }
  try {
    const { reports, newParentId } = planRemoval(cards, card.id);
    const kept = "Past figures are kept.";
    if (reports.length === 0) return { description: `They have no reports. ${kept}` };
    const manager = newParentId && cards.get(newParentId)?.name;
    const only = reports.length === 1 ? cards.get(reports[0])?.name : null;
    const who = only ? `${only} moves` : `Their ${reports.length} reports move`;
    return {
      description: `${who} ${manager ? `up to ${manager}` : "to the top of the chart"}. ${kept}`,
    };
  } catch (error) {
    if (error instanceof ChartRuleError) return { blocked: error.message };
    throw error;
  }
}

export function RemoveDialog({
  card,
  cards,
  onConfirm,
  onClose,
}: {
  card: ChartCard;
  cards: ReadonlyMap<string, ChartCard>;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const removal = describeRemoval(card, cards);
  if ("blocked" in removal) {
    return (
      <EditDialog title={`${card.name} can't be removed yet`} description={removal.blocked} onClose={onClose}>
        <Button className="justify-self-end max-md:min-h-11" onClick={onClose}>
          Close
        </Button>
      </EditDialog>
    );
  }
  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={`Remove ${card.name} from the chart?`}
      description={removal.description}
      confirmLabel="Remove"
      onConfirm={onConfirm}
    />
  );
}

/** Submits a removal from the page, because its dialog is gone by the time the answer arrives. */
export function useRemoveCard() {
  const fetcher = useFetcher<ChartActionResult>();
  const error = fetcher.data && "error" in fetcher.data ? fetcher.data : null;
  useEffect(() => {
    if (error) toast.error(error.error);
  }, [error]);
  return (nodeId: string) => {
    void fetcher.submit({ intent: "remove", nodeId }, { method: "post" });
  };
}
