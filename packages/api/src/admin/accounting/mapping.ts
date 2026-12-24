import { NextResponse } from "next/server";

import { ensureJsonBody } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import { BLOCKED } from "./answer";
import { MAPPING_CHANGED, MAPPING_REFUSED } from "./mapping-answer";
import { NO_STORE, answerChange, failed, notFound, scopeOf } from "./responses";
import { createAccountingOperationsService } from "./service";

import type { PolicyBlock } from "./answer";
import type { FundMappingAnswer } from "./mapping-answer";

const MAPPING_BLOCKED: Record<PolicyBlock, string> = {
  ...BLOCKED,
  setup_not_started: "Start accounting setup before you choose any funds.",
};

const answer = (body: FundMappingAnswer) =>
  NextResponse.json(body, { headers: NO_STORE });

export const GET = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    const service = createAccountingOperationsService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    );

    const result = await service.getFundMapping(
      scopeOf(request.nextUrl.searchParams),
    );

    switch (result.outcome) {
      case "not_permitted_or_not_found": {
        return notFound();
      }

      case "unavailable": {
        return failed(
          "admin.accounting.read_mapping",
          result.cause,
          "The funds for your missionaries couldn’t be read. Try again.",
        );
      }

      case "found": {
        return answer({ state: "found", mapping: result.mapping });
      }

      case "not_needed": {
        return answer({ state: "not_needed" });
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
      "admin.accounting.activate_mapping",
      await service.activateFundMapping(await ensureJsonBody(request)),
      {
        refused: MAPPING_REFUSED,
        stale: MAPPING_CHANGED,
        blocked: MAPPING_BLOCKED,
      },
    );
  },
  { capability: "accounting.manage_setup", roleClasses: ["staff"] },
);
