/** What an agent's work is worth (issue #435 §2), on its dashboard. */
import { redirect, type ActionFunctionArgs, type LoaderFunctionArgs } from "react-router";

import { getSessionAuth, sessionLoader } from "~/auth/session.server";
import { ValueSettingsPanels } from "~/components/value/value-settings";
import {
  loadValueSettingsPage,
  requireWorkspaceAgent,
  saveValueSettingsForm,
} from "~/value/settings-page.server";
import { requireWorkspaceMember } from "~/value/viewer.server";
import type { Route } from "./+types/org-chart.agents.$agentId.value";

export const loader = (args: LoaderFunctionArgs) =>
  sessionLoader(
    args,
    async ({ auth }) => {
      const { orgId } = await requireWorkspaceMember(auth, args.request);
      const agent = await requireWorkspaceAgent(orgId, args.params.agentId ?? "");
      return loadValueSettingsPage(args.request, orgId, agent);
    },
    { ensureSignedIn: true },
  );

export async function action(args: ActionFunctionArgs) {
  const auth = await getSessionAuth(args);
  if (!auth.user) throw redirect("/login");
  const member = await requireWorkspaceMember(auth, args.request);
  const agent = await requireWorkspaceAgent(member.orgId, args.params.agentId ?? "");
  return saveValueSettingsForm(member, agent, await args.request.formData());
}

export default function AgentValueSettings({ loaderData }: Route.ComponentProps) {
  return <ValueSettingsPanels key={loaderData.agent.id} page={loaderData} />;
}
