import { z } from "zod";

import type { SharedContributionGiverInput } from "./row-contract";

export const CONTRIBUTION_GIVER_COLUMNS =
  "is_anonymous, giver_withheld, pledge_linked, intake_first_name, intake_last_name, intake_email";

export const contributionGiverColumnsSchema = z.object({
  is_anonymous: z.boolean().nullish(),
  giver_withheld: z.boolean().nullish(),
  pledge_linked: z.boolean().nullish(),
  intake_first_name: z.string().nullish(),
  intake_last_name: z.string().nullish(),
  intake_email: z.string().nullish(),
});

export type ContributionGiverColumns = z.infer<
  typeof contributionGiverColumnsSchema
>;

function trimmed(value: string | null | undefined): string | null {
  return value?.trim() || null;
}

export function contributionGiverFromColumns(
  row: ContributionGiverColumns,
): SharedContributionGiverInput {
  const withheld = row.giver_withheld !== false;

  const contact = withheld
    ? null
    : {
        firstName: trimmed(row.intake_first_name),
        lastName: trimmed(row.intake_last_name),
        email: trimmed(row.intake_email),
      };

  return {
    isAnonymous: row.is_anonymous !== false,
    withheld,
    pledgeLinked: row.pledge_linked === true,
    intakeContact:
      contact && (contact.firstName || contact.lastName || contact.email)
        ? contact
        : null,
  };
}
