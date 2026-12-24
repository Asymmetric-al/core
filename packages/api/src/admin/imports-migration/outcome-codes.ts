import { z } from "zod";

import { ApiHttpError } from "../../shared/api-http-error";
import type { StaffRefusal } from "../../identity/staff-refusal-codes";
import { isText } from "../../shared/json-coerce";

export interface Outcome {
  readonly status: number;
  readonly reason: string;
  readonly nextStep: string;
}

export const OUTCOMES = {
  request_refused: {
    status: 400,
    reason: "Some details are missing or can't be used.",
    nextStep: "Check the details you entered.",
  },
  sign_in_needed: {
    status: 401,
    reason: "You're signed out.",
    nextStep: "Sign in again.",
  },
  access_refused: {
    status: 403,
    reason: "You don't have permission to do this.",
    nextStep: "Ask the person who manages access for your ministry.",
  },
  identity_check_needed: {
    status: 403,
    reason: "We need to check that it's you.",
    nextStep: "Confirm your identity with your password.",
  },
  import_not_found: {
    status: 404,
    reason: "We couldn't find this import.",
    nextStep: "Go back to the Imports list.",
  },
  changed_elsewhere: {
    status: 409,
    reason: "Something here changed after you opened this page.",
    nextStep: "Refresh the page to see the latest version.",
  },
  not_switched_on: {
    status: 409,
    reason: "This isn't switched on for your ministry.",
    nextStep: "Ask Asym about switching this on.",
  },
  switch_unknown: {
    status: 400,
    reason: "This isn't something we can switch on.",
    nextStep: "Go back to the Imports list.",
  },
  switch_unreadable: {
    status: 503,
    reason: "We couldn't check whether this is switched on.",
    nextStep: "Try again in a few minutes.",
  },
  import_reversal_off: {
    status: 409,
    reason: "Import reversal isn't available for your ministry right now.",
    nextStep: "Ask Asym when it will be available again.",
  },
  gates_missing: {
    status: 409,
    reason: "Some gates have no recorded evidence.",
    nextStep: "Record the evidence for each gate named here.",
  },
  import_reversal_needed: {
    status: 409,
    reason: "Import reversal is switched off for this ministry.",
    nextStep: "Switch import reversal on first.",
  },
  authority_lost: {
    status: 403,
    reason:
      "The person who confirmed or resumed this no longer has permission.",
    nextStep: "Ask someone with permission to resume the import.",
  },
  job_request_refused: {
    status: 409,
    reason: "This import can't continue with this request.",
    nextStep: "Refresh the page to see the latest version.",
  },
  operator_needed: {
    status: 403,
    reason: "Only a named Asym operator can change this.",
    nextStep: "Sign in as an Asym operator with your second factor.",
  },
  organization_unknown: {
    status: 404,
    reason: "No organization has this ID.",
    nextStep: "Check the ID.",
  },
  monitor_refused: {
    status: 403,
    reason: "This monitor isn't allowed to make this change.",
    nextStep: "Ask an Asym operator to make the change.",
  },
  binding_target_conflict: {
    status: 409,
    reason: "This source record is already linked to a different record.",
    nextStep: "Check which record it belongs to.",
  },
  no_real_carrier: {
    status: 409,
    reason: "Links to source records can't be used yet.",
    nextStep: "Ask Asym when this will be available.",
  },
  unexpected_failure: {
    status: 500,
    reason: "We couldn't finish this because of a problem on our side.",
    nextStep: "Try again in a few minutes.",
  },
  page_load_failed: {
    status: 500,
    reason: "This page couldn't load.",
    nextStep: "Go back to the Imports list.",
  },
  temporarily_unavailable: {
    status: 503,
    reason: "Data Tools isn't available right now.",
    nextStep: "Try again in a few minutes.",
  },
} as const satisfies Readonly<Record<string, Outcome>>;

export type OutcomeCode = keyof typeof OUTCOMES;

export const outcomeCode = z.custom<OutcomeCode>(
  (code) => isText(code) && Object.hasOwn(OUTCOMES, code),
);

export const FRESH_PROOF_REQUIRED =
  "FRESH_PROOF_REQUIRED" satisfies StaffRefusal;

const FRESH_PROOF_HEADERS = { "x-asym-fresh-proof": "required" };

export function refusal(code: OutcomeCode): ApiHttpError {
  const { status, reason, nextStep } = OUTCOMES[code];

  return new ApiHttpError(
    status,
    reason,
    code === "identity_check_needed" ? FRESH_PROOF_HEADERS : undefined,
    undefined,
    { safeOutcome: { code, nextStep } },
  );
}

export function returnedRefusal(response: Response): ApiHttpError {
  return new ApiHttpError(
    response.status,
    "The handler returned a refusal.",
    undefined,
    response.headers.has("x-asym-fresh-proof")
      ? FRESH_PROOF_REQUIRED
      : undefined,
  );
}
