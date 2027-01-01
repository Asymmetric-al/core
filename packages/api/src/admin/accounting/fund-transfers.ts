import { NextResponse } from "next/server";

import { ensureJsonBody } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import { ENTRY_CHANGED, ENTRY_REFUSED } from "./entries-answer";
import { TRANSFER_BLOCKED } from "./fund-transfers-answer";
import { createFundTransfersService } from "./fund-transfers-service";
import { NO_STORE, answerChange, failed, notFound, refuse } from "./responses";

import type { OperationContext } from "../../shared/with-operation";
import type { EntryPreviewAnswer } from "./entries-answer";

const MANAGE = {
  capability: "accounting.manage_setup",
  roleClasses: ["staff"],
} as const;

const answer = (body: EntryPreviewAnswer) =>
  NextResponse.json(body, { headers: NO_STORE });

const serviceOf = ({
  auth,
  requestId,
  sessionClient,
}: Pick<OperationContext, "auth" | "requestId" | "sessionClient">) =>
  createFundTransfersService(
    { tenantId: auth.tenantId, correlationId: requestId },
    sessionClient,
  );

export const PREVIEW = withOperation(async (context) => {
  const result = await serviceOf(context).previewTransfer(
    await ensureJsonBody(context.request),
  );

  switch (result.outcome) {
    case "not_permitted_or_not_found": {
      return notFound();
    }

    case "invalid": {
      return refuse(400, "invalid", "Check the request and try again.");
    }

    case "unavailable": {
      return failed(
        "admin.accounting.preview_transfer",
        result.cause,
        "This move couldn’t be checked. Try again.",
      );
    }

    case "found": {
      return answer({ state: "found", preview: result.found });
    }

    case "blocked": {
      return answer({ state: "blocked", reason: result.reason });
    }

    default: {
      return result satisfies never;
    }
  }
}, MANAGE);

export const POST = withOperation(
  async (context) =>
    answerChange(
      "admin.accounting.post_transfer",
      await serviceOf(context).postTransfer(
        await ensureJsonBody(context.request),
      ),
      {
        refused: ENTRY_REFUSED,
        stale: ENTRY_CHANGED,
        blocked: TRANSFER_BLOCKED,
      },
    ),
  MANAGE,
);
