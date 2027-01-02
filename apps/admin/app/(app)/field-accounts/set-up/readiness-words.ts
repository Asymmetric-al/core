const SCHEDULES = new Map([
  [
    "no_reviewed_schedule",
    "Ask your records reviewer to approve a records schedule in Settings.",
  ],
  [
    "choice_not_supported",
    "Ask your records reviewer to replace a choice that this start can’t support.",
  ],
  [
    "schedule_review_due",
    "Ask your records reviewer to renew the records schedule in Settings.",
  ],
]);

const ORGANIZATION = new Map([
  [
    "opening_missing",
    "Prepare an opening from zero under Your setup. Earlier balances still need protected files, checked imports and safeguards for the people named.",
  ],
  [
    "comparison_missing",
    "Compare every account with Giving under Try and compare.",
  ],
  [
    "shadow_differs",
    "Resolve the differences shown under Try and compare, then compare again.",
  ],
  ["sources_changed", "Giving changed. Check the new gifts and compare again."],
  [
    "links_changed",
    "A link to a fund or worker changed. Check the links and compare again.",
  ],
  [
    "shadow_not_current",
    "The comparison changed. Finish the latest comparison and review it here.",
  ],
  [
    "manifest_not_current",
    "The opening changed. Check Your setup and compare again.",
  ],
  [
    "manifest_differs",
    "The evidence for the opening changed. Review Your setup again.",
  ],
  [
    "plan_changed",
    "What this start covers has changed. Check the accounts, first day, sources and missionary view.",
  ],
  [
    "policy_changed",
    "The rules for these accounts changed. Check the cycle and compare again.",
  ],
  [
    "readers_changed",
    "Who can see support has changed. Check access before saving another review.",
  ],
  [
    "publication_changed",
    "Finance saved a missionary view after this review. Check what missionaries will see and save a new review, even if the choice is the same.",
  ],
  [
    "authority_changed",
    "Your authority changed. Ask an administrator to check your assignment.",
  ],
  [
    "records_rules_changed",
    "The records rules for this start changed. Review them before saving again.",
  ],
  [
    "obligations_changed",
    "An earlier obligation changed. Ask Finance to check it.",
  ],
  ["already_started", "These accounts have started. There is no second start."],
  [
    "earlier_support",
    "Check earlier support under Your setup. It can’t be left out.",
  ],
  [
    "gift_not_posted",
    "Check unfinished gifts in Giving and review the first day again.",
  ],
  [
    "payment_open",
    "Ask Finance to resolve earlier payments and review the first day again.",
  ],
  [
    "reimbursement_paid",
    "A reimbursement predates the opening. Ask Finance to review the first day.",
  ],
  [
    "time_zone_missing",
    "Ask an administrator to set the legal entity’s time zone.",
  ],
  ["day_not_begun", "Wait for the first day in this legal entity’s time zone."],
]);

const AUTOMATIC = new Map([
  [
    "release_evidence_missing",
    "Asym must verify this release before live use. Checks cover access, separation between organizations, financial rules, workload, accessibility, monitoring, restore and recovery.",
  ],
  [
    "production_shadow_missing",
    "Asym still needs an authorized comparison of every account with live records.",
  ],
  [
    "integrity_evidence_missing",
    "Asym must connect the checks on the books for this start.",
  ],
  ["integrity_not_proved", "Asym must finish a current check of the books."],
  [
    "integrity_case_open",
    "Asym must resolve an open question about these books and check again.",
  ],
  [
    "obligation_proof_missing",
    "Asym must verify how earlier obligations carry forward. They still stand.",
  ],
  [
    "environment_changed",
    "Asym can’t verify where this comparison ran. Ask support to check before comparing again.",
  ],
  [
    "readers_missing",
    "Asym couldn’t check who can see support. Ask support to check access.",
  ],
  [
    "policy_missing",
    "Asym couldn’t verify the rules for these accounts. Ask support to check them.",
  ],
  [
    "generation_changed",
    "Asym updated the software or the way it stores records. Review the new checks.",
  ],
  ["rules_changed", "Asym’s counting rules changed. Compare again."],
  [
    "review_changed",
    "The earlier review no longer fits this request. Check these answers and save your own review.",
  ],
]);

export const needsMoreThanRecords = (code: string) => !SCHEDULES.has(code);

export function checkGroups(codes: string[]) {
  const groups = {
    automatic: new Set<string>(),
    organization: new Set<string>(),
    qualified: new Set<string>(),
  };

  for (const code of codes) {
    const schedule = SCHEDULES.get(code);
    const choice = ORGANIZATION.get(code);

    if (schedule) {
      groups.qualified.add(schedule);
    } else if (choice) {
      groups.organization.add(choice);
    } else {
      groups.automatic.add(
        AUTOMATIC.get(code) ??
          "Asym couldn’t verify the opening. Review Your setup and ask support to check the evidence.",
      );
    }
  }

  return groups;
}
