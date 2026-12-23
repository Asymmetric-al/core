import { NextResponse } from "next/server";

import { ensureJsonBody } from "../shared/http-errors";
import { withOperation } from "../shared/with-operation";
import {
  NO_STORE,
  failed,
  notPermitted,
  refuse,
} from "../starting-guide/refusals";
import { createStartingGuideService } from "../starting-guide/service";

import type { GuideChanged, StaffGuideAnswer } from "../starting-guide/answer";
import type { GuideChangeResult } from "../starting-guide/service";

const ACCESS = {
  capability: "workspace_guide.manage",
  roleClasses: ["staff"],
} as const;

const REFUSALS = {
  invalid: {
    status: 400,
    error:
      "Some of this text can’t be saved. Check how long each field is, remove any unusual characters and try again.",
  },
  stale: {
    status: 409,
    error: "The guide changed since you opened this page.",
  },
  semantic_conflict: {
    status: 409,
    error:
      "This request was already used for something else. Reload the page and try again.",
  },
  draft_not_ready: {
    status: 409,
    error:
      "The guide needs a title and at least one suggestion, each with a heading and advice, before you can offer it.",
  },
} as const;

function answerChange(result: GuideChangeResult, operation: string) {
  if (result.outcome === "applied" || result.outcome === "exact_replay") {
    return NextResponse.json(
      {
        outcome: result.outcome,
        standing: result.standing,
      } satisfies GuideChanged,
      { headers: NO_STORE },
    );
  }

  if (result.outcome === "not_permitted") {
    return notPermitted();
  }

  if (result.outcome === "unavailable") {
    return failed(
      operation,
      result.cause,
      "The change wasn’t made. Try again.",
    );
  }

  if (result.outcome === "unconfirmed") {
    return failed(
      operation,
      result.cause,
      "The change couldn’t be confirmed. Check the page before you try again.",
    );
  }

  const { status, error } = REFUSALS[result.outcome];

  if (result.outcome === "stale") {
    return NextResponse.json(
      { code: result.outcome, error, standing: result.standing },
      { status, headers: NO_STORE },
    );
  }

  return refuse(status, result.outcome, error);
}

export const GET = withOperation(async ({ auth, requestId, sessionClient }) => {
  const result = await createStartingGuideService(
    { tenantId: auth.tenantId, correlationId: requestId },
    sessionClient,
  ).readForStaff();

  if (result.outcome === "not_permitted") {
    return notPermitted();
  }

  if (result.outcome === "unavailable") {
    return failed(
      "admin.starting_guide.read",
      result.cause,
      "The starting guide couldn’t be read. Try again.",
    );
  }

  return NextResponse.json(result.answer satisfies StaffGuideAnswer, {
    headers: NO_STORE,
  });
}, ACCESS);

export const PUT = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    const service = createStartingGuideService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    );

    return answerChange(
      await service.saveDraft(await ensureJsonBody(request)),
      "admin.starting_guide.save_draft",
    );
  },
  ACCESS,
);

export const POST = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    const service = createStartingGuideService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    );

    return answerChange(
      await service.changeOffer(await ensureJsonBody(request)),
      "admin.starting_guide.change_offer",
    );
  },
  ACCESS,
);
