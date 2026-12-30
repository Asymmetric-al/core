import { rpcArgs } from "@asym/database/types";
import { SESSION_CACHE_HEADERS } from "@asym/database/session-cookie";
import { NextResponse } from "next/server";
import { z } from "zod";

import {
  MissionarySupportLine,
  MONTHLY_SUPPORT_LIMIT as SUPPORT_LIMIT,
} from "../donate/recurring-contract";
import { ApiHttpError } from "../shared/api-http-error";
import { toApiHttpError, toErrorResponse } from "../shared/http-errors";
import { withOperation } from "../shared/with-operation";

export function supportArgs(tenantId: string, donorIds: string[] | null) {
  return rpcArgs("missionary_supporter_recurring", {
    p_tenant: tenantId,
    p_donor_ids: donorIds,
    p_limit: SUPPORT_LIMIT + 1,
  });
}

const donorFilter = z.guid().nullable();

export const GET = withOperation(
  async ({ auth, request, sessionClient, requestId }) => {
    const donor = donorFilter.safeParse(
      request.nextUrl.searchParams.get("donorId"),
    );

    if (!donor.success) {
      return NextResponse.json(
        { error: "Invalid donor.", requestId },
        { status: 400 },
      );
    }

    try {
      const { data, error } = await sessionClient.rpc(
        "missionary_supporter_recurring",
        supportArgs(auth.tenantId, donor.data ? [donor.data] : null),
      );

      if (error) {
        throw toApiHttpError(error, "Failed to load monthly support.");
      }

      const support = z.array(MissionarySupportLine).safeParse(data);

      if (!support.success) {
        throw new ApiHttpError(500, "Failed to load monthly support.");
      }

      return NextResponse.json(
        {
          support: support.data.slice(0, SUPPORT_LIMIT),
          truncated: support.data.length > SUPPORT_LIMIT,
        },
        { headers: SESSION_CACHE_HEADERS },
      );
    } catch (error) {
      return toErrorResponse(
        error,
        "Failed to load monthly support.",
        requestId,
      );
    }
  },
  { roleClasses: ["missionary"] },
);
