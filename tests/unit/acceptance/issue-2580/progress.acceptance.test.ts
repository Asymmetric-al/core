import { describe, expect, it } from "vitest";
import { z } from "zod";

import { importAnswer } from "../../../../packages/api/src/admin/imports-migration/import-answers";
import { progressOf } from "../../../../packages/api/src/admin/imports-migration/import-progress";
import { DATA_TOOLS_STRINGS } from "../issue-2545/data-tools-strings";

type Seen = Parameters<typeof progressOf>[0];

type Code = Seen["status"]["code"];

const PLAN = { new: 12_000, updates: 0 };

const NOTHING = {
  written: 0,
  notWritten: 0,
  filledIn: 0,
  notFilledIn: 0,
  kept: 0,
};

const seen = (
  code: Code,
  outcomes: Partial<Seen["outcomes"]> = {},
  plan: Seen["plan"] = PLAN,
): Seen => ({
  status: { code },
  confirmed: true,
  plan,
  outcomes: { ...NOTHING, ...outcomes },
});

describe("#2580 the progress of an import", () => {
  it.each([
    ["waiting_to_start", 0, "0 of 12,000 rows finished"],
    ["importing", 3000, "Saving 3,000 of 12,000 rows"],
    ["stopping", 3000, "3,000 of 12,000 rows finished"],
    ["done", 12_000, "12,000 of 12,000 rows finished"],
    ["needs_attention", 3000, "3,000 of 12,000 rows finished"],
    ["stopped", 0, "0 of 12,000 rows finished"],
    ["failed", 0, "0 of 12,000 rows finished"],
  ] as const)("says for %s what is done", (code, written, words) => {
    expect(progressOf(seen(code, { written }))).toEqual({
      done: written,
      rows: 12_000,
      words,
    });
  });

  it("counts every row that has its result, and only the rows of the plan", () => {
    expect(
      progressOf(
        seen(
          "importing",
          {
            written: 40,
            notWritten: 3,
            filledIn: 20,
            notFilledIn: 2,
            kept: 5,
          },
          { new: 100, updates: 50 },
        ),
      ),
    ).toEqual({ done: 70, rows: 150, words: "Saving 70 of 150 rows" });
  });

  it("counts only the original work when held rows are reviewed later", () => {
    expect(
      progressOf(
        seen(
          "done",
          { written: 2, filledIn: 2, notFilledIn: 1, kept: 1, inReview: 2 },
          { new: 2, updates: 2 },
        ),
      ),
    ).toEqual({ done: 4, rows: 4, words: "4 of 4 rows finished" });
  });

  it("uses the singular for one row", () => {
    expect(
      progressOf(seen("importing", {}, { new: 1, updates: 0 })).words,
    ).toBe("Saving 0 of 1 row");
  });

  it.each([
    ["before Confirm", { ...seen("checking_file"), confirmed: false }],
    ["without a plan", seen("failed", {}, null)],
    ["with no row to save", seen("done", {}, { new: 0, updates: 0 })],
  ] as const)("names no count %s", (_, view) => {
    expect(progressOf(view).words).toBeUndefined();
  });
});

describe("#2580 never an estimate of time", () => {
  const ESTIMATE =
    /\b(?:about|around|almost|estimated?|remaining|left)\b.{0,20}\b(?:seconds?|minutes?|hours?)\b|\b(?:seconds?|minutes?|hours?) (?:left|remaining|to go)\b|\btime left\b|\bETA\b/iu;

  it("recognizes one", () => {
    for (const words of ["About 5 minutes left", "2 hours remaining", "ETA"]) {
      expect(words).toMatch(ESTIMATE);
    }
  });

  it("is in no sentence of Data Tools", () => {
    expect(
      DATA_TOOLS_STRINGS.filter(({ text }) => ESTIMATE.test(text)),
    ).toEqual([]);
  });

  it("is in no field that the page receives", () => {
    expect(
      Object.keys(z.toJSONSchema(importAnswer).properties ?? {}).filter((key) =>
        /estimat|remaining|eta$|duration|speed/iu.test(key),
      ),
    ).toEqual([]);
  });
});
