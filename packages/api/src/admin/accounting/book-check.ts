import { NextResponse } from "next/server";

import { ensureJsonBody } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import type { OperationOptions } from "../../shared/with-operation";
import {
  BOOK_CHECK_BLOCKED,
  BOOK_CHECK_CHANGED,
  BOOK_CHECK_REFUSED,
} from "./book-check-answer";
import { NO_STORE, answerChange, failed, notFound, scopeOf } from "./responses";
import { createAccountingOperationsService } from "./service";

import type { BookCheckAnswer } from "./book-check-answer";

const WORDS = {
  refused: BOOK_CHECK_REFUSED,
  stale: BOOK_CHECK_CHANGED,
  blocked: BOOK_CHECK_BLOCKED,
};

const BOOK_CHECK_ACCESS = Object.freeze({
  capability: "accounting.view",
  roleClasses: ["staff"],
} satisfies OperationOptions);

const BOOK_PART_ACCESS = Object.freeze({
  capability: "accounting.manage_setup",
  roleClasses: ["staff"],
} satisfies OperationOptions);

const BOOK_CONFIRMATION_ACCESS = Object.freeze({
  capability: "accounting.manage_setup",
  roleClasses: ["staff"],
} satisfies OperationOptions);

const answer = (body: BookCheckAnswer) =>
  NextResponse.json(body, { headers: NO_STORE });

export const GET = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    const service = createAccountingOperationsService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    );

    const result = await service.getBookCheck(
      scopeOf(request.nextUrl.searchParams),
    );

    switch (result.outcome) {
      case "not_permitted_or_not_found": {
        return notFound();
      }

      case "unavailable": {
        return failed(
          "admin.accounting.read_book_check",
          result.cause,
          "Whether your books need a check couldn’t be read. Try again.",
        );
      }

      case "found": {
        return answer({ state: "found", check: result.check });
      }

      case "blocked": {
        return answer({ state: "blocked", reason: result.reason });
      }

      default: {
        return result satisfies never;
      }
    }
  },
  BOOK_CHECK_ACCESS,
);

export const PART = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    const service = createAccountingOperationsService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    );

    return answerChange(
      "admin.accounting.check_books",
      await service.checkBooks(await ensureJsonBody(request)),
      WORDS,
    );
  },
  BOOK_PART_ACCESS,
);

export const CONFIRMATION = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    const service = createAccountingOperationsService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    );

    return answerChange(
      "admin.accounting.confirm_book_check",
      await service.confirmBookCheck(await ensureJsonBody(request)),
      WORDS,
    );
  },
  BOOK_CONFIRMATION_ACCESS,
);
