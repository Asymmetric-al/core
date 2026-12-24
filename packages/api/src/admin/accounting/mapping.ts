import { NextResponse } from "next/server";

import { ensureJsonBody } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import { MAPPING_CHANGED, MAPPING_REFUSED } from "./mapping-answer";
import {
  BLOCKED,
  NO_STORE,
  failed,
  notFound,
  refuse,
  scopeOf,
} from "./responses";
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

    const result = await service.activateFundMapping(
      await ensureJsonBody(request),
    );

    switch (result.outcome) {
      case "not_permitted_or_not_found": {
        return notFound();
      }

      case "invalid": {
        return result.reason
          ? refuse(422, result.reason, MAPPING_REFUSED[result.reason])
          : refuse(400, "invalid", "Check the request and try again.");
      }

      case "stale": {
        return refuse(409, "stale", MAPPING_CHANGED);
      }

      case "semantic_conflict": {
        return refuse(
          409,
          "semantic_conflict",
          "This request was already used for something else. Reload the page and try again.",
        );
      }

      case "blocked": {
        return refuse(409, result.reason, MAPPING_BLOCKED[result.reason]);
      }

      case "unavailable":
      case "unconfirmed": {
        return failed(
          "admin.accounting.activate_mapping",
          result.cause,
          "We couldn’t tell whether this was saved. Check the page before you try again.",
        );
      }

      case "applied":
      case "exact_replay": {
        return NextResponse.json(result, { headers: NO_STORE });
      }

      default: {
        return result satisfies never;
      }
    }
  },
  { capability: "accounting.manage_setup", roleClasses: ["staff"] },
);
