import { SESSION_CACHE_HEADERS } from "@asym/database/session-cookie";
import { NextResponse } from "next/server";
import { z } from "zod";

import { MissionarySupportLine } from "../donate/recurring-contract";
import { ApiHttpError } from "../shared/api-http-error";
import { toApiHttpError, toErrorResponse } from "../shared/http-errors";
import { withOperation } from "../shared/with-operation";

import type { RecurringSession } from "../admin/recurring/service";

export const SUPPORT_LIMIT = 100;

export function supportArgs(tenantId: string, donorIds: string[] | null) {
  return { p_tenant: tenantId, p_donor_ids: donorIds, p_limit: SUPPORT_LIMIT };
}

const donorFilter = z.uuid().nullable();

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
      const { data, error } = await (
        sessionClient as unknown as RecurringSession
      ).rpc(
        "missionary_recurring_support",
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
        { support: support.data },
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
