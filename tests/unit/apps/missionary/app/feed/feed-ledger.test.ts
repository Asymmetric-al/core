import { describe, expect, it } from "vitest";

import {
  boundLedger,
  LEDGER_GONE_LIMIT,
  type Ledger,
} from "../../../../../../apps/missionary/app/feed/feed-model";

const hold = {
  words: {
    title: "Clinic",
    content: "<p>One</p>",
    post_type: "Update",
    visibility: "public",
    status: "draft",
    media: [],
  },
  changed: false,
} as Ledger["holds"][string];

describe("WP7 1e, issue 2850 item 31: the retained ledger does not grow for ever", () => {
  it("keeps the hold and the revision of the update open in the composer only: every other update's outcome is known from its row when it is opened again", () => {
    const ledger: Ledger = {
      holds: { open: hold, other: hold },
      revisions: { open: "r-open", other: "r-other", third: null },
      gone: [],
    };
    expect(boundLedger(ledger, "open")).toEqual({
      holds: { open: hold },
      revisions: { open: "r-open" },
      gone: [],
    });
    expect(boundLedger(ledger, null)).toEqual({
      holds: {},
      revisions: {},
      gone: [],
    });
  });

  it("keeps the most recent gone ids up to its limit, dropping the oldest", () => {
    const gone = Array.from(
      { length: LEDGER_GONE_LIMIT + 7 },
      (_, index) => `gone-${index}`,
    );
    const bounded = boundLedger({ holds: {}, revisions: {}, gone }, null);
    expect(bounded.gone).toHaveLength(LEDGER_GONE_LIMIT);
    expect(bounded.gone[0]).toBe("gone-7");
    expect(bounded.gone.at(-1)).toBe(`gone-${LEDGER_GONE_LIMIT + 6}`);
    expect(LEDGER_GONE_LIMIT).toBeGreaterThanOrEqual(20);
  });
});
