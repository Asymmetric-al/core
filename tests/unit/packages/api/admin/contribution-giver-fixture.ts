import type { SharedContributionGiverInput } from "../../../../../packages/api/src/admin/contribution-shared";

export function shownGiver(
  overrides: Partial<SharedContributionGiverInput> = {},
): SharedContributionGiverInput {
  return {
    isAnonymous: false,
    withheld: false,
    pledgeLinked: false,
    intakeContact: null,
    ...overrides,
  };
}
