import { NextResponse } from "next/server";

import { ensureJsonBody } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import { POLICY_CHANGED } from "./answer";
import {
  BLOCKED,
  NO_STORE,
  failed,
  notFound,
  refuse,
  scopeOf,
} from "./responses";
import { createAccountingOperationsService } from "./service";

import type { PolicyBlock, PolicyRefusal, PostingSetupAnswer } from "./answer";

const RELOAD = "These rules can’t be confirmed. Reload the page and try again.";

const OTHER_QUESTIONS =
  "The questions about your rules have changed. Try again to see the new ones.";

const REFUSED: Record<PolicyRefusal, string> = {
  source_family_unknown: RELOAD,
  source_family_not_covered: RELOAD,
  contract_unsupported: RELOAD,
  choices_malformed: RELOAD,
  choice_unknown: RELOAD,
  choice_missing: OTHER_QUESTIONS,
  choice_answer_unknown: RELOAD,
  native_choices_not_asked: OTHER_QUESTIONS,
  acceptance_missing: "Tick the box to confirm the rules.",
  reason_missing: "Say why the rules are changing.",
  reason_not_expected: RELOAD,
  reason_too_long: "Keep the reason to 500 characters or fewer.",
};

const POLICY_BLOCKED: Record<PolicyBlock, string> = {
  ...BLOCKED,
  setup_not_started: "Start accounting setup before you confirm these rules.",
};

const invalid = (reason?: PolicyRefusal) =>
  reason
    ? refuse(422, reason, REFUSED[reason])
    : refuse(400, "invalid", "Check the request and try again.");

const answer = (body: PostingSetupAnswer) =>
  NextResponse.json(body, { headers: NO_STORE });

export const GET = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    const service = createAccountingOperationsService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    );

    const result = await service.getPostingSetup(
      scopeOf(request.nextUrl.searchParams),
    );

    switch (result.outcome) {
      case "not_permitted_or_not_found": {
        return notFound();
      }

      case "invalid": {
        return invalid(result.reason);
      }

      case "unavailable": {
        return failed(
          "admin.accounting.read_policy",
          result.cause,
          "The rules for your gifts couldn’t be read. Try again.",
        );
      }

      case "found": {
        return answer({ state: "found", setup: result.setup });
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

    const result = await service.confirmPolicy(await ensureJsonBody(request));

    switch (result.outcome) {
      case "not_permitted_or_not_found": {
        return notFound();
      }

      case "invalid": {
        return invalid(result.reason);
      }

      case "stale": {
        return refuse(409, "stale", POLICY_CHANGED, {
          currentVersion: result.currentVersion,
        });
      }

      case "semantic_conflict": {
        return refuse(
          409,
          "semantic_conflict",
          "This request was already used for something else. Reload the page and try again.",
        );
      }

      case "blocked": {
        return refuse(409, result.reason, POLICY_BLOCKED[result.reason]);
      }

      case "unavailable":
      case "unconfirmed": {
        return failed(
          "admin.accounting.confirm_policy",
          result.cause,
          "We couldn’t tell whether the rules were confirmed. Check the page before you try again.",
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
  {
    freshProof: true,
    capability: "accounting.confirm_policy",
    roleClasses: ["staff"],
  },
);
