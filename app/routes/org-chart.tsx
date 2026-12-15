/**
 * The workspace's org chart (issue #435 §4): where each agent sits, and what it delivered this
 * month. Every member may see and edit it. It is display only and grants nothing.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { redirect, type ActionFunctionArgs, type LoaderFunctionArgs } from "react-router";

import { getSessionAuth, sessionLoader } from "~/auth/session.server";
import { ChartCanvas } from "~/components/org-chart/canvas";
import type { CardAction } from "~/components/org-chart/card";
import {
  AddReportDialog,
  ChangeManagerDialog,
  EditPersonDialog,
  EditRoleDialog,
  RemoveDialog,
  useRemoveCard,
} from "~/components/org-chart/dialogs";
import type { ChartActionResult } from "~/components/org-chart/forms";
import { ChartList } from "~/components/org-chart/list";
import { FirstPerson, TimezoneNote, UnplacedBanner } from "~/components/org-chart/notices";
import { AppShell, PageHeader } from "~/components/shell";
import { noindexMeta } from "~/lib/seo";
import { recordAudit } from "~/managed/audit.server";
import { getWorkspaceAgent } from "~/value/agents.server";
import { buildTree, ChartRuleError, initialsFor } from "~/value/chart";
import {
  addPerson,
  listChartNodes,
  moveNode,
  placeAgent,
  removeNode,
  updateAgentRole,
  updatePerson,
  type PersonInput,
} from "~/value/chart.server";
import { MAX_DETAIL, parseExternalAgent } from "~/value/external-form";
import { connectExternalAgent, updateExternalAgent } from "~/value/external.server";
import { loadOrgChartPage, type ChartCard } from "~/value/org-chart-page.server";
import { requireWorkspaceMember, type WorkspaceMember } from "~/value/viewer.server";
import type { Route } from "./+types/org-chart";

export const loader = (args: LoaderFunctionArgs) =>
  sessionLoader(
    args,
    async ({ auth }) => {
      const { orgId } = await requireWorkspaceMember(auth, args.request);
      return loadOrgChartPage(orgId);
    },
    { ensureSignedIn: true },
  );

const MAX_INITIALS = 4;

/** Something in the form the user can put right. */
class FormError extends Error {}

function optionalText(form: FormData, name: string, label: string): string | null {
  const value = String(form.get(name) ?? "").trim();
  if (value.length > MAX_DETAIL) {
    throw new FormError(`${label} can be at most ${MAX_DETAIL} characters.`);
  }
  return value || null;
}

function requiredText(form: FormData, name: string, label: string): string {
  const value = optionalText(form, name, label);
  if (!value) throw new FormError(`${label} is required.`);
  return value;
}

function parsePerson(form: FormData): PersonInput {
  const name = requiredText(form, "name", "Name");
  const title = optionalText(form, "title", "Title");
  const initials = String(form.get("initials") ?? "").trim();
  if ([...initials].length > MAX_INITIALS) {
    throw new FormError(`Initials can be at most ${MAX_INITIALS} characters.`);
  }
  return { name, title, initials: initials || initialsFor(name) };
}

async function editChart(
  { orgId, userId }: WorkspaceMember,
  form: FormData,
): Promise<ChartActionResult> {
  const id = (name: string) => String(form.get(name) ?? "");
  const audit = (action: string, target: string, meta?: Record<string, unknown>) =>
    recordAudit({ orgId, actorUserId: userId, action, target, meta });

  switch (form.get("intent")) {
    case "add-person": {
      const person = parsePerson(form);
      const parentId = id("parentId") || null;
      const nodeId = await addPerson(orgId, parentId, person);
      await audit("org_chart_person_added", nodeId, { name: person.name, parentId });
      return { ok: true };
    }
    case "place-agent": {
      const source = id("source");
      if (source !== "harnesst" && source !== "external") throw new FormError("Pick an agent.");
      const agent = { source, id: id("agentId") } as const;
      const parentId = id("parentId");
      await placeAgent(orgId, parentId, agent, optionalText(form, "role", "Role"));
      await audit("org_chart_agent_placed", agent.id, { source, parentId });
      return { ok: true };
    }
    case "connect-external": {
      const parsed = parseExternalAgent(form);
      if (!parsed.ok) throw new FormError(parsed.error);
      const input = parsed.details;
      const parentId = id("parentId");
      const agent = await connectExternalAgent(orgId, parentId, input);
      await audit("external_agent_connected", agent.id, {
        name: input.name,
        software: input.software,
        parentId,
      });
      return { ok: true, agentId: agent.id, key: agent.key };
    }
    case "update-person": {
      const person = parsePerson(form);
      await updatePerson(orgId, id("nodeId"), person);
      await audit("org_chart_person_updated", id("nodeId"), { name: person.name });
      return { ok: true };
    }
    case "update-agent-role": {
      const role = optionalText(form, "role", "Role");
      const node = (await listChartNodes(orgId)).find((n) => n.id === id("nodeId"));
      const agent = node?.subjectId ? await getWorkspaceAgent(orgId, node.subjectId) : null;
      if (!node || !agent) throw new ChartRuleError("That agent is no longer on the chart.");
      // An external agent carries its own role; a harnesst agent's is on its chart node.
      if (agent.external) await updateExternalAgent(agent.id, { role });
      else await updateAgentRole(orgId, node.id, role);
      await audit("org_chart_agent_role_changed", agent.id, { role });
      return { ok: true };
    }
    case "move": {
      const parentId = id("parentId");
      await moveNode(orgId, id("nodeId"), parentId);
      await audit("org_chart_manager_changed", id("nodeId"), { parentId });
      return { ok: true };
    }
    case "remove": {
      await removeNode(orgId, id("nodeId"));
      await audit("org_chart_node_removed", id("nodeId"));
      return { ok: true };
    }
    default:
      return { error: "Unknown action." };
  }
}

