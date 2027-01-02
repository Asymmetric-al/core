import { openingReviewSchema } from "@asym/api/admin/accounting/opening-answer";
import { expect, test } from "vitest";

import { findingWords } from "../../../../../apps/admin/app/(app)/accounting/opening-words";

test("explains an opening that would make a Fund lend to itself", () => {
  const finding = openingReviewSchema.shape.findings.element.parse({
    reason: "fund_loans_unmatchable",
    fundId: "general",
    amount: null,
    line: null,
    reference: null,
  });

  expect(findingWords(finding, () => "General")).toBe(
    "General: Check what this fund lent and borrowed. The amounts would have the fund lending to itself.",
  );
});
