import { NextResponse } from "next/server";

import type { AdminContributionsListAnswer } from "./answers";
import { parseAdminContributionsParams } from "./query";
import { listAdminContributions } from "./service";
import { toErrorResponse } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";

export const GET = withOperation(
  async ({ auth, request, sessionClient }) => {
    try {
      const result = await listAdminContributions(
        sessionClient,
        auth.tenantId,
        parseAdminContributionsParams(new URL(request.url).searchParams),
      );

      return NextResponse.json(result satisfies AdminContributionsListAnswer);
    } catch (error) {
      return toErrorResponse(error, "Failed to load contributions.");
    }
  },
  { capability: "admin.gifts.manage" },
);

export {
  recurringCancelPOST,
  recurringCaseAdoptPOST,
  recurringCommitmentsGET,
  recurringFollowUpClosePOST,
} from "../recurring/routes";
