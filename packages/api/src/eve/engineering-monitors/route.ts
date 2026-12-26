import { NextResponse } from "next/server";
import { z } from "zod";

import type { EveEngineeringMonitorsAnswer } from "./answer";
import { loadEveEngineeringMonitorAdminView } from "./store";
import { toErrorResponse } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";

export const GET = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    const findingsOffset = z.coerce
      .number()
      .int()
      .min(0)
      .max(2_000_000_000)
      .safeParse(new URL(request.url).searchParams.get("findingsOffset") ?? 0);

    if (!findingsOffset.success) {
      return NextResponse.json(
        { error: "Invalid page.", requestId },
        { status: 400 },
      );
    }

    try {
      return NextResponse.json({
        ...(await loadEveEngineeringMonitorAdminView({
          findingsOffset: findingsOffset.data,
          sessionClient,
          tenantId: auth.tenantId,
        })),
        requestId,
      } satisfies EveEngineeringMonitorsAnswer);
    } catch (error) {
      return toErrorResponse(
        error,
        "Failed to load Eve engineering monitors.",
        requestId,
      );
    }
  },
  { tenantAdministrator: true, platformOperator: true },
);
