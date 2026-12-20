import { NextResponse } from "next/server";

import { summarizeAdminContributions } from "./service";
import { toErrorResponse } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";

export const GET = withOperation(
  async ({ sessionClient }) => {
    try {
      return NextResponse.json(
        await summarizeAdminContributions(sessionClient),
      );
    } catch (error) {
      return toErrorResponse(error, "Failed to summarize contributions.");
    }
  },
  { capability: "admin.gifts.manage" },
);
