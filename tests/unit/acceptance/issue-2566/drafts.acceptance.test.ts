import { expect, test } from "vitest";
import { discardOf } from "../../../../packages/api/src/admin/imports-migration/import-list-words";
import { memoryWorld } from "../issue-2557/memory-world";
import { describeDrafts } from "./drafts-scenarios";

describeDrafts("#2566 two people on one draft", () => memoryWorld());

const due = "2027-03-15T04:30:00Z";

test.each([
  ["2027-03-08T04:29:59.999Z", null],
  ["2027-03-08T04:30:00Z", "in 7 days"],
  ["2027-03-14T04:59:59Z", "in 24 hours"],
  ["2027-03-14T05:00:00Z", "tomorrow"],
  ["2027-03-15T04:29:59Z", "today"],
  [due, "due now"],
  ["2027-03-16T04:29:59Z", "due now"],
])(
  "shows the discard time across the spring clock change at %s",
  (now, relative) => {
    const notice = discardOf(
      { discard_at: due },
      "America/New_York",
      new Date(now),
    );

    expect(notice).toEqual(
      relative === null
        ? null
        : {
            state: "due",
            when: "15 Mar 2027, 00:30 Eastern Daylight Time",
            relative,
            rows: null,
          },
    );
  },
);

test.each([
  ["2027-11-01T04:29:59.999Z", null],
  ["2027-11-01T04:30:00Z", "in 7 days"],
  ["2027-11-07T03:59:59Z", "tomorrow"],
  ["2027-11-07T04:00:00Z", "today"],
  ["2027-11-08T04:30:00Z", "due now"],
])(
  "keeps the ministry's calendar day across the autumn clock change at %s",
  (now, relative) => {
    const notice = discardOf(
      { discard_at: "2027-11-08T04:30:00Z" },
      "America/New_York",
      new Date(now),
    );

    expect(notice?.relative ?? null).toBe(relative);
  },
);
