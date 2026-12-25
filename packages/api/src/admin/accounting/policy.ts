import { NextResponse } from "next/server";

import { ensureJsonBody } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import { answerConfirmation, invalid } from "./policy-responses";
import { NO_STORE, failed, notFound, scopeOf } from "./responses";
import { createAccountingOperationsService } from "./service";

import type { PostingSetupAnswer } from "./answer";

const answer = (body: PostingSetupAnswer) =>
  NextResponse.json(body, { headers: NO_STORE });

export const GET = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    const service = createAccountingOperationsService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    );

    const result = await service.getPostingSetup(
      scopeOf(request.nextUrl.searchParams),
    );

    switch (result.outcome) {
      case "not_permitted_or_not_found": {
        return notFound();
      }

      case "invalid": {
        return invalid(result.reason);
      }

      case "unavailable": {
        return failed(
          "admin.accounting.read_policy",
          result.cause,
          "The rules for your gifts couldn’t be read. Try again.",
        );
      }

      case "found": {
        return answer({ state: "found", setup: result.setup });
      }

      case "blocked": {
        return answer({ state: "blocked", reason: result.reason });
      }

      default: {
        return result satisfies never;
      }
    }
  },
  { capability: "accounting.view", roleClasses: ["staff"] },
);

export const POST = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    const service = createAccountingOperationsService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    );

    const result = await service.confirmPolicy(await ensureJsonBody(request));

    return answerConfirmation("admin.accounting.confirm_policy", result);
  },
  {
    freshProof: true,
    capability: "accounting.confirm_policy",
    roleClasses: ["staff"],
  },
);
