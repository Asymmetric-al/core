import { NextResponse } from "next/server";

import { listContributionNeedsAttention } from "./store";
import { toErrorResponse } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";

export const GET_NEEDS_ATTENTION = withOperation(
  async ({ auth, requestId, sessionClient }) => {
    try {
      const result = await listContributionNeedsAttention({
        sessionClient,
        tenantId: auth.tenantId,
      });

      return NextResponse.json({ ...result, requestId });
    } catch (error) {
      return toErrorResponse(
        error,
        "Failed to load Mission Control Needs Attention.",
        requestId,
      );
    }
  },
  { capability: "admin.dashboard.access" },
);
