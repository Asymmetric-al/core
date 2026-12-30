import { describe, expect, it } from "vitest";
import { z } from "zod";

import { openingReviewAnswerSchema } from "../../../../../packages/api/src/admin/accounting/opening-answer";
import { openingReviewRow } from "../../../../../packages/api/src/admin/accounting/opening-rows";

function reviewOf(flags: Record<string, boolean>, reason: string) {
  const ordinary = reason === "dispute_not_carried";

  return openingReviewRow.parse({
    outcome: "found",
    legal_entity_id: "home",
    preparation: 1,
    content_sha256: "a".repeat(64),
    state: "open",
    attested: false,
    saved_at: "2026-01-05T09:00:00Z",
    saved_by_name: null,
    outside_books: "none",
    old_books_after_opening: null,
    entry_id: null,
    findings: [{ reason, amount: 1000 }],
    lines: [],
    funds: [],
    fund_choices: [],
    files: [],
    gifts_before: [],
    open_disputes: [
      {
        gift_id: "gift",
        reference: "G101",
        gift_date: "2025-11-03",
        amount: 1000,
        beyond: 0,
        unrecorded: false,
        parts: [
          {
            fund_id: ordinary ? "wells" : null,
            fund_name: ordinary ? "Wells" : null,
            amount: 1000,
            carried: 0,
            ...flags,
          },
        ],
      },
    ],
    version: 1,
    versions: [],
  });
}

describe("AL-3702: opening drafts across the change to program funds", () => {
  it.each([
    {
      row: "of_one_worker",
      field: "ofOneWorker",
      reason: "fund_of_one_worker",
    },
    {
      row: "without_program_fund",
      field: "withoutProgramFund",
      reason: "dispute_without_program_fund",
    },
  ])(
    "reads ordinary and blocked shares reported by $row",
    ({ row, field, reason }) => {
      for (const blocked of [false, true]) {
        const finding = blocked ? reason : "dispute_not_carried";

        const review = reviewOf({ [row]: blocked }, finding);

        const answer = openingReviewAnswerSchema.parse({
          state: "found",
          review: { ...review, filesCanBeAdded: false },
        });

        expect(answer).toMatchObject({
          state: "found",
          review: { findings: [{ reason: finding, amount: 1000 }] },
        });
        expect(review.openDisputes[0]?.parts).toEqual([
          {
            fundId: blocked ? null : "wells",
            fundName: blocked ? null : "Wells",
            amount: 1000,
            carried: 0,
            [field]: blocked,
          },
        ]);
      }
    },
  );

  it("rejects missing or conflicting fund information", () => {
    expect(() => reviewOf({}, "dispute_not_carried")).toThrow(z.ZodError);
    expect(() =>
      reviewOf(
        { without_program_fund: false, of_one_worker: true },
        "fund_of_one_worker",
      ),
    ).toThrow(z.ZodError);
  });
});
