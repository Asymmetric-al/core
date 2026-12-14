import { rpcArgs } from "@asym/database/types";
import { NextResponse } from "next/server";
import { z } from "zod";

import { databaseStaffRefusal } from "../../identity/staff-refusal";
import { ApiHttpError, toErrorResponse } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";

const recordedRun = z.looseObject({ runId: z.guid() });

export const POST = withOperation(
  async ({ request, requestId, sessionClient }) => {
    try {
      const after = new URL(request.url).searchParams.get("after");

      const { data, error } = await sessionClient.rpc(
        "run_local_giving_reconciliation",
        rpcArgs("run_local_giving_reconciliation", { p_after: after }),
      );

      if (error) {
        const staffRefusal = databaseStaffRefusal(error);

        if (staffRefusal) {
          return staffRefusal;
        }

        if (error.code === "22P02") {
          throw new ApiHttpError(400, "Invalid reconciliation cursor.");
        }

        if (error.code === "P0002") {
          throw new ApiHttpError(404, "Reconciliation cursor not found.");
        }

        if (error.code === "42501" || error.code === "22004") {
          throw new ApiHttpError(
            403,
            "Giving reconciliation requires an authorized staff assignment.",
          );
        }

        throw new ApiHttpError(500, "Failed to run giving reconciliation.");
      }

      if (!recordedRun.safeParse(data).success) {
        throw new ApiHttpError(500, "Failed to run giving reconciliation.");
      }

      return NextResponse.json({ reconciliation: data, requestId });
    } catch (error) {
      return toErrorResponse(
        error,
        "Failed to run giving reconciliation.",
        requestId,
      );
    }
  },
  { capability: "admin.gifts.manage" },
);
