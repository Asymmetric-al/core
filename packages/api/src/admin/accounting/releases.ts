import { NextResponse } from "next/server";

import { ensureJsonBody } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import {
  RELEASE_BLOCKED,
  RELEASE_CHANGED,
  RELEASE_REFUSED,
} from "./releases-answer";
import { NO_STORE, answerChange, failed, notFound, scopeOf } from "./responses";
import { createAccountingOperationsService } from "./service";

import type { ReleaseListAnswer } from "./releases-answer";

const WORDS = {
  refused: RELEASE_REFUSED,
  stale: RELEASE_CHANGED,
  blocked: RELEASE_BLOCKED,
};

const answer = (body: ReleaseListAnswer) =>
  NextResponse.json(body, { headers: NO_STORE });

export const GET = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    const service = createAccountingOperationsService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    );

    const result = await service.getReleases(
      scopeOf(request.nextUrl.searchParams),
    );

    switch (result.outcome) {
      case "not_permitted_or_not_found": {
        return notFound();
      }

      case "unavailable": {
        return failed(
          "admin.accounting.read_releases",
          result.cause,
          "Your releases couldn’t be read. Try again.",
        );
      }

      case "found": {
        return answer({ state: "found", list: result.list });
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
      "admin.accounting.create_release",
      await service.createRelease(await ensureJsonBody(request)),
      WORDS,
    );
  },
  { capability: "accounting.release", roleClasses: ["staff"] },
);
