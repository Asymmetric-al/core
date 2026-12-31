import { shownTermsContact } from "../../../../packages/api/src/donate/guest/fund-terms";
import type { ShownTerms } from "../../../../packages/api/src/donate/guest/fund-terms";

export type Shown =
  | { fundId: string; digest: string }
  | { missionary: true; digest: string; lines: readonly number[] };

export const pageSends = (shown: readonly Shown[] = []): ShownTerms => {
  const statement = shown.find((terms) => "missionary" in terms);

  return {
    fundTerms: shown.flatMap((terms) =>
      "fundId" in terms ? [{ fundId: terms.fundId, digest: terms.digest }] : [],
    ),
    ...(statement && {
      missionaryTerms: {
        digest: statement.digest,
        lines: [...statement.lines],
      },
    }),
  };
};

export const termsContact = (shown?: readonly Shown[]) =>
  shownTermsContact(pageSends(shown));
