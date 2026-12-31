import { NextResponse } from "next/server";

import { ensureJsonBody } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import {
  RECONCILIATION_BLOCKED,
  RECONCILIATION_CHANGED,
  RECONCILIATION_REFUSED,
} from "./reconciliation-answer";
import { createReconciliationService } from "./reconciliation-service";
import { NO_STORE, answerChange, failed, notFound, scopeOf } from "./responses";

import type { ReadResult } from "./reconciliation-service";

const WORDS = {
  refused: RECONCILIATION_REFUSED,
  stale: RECONCILIATION_CHANGED,
  blocked: RECONCILIATION_BLOCKED,
};

const READ = {
  capability: "accounting.view",
  roleClasses: ["staff"],
} as const;

const WORK = {
  capability: "accounting.manage_setup",
  roleClasses: ["staff"],
} as const;

function answerRead<Found>(operation: string, result: ReadResult<Found>) {
  switch (result.outcome) {
    case "not_permitted_or_not_found": {
      return notFound();
    }

    case "unavailable": {
      return failed(
        operation,
        result.cause,
        "This reconciliation couldn’t be read. Try again.",
      );
    }

    case "blocked": {
      return NextResponse.json(
        { state: "blocked", reason: result.reason },
        { headers: NO_STORE },
      );
    }

    case "found": {
      return NextResponse.json(
        { state: "found", found: result.found },
        { headers: NO_STORE },
      );
    }

    default: {
      return result satisfies never;
    }
  }
}

export const GET = withOperation(
  async ({ auth, request, requestId, sessionClient }) =>
    answerRead(
      "admin.accounting.read_reconciliations",
      await createReconciliationService(
        { tenantId: auth.tenantId, correlationId: requestId },
        sessionClient,
      ).getReconciliations(scopeOf(request.nextUrl.searchParams)),
    ),
  READ,
);

export const ONE = withOperation(
  async ({ auth, request, requestId, sessionClient }) =>
    answerRead(
      "admin.accounting.read_reconciliation",
      await createReconciliationService(
        { tenantId: auth.tenantId, correlationId: requestId },
        sessionClient,
      ).getReconciliation(scopeOf(request.nextUrl.searchParams)),
    ),
  READ,
);

export const LIST = withOperation(
  async ({ auth, request, requestId, sessionClient }) =>
    answerRead(
      "admin.accounting.read_reconciliation_list",
      await createReconciliationService(
        { tenantId: auth.tenantId, correlationId: requestId },
        sessionClient,
      ).getList(scopeOf(request.nextUrl.searchParams)),
    ),
  READ,
);

export const FINISHED = withOperation(
  async ({ auth, request, requestId, sessionClient }) =>
    answerRead(
      "admin.accounting.read_finished_reconciliation",
      await createReconciliationService(
        { tenantId: auth.tenantId, correlationId: requestId },
        sessionClient,
      ).getFinished(scopeOf(request.nextUrl.searchParams)),
    ),
  READ,
);

export const LINK = withOperation(
  async ({ auth, request, requestId, sessionClient }) =>
    answerChange(
      "admin.accounting.link_statement_account",
      await createReconciliationService(
        { tenantId: auth.tenantId, correlationId: requestId },
        sessionClient,
      ).linkAccount(await ensureJsonBody(request)),
      WORDS,
    ),
  WORK,
);

export const STATEMENT = withOperation(
  async ({ auth, request, requestId, sessionClient }) =>
    answerChange(
      "admin.accounting.save_reconciliation",
      await createReconciliationService(
        { tenantId: auth.tenantId, correlationId: requestId },
        sessionClient,
      ).saveStatement(await ensureJsonBody(request)),
      WORDS,
    ),
  WORK,
);

export const MATCHES = withOperation(
  async ({ auth, request, requestId, sessionClient }) =>
    answerChange(
      "admin.accounting.change_reconciliation_matches",
      await createReconciliationService(
        { tenantId: auth.tenantId, correlationId: requestId },
        sessionClient,
      ).changeMatches(await ensureJsonBody(request)),
      WORDS,
    ),
  WORK,
);

export const SETTLEMENT = withOperation(
  async ({ auth, request, requestId, sessionClient }) =>
    answerChange(
      "admin.accounting.settle_reconciliation",
      await createReconciliationService(
        { tenantId: auth.tenantId, correlationId: requestId },
        sessionClient,
      ).settle(await ensureJsonBody(request)),
      WORDS,
    ),
  WORK,
);
