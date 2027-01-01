import { NextResponse } from "next/server";

import { ensureJsonBody } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import { ENTRY_CHANGED, ENTRY_REFUSED } from "./entries-answer";
import {
  NO_STORE,
  answerChange,
  failed,
  notFound,
  refuse,
  scopeOf,
} from "./responses";
import { RELEASE_BLOCKED, REVIEW_REFUSED } from "./restrictions-answer";
import { createRestrictionsService } from "./restrictions-service";

import type { OperationContext } from "../../shared/with-operation";
import type { EntryPreviewAnswer } from "./entries-answer";
import type {
  DonorRestrictionsAnswer,
  ReleaseEvidenceAnswer,
} from "./restrictions-answer";

const VIEW = {
  capability: "accounting.view",
  roleClasses: ["staff"],
} as const;

const MANAGE = {
  capability: "accounting.manage_setup",
  roleClasses: ["staff"],
} as const;

const REVIEW_CHANGED =
  "Something changed while you were writing, so this wasn’t saved. Check what the page shows now.";

const answer = (
  body: DonorRestrictionsAnswer | ReleaseEvidenceAnswer | EntryPreviewAnswer,
) => NextResponse.json(body, { headers: NO_STORE });

const serviceOf = ({
  auth,
  requestId,
  sessionClient,
}: Pick<OperationContext, "auth" | "requestId" | "sessionClient">) =>
  createRestrictionsService(
    { tenantId: auth.tenantId, correlationId: requestId },
    sessionClient,
  );

export const GET = withOperation(async (context) => {
  const result = await serviceOf(context).getRestrictions(
    scopeOf(context.request.nextUrl.searchParams),
  );

  switch (result.outcome) {
    case "not_permitted_or_not_found": {
      return notFound();
    }

    case "unavailable": {
      return failed(
        "admin.accounting.read_donor_restrictions",
        result.cause,
        "Your donors’ restrictions couldn’t be read. Try again.",
      );
    }

    case "found": {
      return answer({ state: "found", restrictions: result.found });
    }

    case "blocked": {
      return answer({ state: "blocked", reason: result.reason });
    }

    default: {
      return result satisfies never;
    }
  }
}, VIEW);

export const EVIDENCE = withOperation(async (context) => {
  const result = await serviceOf(context).getEvidence(
    scopeOf(context.request.nextUrl.searchParams),
  );

  switch (result.outcome) {
    case "not_permitted_or_not_found": {
      return notFound();
    }

    case "unavailable": {
      return failed(
        "admin.accounting.read_release_evidence",
        result.cause,
        "The expenses of this fund couldn’t be read. Try again.",
      );
    }

    case "found": {
      return answer({ state: "found", evidence: result.found });
    }

    case "blocked": {
      return answer({ state: "blocked", reason: result.reason });
    }

    default: {
      return result satisfies never;
    }
  }
}, VIEW);

export const PREVIEW = withOperation(async (context) => {
  const result = await serviceOf(context).previewRelease(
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
        "admin.accounting.preview_release_from_restriction",
        result.cause,
        "This release couldn’t be checked. Try again.",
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
      "admin.accounting.post_release_from_restriction",
      await serviceOf(context).postRelease(
        await ensureJsonBody(context.request),
      ),
      {
        refused: ENTRY_REFUSED,
        stale: ENTRY_CHANGED,
        blocked: RELEASE_BLOCKED,
      },
    ),
  MANAGE,
);

export const REVIEW = withOperation(
  async (context) =>
    answerChange(
      "admin.accounting.review_release_evidence",
      await serviceOf(context).reviewEvidence(
        await ensureJsonBody(context.request),
      ),
      {
        refused: REVIEW_REFUSED,
        stale: REVIEW_CHANGED,
        blocked: RELEASE_BLOCKED,
      },
    ),
  MANAGE,
);
