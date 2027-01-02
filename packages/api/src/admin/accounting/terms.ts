import { NextResponse } from "next/server";

import { ensureJsonBody } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import { BLOCKED } from "./answer";
import { NO_STORE, answerChange, failed, notFound, scopeOf } from "./responses";
import { createAccountingOperationsService } from "./service";
import { TERMS_CHANGED, TERMS_REFUSED } from "./terms-answer";

import type { PolicyBlock } from "./answer";
import type { DonorTermsAnswer } from "./terms-answer";

export const TERMS_BLOCKED: Record<PolicyBlock, string> = {
  ...BLOCKED,
  setup_not_started: "Start accounting setup before you decide any terms.",
};

const answer = (body: DonorTermsAnswer) =>
  NextResponse.json(body, { headers: NO_STORE });

export const GET = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    const service = createAccountingOperationsService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    );

    const result = await service.getDonorTerms(
      scopeOf(request.nextUrl.searchParams),
    );

    switch (result.outcome) {
      case "not_permitted_or_not_found": {
        return notFound();
      }

      case "unavailable": {
        return failed(
          "admin.accounting.read_donor_terms",
          result.cause,
          "Your donors’ terms couldn’t be read. Try again.",
        );
      }

      case "found": {
        return answer({ state: "found", terms: result.terms });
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

    return answerChange(
      "admin.accounting.decide_donor_terms",
      await service.decideDonorTerms(await ensureJsonBody(request)),
      {
        refused: TERMS_REFUSED,
        stale: TERMS_CHANGED,
        blocked: TERMS_BLOCKED,
      },
    );
  },
  {
    freshProof: true,
    capability: "accounting.confirm_policy",
    roleClasses: ["staff"],
  },
);
