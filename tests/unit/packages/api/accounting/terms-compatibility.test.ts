import { describe, expect, it } from "vitest";

import {
  termsChoicesSchema,
  termsDecisionSchema,
} from "../../../../../packages/api/src/admin/accounting/terms-answer";
import { decisionRow } from "../../../../../packages/api/src/admin/accounting/terms-rows";

const row = {
  version: 1,
  donor_restriction: "with_donor_restrictions",
  support_condition: "unconditional",
  held_as: "own",
  reason: "The words name one use.",
  decided_at: "2026-04-03",
  decided_by_name: null,
};

const earlier = {
  version: 1,
  donorRestriction: "with_donor_restrictions",
  supportCondition: "unconditional",
  heldAs: "own",
  reason: row.reason,
  reasonKeptBack: false,
  decidedAt: row.decided_at,
  decidedByName: null,
};

const draft = {
  donorRestriction: earlier.donorRestriction,
  supportCondition: earlier.supportCondition,
  heldAs: earlier.heldAs,
};

describe("a donor terms draft", () => {
  it("keeps all three answers without adding unknown fields on the earlier form", () => {
    expect(termsChoicesSchema.parse(draft)).toStrictEqual(draft);
  });

  it("preserves the ending pair on the later form", () => {
    const dated = { ...draft, endsBy: "date", endsOn: "2027-04-03" };
    expect(termsChoicesSchema.parse(dated)).toStrictEqual(dated);
  });
});

describe("the end of a donor restriction on a saved decision", () => {
  it("reads earlier decisions without an ending or a withheld reason", () => {
    const decision = decisionRow.parse(row);
    expect(decision).toStrictEqual(earlier);
    const { reasonKeptBack: _flag, ...original } = earlier;
    expect(termsDecisionSchema.parse(original)).toStrictEqual(earlier);
  });

  it("keeps a reason that names a missionary withheld on earlier decisions", () => {
    const decision = decisionRow.parse({
      ...row,
      reason: null,
      reason_kept_back: true,
    });

    expect(termsDecisionSchema.parse(decision)).toStrictEqual({
      ...earlier,
      reason: null,
      reasonKeptBack: true,
    });
  });

  it.each([
    [null, null],
    ["purpose", null],
    ["date", "2027-04-03"],
    ["purpose_and_date", "2027-04-03"],
  ])("retains both fields for %s and %s", (endsBy, endsOn) => {
    const decision = decisionRow.parse({
      ...row,
      ends_by: endsBy,
      ends_on: endsOn,
    });

    expect(termsDecisionSchema.parse(decision)).toStrictEqual({
      ...earlier,
      endsBy,
      endsOn,
    });
  });

  it.each([
    [{ ends_by: null }, { endsBy: null }],
    [{ ends_on: null }, { endsOn: null }],
    [
      { ends_by: "unknown", ends_on: null },
      { endsBy: "unknown", endsOn: null },
    ],
    [
      { ends_by: "date", ends_on: null },
      { endsBy: "date", endsOn: null },
    ],
    [
      { ends_by: "purpose", ends_on: "2027-04-03" },
      { endsBy: "purpose", endsOn: "2027-04-03" },
    ],
    [
      { ends_by: "date", ends_on: "2027-02-30" },
      { endsBy: "date", endsOn: "2027-02-30" },
    ],
  ])("rejects a partial or malformed choice %j", (fields, values) => {
    expect(termsChoicesSchema.safeParse({ ...draft, ...values }).success).toBe(
      false,
    );
    expect(
      decisionRow.pipe(termsDecisionSchema).safeParse({ ...row, ...fields })
        .success,
    ).toBe(false);
    expect(
      termsDecisionSchema.safeParse({ ...earlier, ...values }).success,
    ).toBe(false);
  });
});
