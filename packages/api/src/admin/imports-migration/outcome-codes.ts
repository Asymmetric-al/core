import { z } from "zod";

import { ApiHttpError } from "../../shared/api-http-error";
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
  unexpected_failure: {
    status: 500,
    reason: "We couldn't finish this because of a problem on our side.",
    nextStep: "Try again in a few minutes.",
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

export function refusal(code: OutcomeCode): ApiHttpError {
  const { status, reason, nextStep } = OUTCOMES[code];

  return new ApiHttpError(status, reason, undefined, undefined, {
    safeOutcome: { code, nextStep },
  });
}