export async function action(args: ActionFunctionArgs): Promise<ChartActionResult> {
  const auth = await getSessionAuth(args);
  if (!auth.user) throw redirect("/login");
  const member = await requireWorkspaceMember(auth, args.request);
  try {
    return await editChart(member, await args.request.formData());
  } catch (error) {
    if (error instanceof ChartRuleError || error instanceof FormError) {
      return { error: error.message };
    }
    throw error;
  }
}

export function meta() {
  return [{ title: "Org chart · harnesst" }, ...noindexMeta];
}

export default function OrgChart({ loaderData }: Route.ComponentProps) {
  const { cards, unplaced, timezone } = loaderData;
  const root = useMemo(() => buildTree(cards), [cards]);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  // The card last worked on. The canvas keeps it still, and it gets focus back from its dialog.
  const [activeId, setActiveId] = useState<string | null>(null);
  // The card is kept as it was when the dialog opened, so a reload behind it can't close it.
  const [editing, setEditing] = useState<{ action: CardAction; card: ChartCard } | null>(null);
  const removeCard = useRemoveCard();

  const onToggle = useCallback((id: string) => {
    setActiveId(id);
    setCollapsed((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }, []);
  const onAction = useCallback((action: CardAction, card: ChartCard) => {
    setActiveId(card.id);
    setEditing({ action, card });
    // So the new report is in view when the dialog closes.
    if (action === "add") {
      setCollapsed((current) => new Set([...current].filter((id) => id !== card.id)));
    }
  }, []);
  const close = useCallback(() => setEditing(null), []);

  const wasEditing = useRef(false);
  useEffect(() => {
    if (editing) {
      wasEditing.current = true;
      return;
    }
    if (!wasEditing.current) return;
    wasEditing.current = false;
    // After the dialog's own attempt, which aims at a menu item that no longer exists.
    const timer = setTimeout(() => {
      // Each card has a menu in the canvas and another in the phone list; one of them is displayed.
      for (const menu of document.querySelectorAll<HTMLElement>("[data-card-menu]")) {
        if (menu.dataset.cardMenu === activeId && menu.offsetParent) menu.focus();
      }
    }, 0);
    return () => clearTimeout(timer);
  }, [editing, activeId]);

  const view = { collapsed, timeZone: timezone.timeZone, onAction, onToggle };
  return (
    <AppShell fullHeight>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        <div className="shrink-0 px-4 pt-6 sm:px-6">
          <PageHeader
            title="Org chart"
            description="Who each agent reports to and what it delivered. Figures are for this month, in AUD."
          />
          <div className="-mt-4 space-y-3 pb-4">
            {!timezone.isSet && <TimezoneNote />}
            {root && <UnplacedBanner unplaced={unplaced} />}
          </div>
        </div>
        {root ? (
          <>
            <div className="hidden min-h-80 flex-1 border-t bg-muted/30 md:block">
              <ChartCanvas root={root} anchorId={activeId} {...view} />
            </div>
            <div className="px-4 pb-8 md:hidden">
              <ChartList root={root} {...view} />
            </div>
          </>
        ) : (
          <FirstPerson unplaced={unplaced.length} />
        )}
      </div>

      {editing?.action === "add" && editing.card.kind === "person" && (
        <AddReportDialog manager={editing.card} unplaced={unplaced} onClose={close} />
      )}
      {editing?.action === "edit" &&
        (editing.card.kind === "person" ? (
          <EditPersonDialog person={editing.card} onClose={close} />
        ) : (
          <EditRoleDialog agent={editing.card} onClose={close} />
        ))}
      {editing?.action === "move" && (
        <ChangeManagerDialog card={editing.card} root={root} onClose={close} />
      )}
      {editing?.action === "remove" && (
        <RemoveDialog
          card={editing.card}
          cards={new Map(cards.map((card) => [card.id, card]))}
          onConfirm={() => {
            // Its own menu is about to go, so focus lands on its manager's.
            setActiveId(editing.card.parentId);
            removeCard(editing.card.id);
          }}
          onClose={close}
        />
      )}
    </AppShell>
  );
}
