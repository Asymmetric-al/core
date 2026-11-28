import { ApiHttpError } from "./api-http-error";
import { toApiHttpError } from "./http-errors";

import type { AuthenticatedContext } from "@asym/auth/context";
import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

export type MissionaryScope = {
  profileId: string;
  tenantId: string;
  assignmentId: string;
};

export function missionaryScope(auth: AuthenticatedContext): MissionaryScope {
  if (!auth.assignment)
    throw new ApiHttpError(403, "A selected missionary membership is required");
  return {
    profileId: auth.profileId,
    tenantId: auth.tenantId,
    assignmentId: auth.assignment.assignmentId,
  };
}

export function missionaryArgs(scope: MissionaryScope) {
  return {
    p_profile_id: scope.profileId,
    p_tenant_id: scope.tenantId,
    p_assignment_id: scope.assignmentId,
  };
}

export function workspaceArgs(
  scope: Pick<MissionaryScope, "tenantId" | "assignmentId">,
) {
  return {
    p_tenant_id: scope.tenantId,
    p_assignment_id: scope.assignmentId,
  };
}

export async function resolveWorkspaceWorker(
  supabaseAdmin: AdminSupabaseClient,
  scope: Pick<MissionaryScope, "tenantId" | "assignmentId">,
): Promise<string> {
  const { data, error } = (await supabaseAdmin
    .rpc("missionary_workspace_record", workspaceArgs(scope))
    .select("id")
    .maybeSingle()) as unknown as {
    data: { id: string } | null;
    error: { code?: string; message: string; hint?: string } | null;
  };
  if (error) throw toApiHttpError(error, error.message);
  if (!data?.id)
    throw toApiHttpError({
      code: "55000",
      message: "missionary_workspace_record answered no worker",
      hint: "worker_record_not_set_up",
    });
  return data.id;
}
