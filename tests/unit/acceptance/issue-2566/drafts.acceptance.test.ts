import { expect, test } from "vitest";
import { latestChangeIn } from "../../../../packages/api/src/admin/imports-migration/import-history";
import { discardOf } from "../../../../packages/api/src/admin/imports-migration/import-list-words";
import { memoryWorld } from "../issue-2557/memory-world";
import { describeDrafts } from "./drafts-scenarios";

describeDrafts("#2566 two people on one draft", () => memoryWorld());

const due = "2027-03-15T04:30:00Z";

test.each([
  ["2027-03-08T04:29:59.999Z", null],
  ["2027-03-08T04:30:00Z", "in 8 days"],
  ["2027-03-08T05:00:00Z", "in 7 days"],
  ["2027-03-14T04:59:59Z", "in 2 days"],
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
  ["2027-11-01T04:30:00Z", "in 6 days"],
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

test.each([
  ["2027-01-07T04:00:00Z", "in 3 days"],
  ["2027-01-08T04:00:00Z", "in 2 days"],
  ["2027-01-08T04:45:00Z", "in 2 days"],
  ["2027-01-08T05:01:00Z", "tomorrow"],
  ["2027-01-09T05:00:00Z", "today"],
])("counts days to a discard late in the evening at %s", (now, relative) => {
  const notice = discardOf(
    { discard_at: "2027-01-10T04:30:00Z" },
    "America/New_York",
    new Date(now),
  );

  expect(notice).toMatchObject({
    when: "9 Jan 2027, 23:30 Eastern Standard Time",
    relative,
  });
});

const by = (name: string | null, yours = false) => ({
  name,
  yours,
  first_at: "2027-01-08T12:00:00Z",
  last_at: "2027-01-08T13:31:00Z",
});

const noticeOf = (rows: Parameters<typeof latestChangeIn>[0]) =>
  latestChangeIn(rows, "UTC", "2027-01-08T14:00:00Z");

test.each([
  [
    { ...by(null), kind: "draft_expired" as const },
    "Asym discarded this draft after 14 days without changes.",
  ],
  [
    { ...by("Ada Moss"), kind: "draft_discarded" as const },
    "Ada Moss discarded this draft at 13:31.",
  ],
  [
    { ...by(null), kind: "draft_discarded" as const },
    "A colleague discarded this draft at 13:31. Name not available.",
  ],
  [
    { ...by("Ada Moss", true), kind: "draft_discarded" as const },
    "You discarded this draft at 13:31.",
  ],
])("says that the draft was discarded, and by whom: %j", (last, happened) => {
  expect(
    noticeOf([
      { ...by("Ben Okoro"), kind: "columns_saved", revision: 5 },
      { ...last, revision: 6 },
    ]),
  ).toEqual({
    revision: 6,
    changedAt: "2027-01-08T13:31:00Z",
    happened,
    nextStep: "Start a new import.",
  });
});

test.each([
  "held_rows_left_out",
  "held_rows_brought_in",
  "check_asked",
] as const)(
  "names the person who changed the import, and not the one behind %s",
  (kind) => {
    expect(
      noticeOf([
        { ...by("Ben Okoro"), kind: "import_resumed", revision: 10 },
        { ...by("Ben Okoro"), kind: "import_stop_asked", revision: 11 },
        { ...by("Ada Moss"), kind, revision: 11 },
      ]),
    ).toMatchObject({
      revision: 11,
      happened: "Ben Okoro changed this at 13:31.",
      nextStep: "Reload to see their changes.",
    });
  },
);
