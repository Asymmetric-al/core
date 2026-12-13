import { ApiHttpError } from "./api-http-error";
import { toApiHttpError } from "./http-errors";

import type { RequestSessionClient } from "./request-session-client";
import type { AuthenticatedContext } from "@asym/auth/context";

export type MissionaryScope = {
  profileId: string;
  tenantId: string;
  assignmentId: string;
};

type MissionaryRpcClient = Pick<RequestSessionClient, "rpc">;

export function missionaryScope(auth: AuthenticatedContext): MissionaryScope {
  if (!auth.assignment) {
    throw new ApiHttpError(403, "A selected missionary membership is required");
  }

  return {
    profileId: auth.profileId,
    tenantId: auth.tenantId,
    assignmentId: auth.assignment.assignmentId,
  };
}

export async function resolveWorkspaceWorker(
  sessionClient: MissionaryRpcClient,
  _scope?: Pick<MissionaryScope, "tenantId" | "assignmentId">,
): Promise<string> {
  const { data, error } = (await sessionClient
    .rpc("missionary_own_workspace_record")
    .select("id")
    .maybeSingle()) as unknown as {
    data: { id: string } | null;
    error: { code?: string; message: string; hint?: string } | null;
  };

  if (error) {
    throw toApiHttpError(error, "Failed to verify missionary workspace.");
  }

  if (!data?.id) {
    throw toApiHttpError({
      code: "42501",
      message: "missionary_own_workspace_record answered no worker",
      hint: "worker_record_not_set_up",
    });
  }

  return data.id;
}
