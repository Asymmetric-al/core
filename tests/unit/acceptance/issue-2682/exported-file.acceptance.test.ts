import { describe, expect, it } from "vitest";

import { readFile, withoutOldGifts } from "./exported-file";

const fileOf = (...rows: [string, number, number][]) =>
  [
    '"label","net_amount_cents","gift_count","currency"',
    ...rows.map(
      ([giver, cents, gifts]) => `"${giver}","${cents}","${gifts}","USD"`,
    ),
  ].join("\r\n");

const THEIRS = fileOf(
  ["Grace Giver", 2_498_500, 1000],
  ["Ada Giver", 12_000, 1],
);

const during = (cents: number, gifts: number) =>
  withoutOldGifts(
    fileOf(
      ["Grace Giver", 2_498_500, 1000],
      ["Old Giver", cents, gifts],
      ["Ada Giver", 12_000, 1],
    ),
    40,
  );

describe("the neighbour's file while old gifts come in", () => {
  it("is the same file once the gifts that have come in so far are left out", () => {
    expect(withoutOldGifts(THEIRS, 40)).toBe(THEIRS);
    expect(during(2500, 1)).toBe(THEIRS);
    expect(during(100_000, 40)).toBe(THEIRS);
    expect(readFile(THEIRS)).toEqual([
      "Grace Giver 2498500 1000",
      "Ada Giver 12000 1",
    ]);
  });

  it("keeps old gifts that cannot be right", () => {
    expect(readFile(during(102_500, 41))).toContain("Old Giver 102500 41");
    expect(readFile(during(99_999, 40))).toContain("Old Giver 99999 40");
    expect(readFile(during(0, 0))).toContain("Old Giver 0 0");
    expect(
      readFile(
        withoutOldGifts(
          fileOf(["Old Giver", 2500, 1], ["Old Giver", 2500, 1]),
          40,
        ),
      ),
    ).toEqual(["Old Giver 2500 1"]);
  });

  it("is never our file, nor theirs with one of our givers in it", () => {
    const ours = fileOf(["Ada Giver", 3500, 2], ["Cleo Giver", 750, 1]);
    const mixed = `${THEIRS}\r\n"Cleo Giver","750","1","USD"`;

    expect(readFile(withoutOldGifts(ours, 40))).toEqual([
      "Ada Giver 3500 2",
      "Cleo Giver 750 1",
    ]);
    expect(readFile(withoutOldGifts(mixed, 40))).toContain("Cleo Giver 750 1");
  });
});
