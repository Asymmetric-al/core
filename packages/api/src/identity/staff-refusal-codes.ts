export const STAFF_REFUSAL_CODES = [
  "SESSION_EXPIRED",
  "FRESH_PROOF_REQUIRED",
] as const;

export type StaffRefusal = (typeof STAFF_REFUSAL_CODES)[number];
