import { describe, expect, it } from "vitest";

import {
  historySchema,
  historyView,
  latestChangeIn,
  whyBuiltAgain,
} from "../../../../packages/api/src/admin/imports-migration/import-history";

const ZONE = "Asia/Bangkok";

const entry = (
  kind: string,
  minute: number,
  {
    name = "Ana Field",
    revision = 9,
  }: { readonly name?: string | null; readonly revision?: number } = {},
) => ({
  kind,
  name,
  yours: false,
  first_at: `2027-03-04T08:${minute}:00.000Z`,
  last_at: `2027-03-04T08:${minute}:00.000Z`,
  revision,
});

const REVERSED = [
  entry("reversal_prepare", 20),
  entry("reversal_confirm", 21, { name: "Jo Rivers" }),
  entry("reversal_stop", 22),
  entry("reversal_resume", 23, { name: null }),
  entry("reversal_finish", 24, { name: "Jo Rivers" }),
];

describe("#2607 the history of an import whose reversal ran", () => {
  it("names each step of the import reversal with its person and time", () => {
    const rows = historySchema.parse([
      entry("import_confirmed", 12, { revision: 8 }),
      ...REVERSED,
    ]);

    expect(
      historyView(rows, ZONE, []).map(({ did, who, at }) => [did, who, at]),
    ).toEqual([
      ["Finished the import reversal", "Jo Rivers", "2027-03-04T08:24:00.000Z"],
      [
        "Resumed the import reversal",
        "Name not available",
        "2027-03-04T08:23:00.000Z",
      ],
      ["Stopped the import reversal", "Ana Field", "2027-03-04T08:22:00.000Z"],
      [
        "Confirmed the import reversal",
        "Jo Rivers",
        "2027-03-04T08:21:00.000Z",
      ],
      [
        "Started to prepare an import reversal",
        "Ana Field",
        "2027-03-04T08:20:00.000Z",
      ],
      ["Confirmed the import", "Ana Field", "2027-03-04T08:12:00.000Z"],
    ]);
  });

  it("doesn't call a step of the import reversal a change of the import", () => {
    const own = historySchema.parse([
      entry("plan_built", 11, { revision: 7 }),
      entry("import_confirmed", 12, { revision: 8 }),
    ]);

    const reversed = historySchema.parse([
      entry("plan_built", 11, { revision: 7 }),
      entry("import_confirmed", 12, { revision: 8 }),
      ...REVERSED,
    ]);

    const now = "2027-03-04T09:00:00.000Z";

    expect(latestChangeIn(reversed, ZONE, now)).toEqual(
      latestChangeIn(own, ZONE, now),
    );
    expect(whyBuiltAgain(reversed)).toBe(whyBuiltAgain(own));
  });
});
