import { describe, expect, it } from "vitest";

import { entryDetailSchema } from "../../../../../packages/api/src/admin/accounting/entries-answer";
import { entryDetailRow } from "../../../../../packages/api/src/admin/accounting/entries-rows";

const source = {
  contribution_id: null,
  release_id: "release",
  release_sequence: 3,
};

const entry = {
  outcome: "found",
  legal_entity_id: "entity",
  entry_id: "entry",
  entry_date: "2026-04-03",
  entry_kind: "release",
  origin: "source_fact",
  amount: 1000,
  reason: null,
  reference: null,
  correction: null,
  corrects_entry_id: null,
  source,
  posted_at: "2026-04-04",
  posted_by_name: null,
  corrected_by: null,
  content_sha256: "a".repeat(64),
  funds: [],
  lines: [
    {
      ordinal: 1,
      account_number: "1000",
      account_name: "Bank",
      fund_name: "Books",
      toward_missionary: false,
      donor_restriction: "not_applicable",
      expense_function: null,
      activity_region: null,
      debit_amount: 1000,
      credit_amount: null,
    },
  ],
};

describe("reads from the books before reconciliation and refunds", () => {
  it("recognizes the original gift source without inventing evidence or a fund ID", () => {
    const shown = entryDetailRow.parse(entry);
    expect(shown.source).toMatchObject({
      event: "gift_posted",
      contributionId: null,
      releaseId: "release",
      releaseSequence: 3,
    });
    expect(shown.lines[0]).toMatchObject({
      fundId: null,
      restrictionKey: null,
      evidence: null,
    });

    const original = {
      contributionId: null,
      releaseId: "release",
      releaseSequence: 3,
    };

    expect(entryDetailSchema.parse({ ...shown, source: original })).toEqual(
      shown,
    );
    expect(
      entryDetailSchema.safeParse({
        ...shown,
        source: { ...original, event: "unsupported" },
      }).success,
    ).toBe(false);
  });

  it("accepts a gift event from before fees, payouts or processor settlements", () => {
    const shown = entryDetailRow.parse(entry);

    const previous = {
      contributionId: null,
      releaseId: "release",
      releaseSequence: 3,
      event: "gift_posted",
      giftEntryId: null,
      returnsEntryId: null,
      dates: null,
    };

    expect(entryDetailSchema.parse({ ...shown, source: previous })).toEqual(
      shown,
    );
    expect(shown.source).toMatchObject({
      cost: null,
      payout: null,
      dispute: null,
      money: null,
    });
    expect(
      entryDetailSchema.safeParse({
        ...shown,
        source: { ...previous, event: "money_settled" },
      }).success,
    ).toBe(false);
  });

  it("never reads a different source with missing or unknown event as an old gift", () => {
    for (const extra of [
      { event: "unsupported" },
      { returns_entry_id: "entry" },
      { money: null },
    ]) {
      expect(
        entryDetailRow.safeParse({ ...entry, source: { ...source, ...extra } })
          .success,
      ).toBe(false);
    }
  });
});
