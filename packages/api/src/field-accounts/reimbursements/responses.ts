import { NextResponse } from "next/server";

import { NO_STORE, failed, notFound, refuse } from "../responses";
import { REIMBURSEMENT_TEXT_LIMIT } from "./answer";

import type { ReimbursementBlock } from "./answer";
import type { PackageSaveResult, PaymentSaveResult } from "./operations";

const BLOCKED: Record<ReimbursementBlock, string> = {
  not_together:
    "One payment goes to one person, from one legal entity, in one currency. Choose expenses that match.",
  own_expense:
    "This includes your own expense. Another person must record this.",
  day_is_ahead: "This day is in the future. Choose today or an earlier day.",
  day_before_expense:
    "This day is before the money was spent. Check the year, then choose the day of the expense or a later one.",
  day_before_payment:
    "The money can’t come back before it was paid. Choose the day of the payment or a later one.",
  not_handed_over:
    "This expense wasn’t handed over yet. Prepare a payment package and record the handoff first.",
  more_than_paid:
    "This is more than what is left of that payment. Reload the page to see what is left.",
  returned_already:
    "Money of this payment came back. If that was also a mistake, correct the returned payment first.",
  already_recorded:
    "This is already recorded: a payment to this person, or money that came back from this payment, has this reference. If this is another one, give it its own reference.",
  too_large:
    "These amounts are too large to record. Nothing was saved. Check them, then try again.",
};

const DAY = new Intl.DateTimeFormat("en-US", {
  dateStyle: "long",
  timeZone: "UTC",
});

const UNCONFIRMED =
  "We couldn’t confirm that this was saved. Try again: it won’t be saved twice.";

export function answerSave(
  operation: string,
  result: PackageSaveResult | PaymentSaveResult,
  words: { readonly missing: string; readonly stale: string },
) {
  if (result.outcome === "not_permitted_or_not_found") {
    return notFound(words.missing);
  }

  if (result.outcome === "invalid") {
    return refuse(
      400,
      "invalid",
      `Check your answers, then try again. A name or reference has at most ${REIMBURSEMENT_TEXT_LIMIT} characters, on one line.`,
    );
  }

  if (result.outcome === "stale") {
    return refuse(409, "stale", words.stale);
  }

  if (result.outcome === "semantic_conflict") {
    return refuse(
      409,
      result.reason,
      "This request was already used for something else. Reload the page and try again.",
    );
  }

  if (result.outcome === "blocked") {
    if (result.reason === "more_than_owed") {
      return NextResponse.json(
        {
          code: result.reason,
          error:
            "This is more than what is still owed. Nothing was saved. Check the amounts, or record the rest as an overpayment.",
          overpaidMinor: result.overpaidMinor,
        },
        { status: 409, headers: NO_STORE },
      );
    }

    if (result.reason === "recorded_for_another") {
      const day = DAY.format(new Date(`${result.incurredOn}T00:00:00Z`));

      return refuse(
        409,
        result.reason,
        `A payment to this person with this reference is already recorded for ${result.merchant}, ${day}. If it covered more expenses, correct that record first, then record all of them together. If this is another payment, give it its own reference.`,
      );
    }

    return refuse(409, result.reason, BLOCKED[result.reason]);
  }

  if (result.outcome === "unavailable" || result.outcome === "unconfirmed") {
    return failed(operation, result.cause, UNCONFIRMED);
  }

  return NextResponse.json(result, { headers: NO_STORE });
}
