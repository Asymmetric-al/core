import { NextResponse } from "next/server";

import { type EveEngineeringMonitorsAnswer } from "./answer";
import { loadEveEngineeringMonitorAdminView } from "./store";
import { toErrorResponse } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";

export const GET = withOperation(
  async ({ auth, requestId, sessionClient }) => {
    try {
      return NextResponse.json({
        ...(await loadEveEngineeringMonitorAdminView({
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
