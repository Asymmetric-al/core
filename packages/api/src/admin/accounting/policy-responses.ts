import { NextResponse } from "next/server";

import { POLICY_BLOCKED, POLICY_CHANGED } from "./answer";
import { NO_STORE, failed, notFound, notSaved, refuse } from "./responses";

import type { PolicyRefusal } from "./answer";
import type { ConfirmPolicyResult } from "./service-answers";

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
  books_not_covered:
    "These rules are for books kept in Asym, and yours aren’t. Reload the page.",
  cost_fund_missing:
    "Choose which fund pays the payment processor’s fees. While Asym keeps your books, one always does.",
  cost_fund_not_usable:
    "The fund you chose for the payment processor’s fees can’t take them: it’s closed, it has a donor purpose, or it’s for a missionary, a project or a campaign. Choose another one.",
  acceptance_missing: "Tick the box to confirm the rules.",
  reason_missing: "Say why the rules are changing.",
  reason_not_expected: RELOAD,
  reason_too_long: "Keep the reason to 500 characters or fewer.",
};

export const invalid = (reason?: PolicyRefusal) =>
  reason
    ? refuse(422, reason, REFUSED[reason])
    : refuse(400, "invalid", "Check the request and try again.");

export function answerConfirmation(
  operation: string,
  result: ConfirmPolicyResult,
) {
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

    case "unavailable": {
      return notSaved(operation, result.cause);
    }

    case "unconfirmed": {
      return failed(
        operation,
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
}
