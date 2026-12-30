// The database suite checks the command result. The route suite checks
// the response that Playwright uses when another staff member resolves a case.
export const resolvedMoveFailure = {
  status: "failed",
  code: "resolved_confirmation_required",
  message:
    "This conversation is resolved. Confirm that you want to move closed work.",
} as const;

export const resolvedMoveRefusal = {
  status: 409,
  headers: { "x-asym-route-refusal": "1" },
  json: {
    status: resolvedMoveFailure.status,
    code: resolvedMoveFailure.code,
    error: resolvedMoveFailure.message,
  },
} as const;
