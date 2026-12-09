import { NextResponse } from "next/server";

import { getSupportSummary } from "./service";
import { withOperation } from "../../shared/with-operation";

export const GET = withOperation(
  async ({ auth, sessionClient }) => {
    return NextResponse.json(
      await getSupportSummary(sessionClient, auth.tenantId),
    );
  },
  { capability: "admin.dashboard.access" },
);
