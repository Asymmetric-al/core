import { NextResponse } from "next/server";

import { withOperation } from "../../shared/with-operation";
import { NO_STORE, failed, notFound } from "../responses";
import { createFieldAccountOperationsService } from "../service";
import { NO_RECORDS } from "./responses";

export const GET = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    if (request.nextUrl.searchParams.size) {
      return notFound(NO_RECORDS);
    }

    const service = createFieldAccountOperationsService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    );

    const result = await service.readFieldRecords();

    if (result.outcome === "not_permitted_or_not_found") {
      return notFound(NO_RECORDS);
    }

    if (result.outcome === "unavailable") {
      return failed(
        "admin.field_accounts.records.read",
        result.cause,
        "We couldn’t read how long records are kept. Try again.",
      );
    }

    return NextResponse.json(result, { headers: NO_STORE });
  },
  { capability: "field_accounts.manage_records", roleClasses: ["staff"] },
);
