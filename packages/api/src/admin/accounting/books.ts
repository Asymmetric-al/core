import { NextResponse } from "next/server";

import { ensureJsonBody } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import { BOOKS_CHANGED, BOOKS_REFUSED } from "./answer";
import {
  BLOCKED,
  NO_STORE,
  answerChange,
  failed,
  notFound,
  scopeOf,
} from "./responses";
import { createAccountingOperationsService } from "./service";

import type { AccountingBooksAnswer, PolicyBlock } from "./answer";
import type { ChangeBooksResult } from "./service";

const BOOKS_BLOCKED: Record<PolicyBlock, string> = {
  ...BLOCKED,
  setup_not_started: "Start accounting setup before you prepare any books.",
};

const answer = (body: AccountingBooksAnswer) =>
  NextResponse.json(body, { headers: NO_STORE });

const changed = (operation: string, result: ChangeBooksResult) =>
  answerChange(operation, result, {
    refused: BOOKS_REFUSED,
    stale: BOOKS_CHANGED,
    blocked: BOOKS_BLOCKED,
  });

export const GET = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    const service = createAccountingOperationsService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    );

    const result = await service.getBooks(
      scopeOf(request.nextUrl.searchParams),
    );

    switch (result.outcome) {
      case "not_permitted_or_not_found": {
        return notFound();
      }

      case "unavailable": {
        return failed(
          "admin.accounting.read_books",
          result.cause,
          "Where your books are kept couldn’t be read. Try again.",
        );
      }

      case "found": {
        return answer({ state: "found", books: result.books });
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

    return changed(
      "admin.accounting.prepare_books",
      await service.prepareBooks(await ensureJsonBody(request)),
    );
  },
  { capability: "accounting.manage_setup", roleClasses: ["staff"] },
);

export const ABANDON = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    const service = createAccountingOperationsService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    );

    return changed(
      "admin.accounting.abandon_books",
      await service.abandonBooks(await ensureJsonBody(request)),
    );
  },
  { capability: "accounting.manage_setup", roleClasses: ["staff"] },
);

export const APPROVE = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    const service = createAccountingOperationsService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    );

    return changed(
      "admin.accounting.approve_books",
      await service.approveBooks(await ensureJsonBody(request)),
    );
  },
  {
    freshProof: true,
    capability: "accounting.manage_setup",
    roleClasses: ["staff"],
  },
);
