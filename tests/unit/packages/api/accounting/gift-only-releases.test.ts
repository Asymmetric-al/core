import { describe, expect, it } from "vitest";

import {
  releaseDetailAnswerSchema,
  releaseListAnswerSchema,
} from "../../../../../packages/api/src/admin/accounting/releases-answer";
import {
  releaseDetailRow,
  releaseListRow,
} from "../../../../../packages/api/src/admin/accounting/releases-rows";

const gift = {
  id: "release",
  sequence: 1,
  period_start: "2026-04-01",
  currency: "usd",
  gift_count: 1,
  amount: 1000,
  reason: "Checked",
  released_at: "2026-04-11",
  released_by_name: null,
  review_sha256: "a".repeat(64),
};

const list = {
  outcome: "found",
  legal_entity_id: "entity",
  releases: [gift],
  next_before: null,
};

const detail = {
  ...gift,
  outcome: "found",
  legal_entity_id: "entity",
  policy_version: 2,
  mapping_version: 1,
  evidence_sha256: "b".repeat(64),
  gifts: [
    {
      posted_gift_id: "gift",
      contribution_id: null,
      entry_id: "entry",
      date: "2026-04-10",
      amount: 1000,
      returned: 0,
    },
  ],
  recorded: [],
};

const summary = {
  id: gift.id,
  sequence: gift.sequence,
  periodStart: gift.period_start,
  currency: gift.currency,
  giftCount: gift.gift_count,
  amount: gift.amount,
  reason: gift.reason,
  releasedAt: gift.released_at,
  releasedByName: null,
  reviewSha256: gift.review_sha256,
};

describe("releases from when only gifts could be released", () => {
  it("reads the same list from the earlier API and database", () => {
    const result = releaseListRow.parse(list);
    expect(result.releases[0]).toMatchObject({
      holds: "gifts",
      amount: 1000,
      giftCount: 1,
    });
    expect(
      releaseListAnswerSchema.parse({
        state: "found",
        list: { ...result, releases: [summary] },
      }),
    ).toEqual({ state: "found", list: result });
  });

  it("keeps the gift and its entry when the release has no newer totals", () => {
    const release = releaseDetailRow.parse(detail);

    const earlier = {
      ...summary,
      legalEntityId: "entity",
      policyVersion: 2,
      mappingVersion: 1,
      evidenceSha256: detail.evidence_sha256,
      gifts: release.gifts,
      recorded: [],
    };

    expect(release.gifts).toMatchObject([{ entryId: "entry", amount: 1000 }]);
    expect(release.money).toEqual([]);
    expect(
      releaseDetailAnswerSchema.parse({ state: "found", release: earlier }),
    ).toEqual({ state: "found", release });
    expect(
      releaseDetailAnswerSchema.safeParse({
        state: "found",
        release: { ...earlier, holds: "refunds" },
      }).success,
    ).toBe(false);
    expect(
      releaseDetailRow.safeParse({ ...detail, refund_totals: null }).success,
    ).toBe(false);
    expect(
      releaseDetailRow.safeParse({ ...detail, mapping_version: null }).success,
    ).toBe(false);
    expect(
      releaseDetailAnswerSchema.safeParse({
        state: "found",
        release: { ...earlier, mappingVersion: null },
      }).success,
    ).toBe(false);
  });

  it("accepts pre-settlement releases without money lines only for earlier kinds", () => {
    const before = {
      ...detail,
      holds: "gifts",
      refund_totals: null,
      cost_totals: null,
      payout_totals: null,
      refunds: [],
      costs: [],
      payouts: [],
      shortfalls: [],
    };

    const release = releaseDetailRow.parse(before);
    const { money, ...previous } = release;

    expect(money).toEqual([]);
    expect(
      releaseDetailAnswerSchema.parse({ state: "found", release: previous }),
    ).toEqual({ state: "found", release });
    expect(
      releaseDetailRow.safeParse({
        ...before,
        holds: "money",
        mapping_version: null,
      }).success,
    ).toBe(false);
    expect(
      releaseDetailAnswerSchema.safeParse({
        state: "found",
        release: { ...previous, holds: "money", mappingVersion: null },
      }).success,
    ).toBe(false);
  });
});
