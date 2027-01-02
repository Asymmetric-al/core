import { ensureJsonBody } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import {
  EVIDENCE_CHANGED_AGAIN,
  RECONCILIATION_BLOCKED,
  RECONCILIATION_CHANGED,
  RECONCILIATION_REFUSED,
} from "./reconciliation-answer";
import { createReconciliationService } from "./reconciliation-service";
import { answerChange, answerFound, scopeOf } from "./responses";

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

const answerRead = <Found>(operation: string, result: ReadResult<Found>) =>
  answerFound(
    operation,
    result,
    "This reconciliation couldn’t be read. Try again.",
  );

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

export const EVIDENCE = withOperation(
  async ({ auth, request, requestId, sessionClient }) =>
    answerRead(
      "admin.accounting.read_changed_evidence",
      await createReconciliationService(
        { tenantId: auth.tenantId, correlationId: requestId },
        sessionClient,
      ).getEvidence(scopeOf(request.nextUrl.searchParams)),
    ),
  READ,
);

export const ACCEPTANCE = withOperation(
  async ({ auth, request, requestId, sessionClient }) =>
    answerChange(
      "admin.accounting.accept_changed_evidence",
      await createReconciliationService(
        { tenantId: auth.tenantId, correlationId: requestId },
        sessionClient,
      ).acceptEvidence(await ensureJsonBody(request)),
      { ...WORDS, stale: EVIDENCE_CHANGED_AGAIN },
    ),
  WORK,
);
