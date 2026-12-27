import { NextResponse } from "next/server";

import { ensureJsonBody } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import { createCorrectionRulesService } from "./corrections-service";
import { answerConfirmation, invalid } from "./policy-responses";
import { NO_STORE, failed, notFound, scopeOf } from "./responses";

import type { CorrectionSetupAnswer } from "./corrections-answer";

const answer = (body: CorrectionSetupAnswer) =>
  NextResponse.json(body, { headers: NO_STORE });

export const GET = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    const service = createCorrectionRulesService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    );

    const result = await service.getRules(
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
          "admin.accounting.read_correction_rules",
          result.cause,
          "The rules for corrections couldn’t be read. Try again.",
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
    const service = createCorrectionRulesService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    );

    return answerConfirmation(
      "admin.accounting.confirm_correction_rules",
      await service.confirmRules(await ensureJsonBody(request)),
    );
  },
  {
    freshProof: true,
    capability: "accounting.confirm_policy",
    roleClasses: ["staff"],
  },
);
