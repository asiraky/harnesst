/**
 * Who may use the org chart and value dashboards: everyone in the workspace, whatever their repo
 * access (issue #435 §4, and "No permissions for now" in §2). The workspace always comes from the
 * session, never from the URL.
 */
import { data } from "react-router";

import type { SessionAuth } from "~/auth/session.server";
import { ensureWorkspace, resolveActiveWorkspace } from "~/auth/workspace.server";

export interface WorkspaceMember {
  orgId: string;
  userId: string;
}

export async function requireWorkspaceMember(
  auth: SessionAuth,
  request: Request,
): Promise<WorkspaceMember> {
  await ensureWorkspace(request, auth);
  const active = await resolveActiveWorkspace(auth);
  if (!active) throw data("No organization", { status: 403 });
  return { orgId: active.org.id, userId: auth.user.id };
}
