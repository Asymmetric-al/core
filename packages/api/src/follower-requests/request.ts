import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import { requesterOf } from "./requester";
import { donorOfRequest, type FollowerRequestRow } from "./requester";
import { ANONYMOUS_DONOR_LABEL } from "../missionary-portal/redaction";
import { runMissionaryPortalOperation } from "../missionary-portal/route-helpers";
import {
  ApiHttpError,
  ensureJsonBody,
  toApiHttpError,
} from "../shared/http-errors";
import {
  missionaryScope,
  resolveWorkspaceWorker,
  workspaceArgs,
} from "../shared/missionary-authority";
import { requireRouteUuid } from "../shared/route-uuid";

type RequestParams = { params: Promise<{ requestId: string }> };
const decision = z.object({
  status: z.enum(["approved", "rejected"]),
  access_level: z.unknown().optional(),
});

function decide(
  request: NextRequest,
  params: RequestParams,
  operation: "update" | "delete",
) {
  return runMissionaryPortalOperation(
    request,
    async ({ auth, supabaseAdmin }) => {
      const scope = missionaryScope(auth);
      const { requestId } = await params.params;
      const input =
        operation === "update"
          ? decision.parse(await ensureJsonBody(request))
          : null;
      const level = input?.access_level;
      const requestUuid = requireRouteUuid(requestId);
      await resolveWorkspaceWorker(supabaseAdmin, scope);
      const { data, error } = await supabaseAdmin
        .rpc("missionary_workspace_follower_request_write", {
          ...workspaceArgs(scope),
          p_operation: operation,
          p_id: requestUuid,
          p_status: input?.status ?? null,
          p_access_level:
            level === "comment" || level === "view" ? level : null,
        })
        .select(
          operation === "delete"
            ? "id"
            : "id, donor_id, status, access_level, created_at, updated_at, donor_name, donor_avatar_url, donor_total_given, donor_giving_preferences, donor_is_restricted_party",
        )
        .maybeSingle();
      if (error) throw toApiHttpError(error, error.message);
      if (!data) throw new ApiHttpError(404, "Request not found");
      if (operation === "delete") return NextResponse.json({ success: true });
      const joined = data as unknown as FollowerRequestRow;
      const row = {
        id: joined.id,
        donor_id: joined.donor_id,
        status: joined.status,
        access_level: joined.access_level,
        created_at: joined.created_at,
        updated_at: joined.updated_at,
      };
      const requester = requesterOf(donorOfRequest(joined));
      const donor =
        requester.shown && requester.donor
          ? {
              id: requester.donor.id ?? null,
              name: requester.donor.name ?? null,
              avatar_url: requester.donor.avatar_url ?? null,
            }
          : null;
      const name = donor
        ? donor.name || "Unknown Donor"
        : ANONYMOUS_DONOR_LABEL;
      const initials = name
        .split(" ")
        .map((word) => word[0])
        .join("")
        .toUpperCase()
        .slice(0, 2);
      return NextResponse.json({
        request: {
          ...row,
          donor_id: donor ? row.donor_id : null,
          donor,
          name,
          initials,
        },
      });
    },
  );
}

export function PATCH(request: NextRequest, params: RequestParams) {
  return decide(request, params, "update");
}
export function DELETE(request: NextRequest, params: RequestParams) {
  return decide(request, params, "delete");
}
