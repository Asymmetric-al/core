import { NextResponse } from "next/server";

import { ensureJsonBody } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import { BLOCKED } from "./answer";
import { BANK_CHANGED, BANK_REFUSED } from "./bank-answer";
import { createBankEvidenceService } from "./bank-service";
import { NO_STORE, answerChange, failed, notFound, scopeOf } from "./responses";

import type { BankEvidenceAnswer } from "./bank-answer";

const WORDS = {
  refused: BANK_REFUSED,
  stale: BANK_CHANGED,
  blocked: {
    ...BLOCKED,
    setup_not_started: "Start accounting setup first.",
  },
};

const answer = (body: BankEvidenceAnswer) =>
  NextResponse.json(body, { headers: NO_STORE });

export const GET = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    const service = createBankEvidenceService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    );

    const result = await service.getEvidence(
      scopeOf(request.nextUrl.searchParams),
    );

    switch (result.outcome) {
      case "not_permitted_or_not_found": {
        return notFound();
      }

      case "unavailable": {
        return failed(
          "admin.accounting.read_bank_activity",
          result.cause,
          "Your bank activity couldn’t be read. Try again.",
        );
      }

      case "found": {
        return answer({ state: "found", evidence: result.evidence });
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

export const ACCOUNT = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    const service = createBankEvidenceService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    );

    return answerChange(
      "admin.accounting.add_statement_account",
      await service.addAccount(await ensureJsonBody(request)),
      WORDS,
    );
  },
  { capability: "accounting.manage_setup", roleClasses: ["staff"] },
);

export const STATEMENT_WITHDRAWAL = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    const service = createBankEvidenceService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    );

    return answerChange(
      "admin.accounting.withdraw_statement",
      await service.withdrawStatement(await ensureJsonBody(request)),
      WORDS,
    );
  },
  { capability: "accounting.manage_setup", roleClasses: ["staff"] },
);

export const CONFIRMATION = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    const service = createBankEvidenceService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    );

    return answerChange(
      "admin.accounting.confirm_by_hand",
      await service.confirmEvidence(await ensureJsonBody(request)),
      WORDS,
    );
  },
  { capability: "accounting.manage_setup", roleClasses: ["staff"] },
);

export const WITHDRAWAL = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    const service = createBankEvidenceService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    );

    return answerChange(
      "admin.accounting.withdraw_confirmation",
      await service.withdrawEvidence(await ensureJsonBody(request)),
      WORDS,
    );
  },
  { capability: "accounting.manage_setup", roleClasses: ["staff"] },
);
