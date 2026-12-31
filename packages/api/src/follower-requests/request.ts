import { getAuthContext } from "@asym/auth/context";
import { rpcArgs } from "@asym/database/types";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { donorOfRequest, requesterOf } from "./requester";
import type { FollowerRequestRow } from "./requester";
import { ANONYMOUS_DONOR_LABEL } from "../missionary-portal/redaction";
import {
  ApiHttpError,
  ensureJsonBody,
  logApiError,
  toApiHttpError,
} from "../shared/http-errors";
import { missionaryScope } from "../shared/missionary-authority";
import type { RequestSessionClient } from "../shared/request-session-client";
import { requireRouteUuid } from "../shared/route-uuid";
import { withOperation } from "../shared/with-operation";

type RequestParams = { params: Promise<{ requestId: string }> };

async function readRequester(
  sessionClient: RequestSessionClient,
  requestId: string,
) {
  try {
    const { data, error } = await sessionClient
      .rpc("missionary_supporter_requests")
      .select("donor_id, donor_name, donor_avatar_url, donor_named_to_worker")
      .eq("id", requestId)
      .maybeSingle();

    if (error) {
      throw toApiHttpError(error, "Failed to load follower requests.");
    }

    return data;
  } catch (error) {
    logApiError("follower_requests.requester", error);

    return null;
  }
}

const decision = z.object({
  status: z.enum(["approved", "rejected"]),
  access_level: z.unknown().optional(),
});

export function createDecisionHandler(
  operation: "update" | "delete",
  readAuth = getAuthContext,
) {
  return withOperation<RequestParams>(
    async ({ auth, request, sessionClient }, routeContext) => {
      const scope = missionaryScope(auth);

      if (!routeContext) {
        throw new ApiHttpError(400, "Missing request parameters");
      }

      const { requestId } = await routeContext.params;

      const input =
        operation === "update"
          ? decision.parse(await ensureJsonBody(request))
          : null;

      const level = input?.access_level;
      const requestUuid = requireRouteUuid(requestId);

      const rpcCall = sessionClient.rpc(
        "decide_follower_request",
        rpcArgs("decide_follower_request", {
          p_tenant_id: scope.tenantId,
          p_operation: operation,
          p_request_id: requestUuid,
          p_status: input?.status ?? null,
          p_access_level:
            level === "comment" || level === "view" ? level : null,
        }),
      );

      if (operation === "delete") {
        const { data, error } = await rpcCall.select("id").maybeSingle();

        if (error) {
          throw toApiHttpError(error, "Failed to update follower request.");
        }

        if (!data) {
          throw new ApiHttpError(404, "Request not found");
        }

        return NextResponse.json({ success: true });
      }

      const { data, error } = await rpcCall
        .select(
          "id, donor_id, status, access_level, created_at, updated_at, donor_name, donor_avatar_url, donor_named_to_worker",
        )
        .maybeSingle();

      if (error) {
        throw toApiHttpError(error, "Failed to update follower request.");
      }

      if (!data) {
        throw new ApiHttpError(404, "Request not found");
      }

      const joined: FollowerRequestRow = {
        ...data,
        ...(await readRequester(sessionClient, data.id)),
      };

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
    { roleClasses: ["missionary"] },
    { readAuth },
  );
}

const patchHandler = createDecisionHandler("update");
const deleteHandler = createDecisionHandler("delete");

export function PATCH(request: NextRequest, params: RequestParams) {
  return patchHandler(request, params);
}

export function DELETE(request: NextRequest, params: RequestParams) {
  return deleteHandler(request, params);
}
