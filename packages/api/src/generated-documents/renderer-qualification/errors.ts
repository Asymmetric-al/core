export type QualificationHarnessErrorCode =
  | "candidate_ineligible_for_remediation"
  | "candidate_unknown"
  | "case_unknown"
  | "charter_digest_mismatch"
  | "charter_identity_conflict"
  | "charter_invalid"
  | "evidence_append_conflict"
  | "held_back_access_invalid"
  | "held_back_access_not_ready"
  | "initial_submission_missing"
  | "remediation_budget_exceeded"
  | "remediation_cycle_limit"
  | "remediation_cycle_missing"
  | "remediation_incomplete"
  | "role_forbidden"
  | "submission_already_sealed"
  | "submission_invalid";

export class QualificationHarnessError extends Error {
  readonly code: QualificationHarnessErrorCode;

  constructor(code: QualificationHarnessErrorCode, message: string) {
    super(message);
    this.name = "QualificationHarnessError";
    this.code = code;
  }
}
