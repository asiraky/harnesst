/**
 * The Value tab in an agent's repo settings (issue #435 §2), for a team member or a single-agent
 * repo. The same form is on the agent's dashboard, which everyone in the workspace can open; this
 * page is guarded like the settings page beside it.
 */
import { LineChart } from "lucide-react";
import {
  data,
  Link,
  redirect,
  type ActionFunctionArgs,
  type LoaderFunctionArgs,
} from "react-router";

import { getSessionAuth, sessionLoader, type SessionAuth } from "~/auth/session.server";
import { AgentNav, AppShell, PageHeader } from "~/components/shell";
import { Button } from "~/components/ui/button";
import { AgentSettingsTabs, TimezoneNote } from "~/components/value/layout";
import { ValueSettingsPanels } from "~/components/value/value-settings";
import { contextPath } from "~/lib/paths";
import { noindexMeta } from "~/lib/seo";
import { agentFromParams, resolveAgentContext } from "~/project/agent-context.server";
import { requireProject, requireRepo } from "~/project/guard.server";
import {
  loadValueSettingsPage,
  requireWorkspaceAgent,
  saveValueSettingsForm,
} from "~/value/settings-page.server";
import { getWorkspaceTimezone } from "~/value/timezone.server";
import type { Route } from "./+types/projects.$projectId.settings.value";

/** The one agent this URL names. An unknown member is a 404, never some other member. */
async function requireSettingsAgent(
  auth: SessionAuth,
  params: { projectId?: string; agentName?: string },
  /** Page loads only: it lets a link from another workspace switch to that workspace. */
  opts?: { request: Request },
) {
  const project = requireRepo(await requireProject(auth, params.projectId, opts));
  const agentName = agentFromParams(params);
  const { roster, active, isTeam } = await resolveAgentContext(project.id, agentName);
  // A team repo's own settings have no value: each member has its own.
  if (isTeam && !agentName) throw redirect(`/repos/${project.slug}/settings`);
  const member = agentName ? roster.find((a) => a.name === agentName) : active;
  if (!member) throw data("Not found", { status: 404 });
  return {
    project,
    memberName: isTeam ? member.name : null,
    agent: await requireWorkspaceAgent(project.orgId, member.id),
  };
}

export const loader = (args: LoaderFunctionArgs) =>
  sessionLoader(
    args,
    async ({ auth }) => {
      const { project, memberName, agent } = await requireSettingsAgent(auth, args.params, {
        request: args.request,
      });
      const [page, timezone] = await Promise.all([
        loadValueSettingsPage(args.request, project.orgId, agent),
        getWorkspaceTimezone(project.orgId),
      ]);
      return { base: contextPath(project.slug, memberName), memberName, page, timezone };
    },
    { ensureSignedIn: true },
  );

export async function action(args: ActionFunctionArgs) {
  const auth = await getSessionAuth(args);
  if (!auth.user) throw redirect("/login");
  const { project, agent } = await requireSettingsAgent(auth, args.params);
  return saveValueSettingsForm(
    { orgId: project.orgId, userId: auth.user.id },
    agent,
    await args.request.formData(),
  );
}

export function meta() {
  return [{ title: "Value settings · harnesst" }, ...noindexMeta];
}

export default function AgentValueSettingsTab({ loaderData }: Route.ComponentProps) {
  const { base, memberName, page, timezone } = loaderData;
  return (
    <AppShell nav={<AgentNav base={base} level={memberName ? "member" : "single"} />}>
      <PageHeader
        title={memberName ? `Value settings for ${memberName}` : "Value settings"}
        description="What this agent's work is worth, in AUD."
        actions={
          <Button asChild variant="outline" className="max-sm:min-h-11">
            <Link to={`/org-chart/agents/${page.agent.id}`}>
              <LineChart aria-hidden />
              Open dashboard
            </Link>
          </Button>
        }
      />
      <AgentSettingsTabs base={base} active="value" />
      <ValueSettingsPanels key={page.agent.id} page={page} />
      <TimezoneNote {...timezone} />
    </AppShell>
  );
}
