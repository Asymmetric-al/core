import { NextResponse } from "next/server";

import { withOperation } from "../shared/with-operation";
import { NO_STORE, failed } from "./responses";
import { createFieldAccountOperationsService } from "./service";

import type { OwnSupportAccountsAnswer } from "./own-answer";

export const GET = withOperation(
  async ({ auth, requestId, sessionClient }) => {
    const service = createFieldAccountOperationsService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    );

    const result = await service.listOwnSupportAccounts();

    if (result.outcome === "unavailable") {
      return failed(
        "missionary.support.read",
        result.cause,
        "Your support account couldn’t be read. Try again.",
      );
    }

    const answer: OwnSupportAccountsAnswer =
      result.outcome === "found" ? result.answer : { state: "not_found" };

    return NextResponse.json(answer, { headers: NO_STORE });
  },
  { capability: "field_accounts.view_own", roleClasses: ["missionary"] },
);
