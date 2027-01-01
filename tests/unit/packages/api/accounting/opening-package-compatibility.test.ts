import { describe, expect, it } from "vitest";

import { openingPackageSchema } from "../../../../../packages/api/src/admin/accounting/opening-package";
import { openingPackageArgument } from "../../../../../packages/api/src/admin/accounting/opening-rows";

const line = {
  account: "3100",
  fundId: null,
  balance: -1000,
  closingBalance: null,
  source: null,
  reason: null,
  purpose: "Books",
  endsOn: "2030-12-31",
  perpetual: false,
  giftId: null,
  giftReference: null,
  fileId: null,
};

const save = (fields: { dateAlone?: boolean | null }) =>
  openingPackageSchema.parse({
    oldBooksAfterOpening: null,
    lines: [{ ...line, ...fields }],
  });

describe("the effect of an opening restriction's end date", () => {
  it("keeps a missing choice out of a command from the previous version", () => {
    const original = save({});
    expect(original.lines).toEqual([line]);
    expect(openingPackageArgument(original).lines[0]).not.toHaveProperty(
      "date_alone",
    );
  });

  it.each([true, false, null])(
    "keeps an explicit %s when saving the line",
    (dateAlone) => {
      const original = save({ dateAlone });
      expect(openingPackageArgument(original).lines[0]).toHaveProperty(
        "date_alone",
        dateAlone,
      );
    },
  );
});
