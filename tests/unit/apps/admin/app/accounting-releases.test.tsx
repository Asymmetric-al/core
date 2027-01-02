// @vitest-environment jsdom
import {
  act,
  cleanup,
  configure,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { inDollars } from "../../../../../apps/admin/app/(app)/accounting/amounts";
import {
  inMoney,
  statesOf,
} from "../../../../../apps/admin/app/(app)/accounting/release-words";
import { Releases } from "../../../../../apps/admin/app/(app)/accounting/releases";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import {
  LEFT_OUT_REASONS,
  RELEASE_BLOCKED,
  RELEASE_CHANGED,
} from "../../../../../packages/api/src/admin/accounting/releases-answer";
import type {
  RecordedLine,
  ReleaseDetail,
  ReleaseReview,
  ReleaseSummary,
  ReviewedGift,
} from "../../../../../packages/api/src/admin/accounting/releases-answer";
import type { EntryDetail } from "../../../../../packages/api/src/admin/accounting/entries-answer";
import { ENTITY } from "./accounting-chart-fixture";

configure({ asyncUtilTimeout: 10_000 });

const ROUTE = "/api/admin/accounting/releases";

const REASON = "What did you check?";

const SHA = "a".repeat(64);

const OTHER_SHA = "b".repeat(64);

const FUND = "Water wells";

const gift = (
  place: number,
  amount: number,
  extra: Partial<ReviewedGift> = {},
): ReviewedGift => ({
  postedGiftId: `posted-${place}`,
  contributionId: `gift-${place}`,
  state: "in",
  reason: null,
  inTheWay: null,
  date: `2026-01-0${place}`,
  amount,
  currency: "usd",
  returned: 0,
  ...extra,
});

const line = (
  side: "debit" | "credit",
  amount: number,
  gifts: string[],
): RecordedLine => ({
  side,
  accountRole: side === "debit" ? "processor_clearing" : "contribution_income",
  account:
    side === "debit"
      ? { accountId: "one", number: "1100", name: "Clearing" }
      : { accountId: "two", number: "4000", name: "Contributions" },
  fundId: "fund-one",
  fundName: FUND,
  donorRestriction: side === "debit" ? null : "with_donor_restrictions",
  purpose: side === "debit" ? null : "gift",
  amount,
  gifts,
});

const tally = (gifts = 0, amount = 0) => ({ gifts, amount });

const REVIEW: ReleaseReview = {
  legalEntityId: ENTITY,
  openingDate: "2026-01-01",
  limit: 100,
  lineLimit: 200,
  stoppedBy: null,
  mayRelease: true,
  months: [
    { periodStart: "2026-01-01", state: "open", posted: 3, released: 0 },
    { periodStart: "2026-02-01", state: "open", posted: 1, released: 0 },
  ],
  beforeOpening: 2,
  periodStart: "2026-01-01",
  periodState: "open",
  source: {
    status: "ready",
    provedAt: "2026-01-20T10:00:00Z",
    validUntil: null,
  },
  policyVersion: 2,
  mappingVersion: 1,
  mappingPolicyVersion: 1,
  totals: [
    {
      currency: "usd",
      posted: tally(3, 9500),
      released: tally(),
      included: tally(2, 7500),
      leftOut: tally(1, 2000),
      elsewhere: tally(),
    },
  ],
  blocks: [],
  gifts: [
    gift(1, 5000),
    gift(2, 2500),
    gift(3, 2000, { state: "waits", reason: "contribution_not_confirmed" }),
  ],
  recorded: [
    line("debit", 7500, ["posted-1", "posted-2"]),
    line("credit", 7500, ["posted-1", "posted-2"]),
  ],
  reviewSha256: SHA,
  nextAfter: null,
};

const MADE: ReleaseSummary = {
  id: "release-one",
  sequence: 1,
  holds: "gifts",
  refundTotals: null,
  costTotals: null,
  payoutTotals: null,
  periodStart: "2026-01-01",
  currency: "usd",
  giftCount: 2,
  amount: 7500,
  reason: "All checked.",
  releasedAt: "2026-02-03T10:00:00Z",
  releasedByName: "Ada Finance",
  reviewSha256: SHA,
};

const DETAIL: ReleaseDetail = {
  ...MADE,
  legalEntityId: ENTITY,
  policyVersion: 2,
  mappingVersion: 1,
  evidenceSha256: OTHER_SHA,
  gifts: [
    {
      postedGiftId: "posted-1",
      contributionId: "gift-1",
      entryId: "entry-1",
      date: "2026-01-01",
      amount: 5000,
      returned: 1500,
    },
    {
      postedGiftId: "posted-2",
      contributionId: "gift-2",
      entryId: "entry-2",
      date: "2026-01-02",
      amount: 2500,
      returned: 0,
    },
  ],
  refunds: [],
  costs: [],
  payouts: [],
  money: [],
  shortfalls: [],
  recorded: REVIEW.recorded,
};

const LINE = {
  fundId: null,
  fundName: FUND,
  restrictionKey: null,
  towardMissionary: false,
  expenseFunction: null,
  activityRegion: null,
  evidence: null,
};

const ENTRY: EntryDetail = {
  entryId: "entry-1",
  legalEntityId: ENTITY,
  entryDate: "2026-01-01",
  entryKind: "release",
  origin: "source_fact",
  amountCents: 5000,
  reason: "All checked.",
  reference: null,
  correction: null,
  correctsEntryId: null,
  correctedBy: null,
  source: {
    event: "gift_posted",
    giftEntryId: null,
    returnsEntryId: null,
    dispute: null,
    cost: null,
    payout: null,
    money: null,
    dates: null,
    contributionId: "gift-1",
    releaseId: MADE.id,
    releaseSequence: 1,
  },
  postedAt: MADE.releasedAt,
  postedByName: "Ada Finance",
  contentSha256: SHA,
  lines: [
    {
      ...LINE,
      ordinal: 1,
      accountNumber: "1100",
      accountName: "Clearing",
      donorRestriction: "not_applicable",
      debitCents: 5000,
      creditCents: null,
    },
    {
      ...LINE,
      ordinal: 2,
      accountNumber: "4000",
      accountName: "Contributions of the month",
      donorRestriction: "with_donor_restrictions",
      debitCents: null,
      creditCents: 5000,
    },
  ],
  funds: [
    { fundId: "fund-one", fundName: FUND, debitCents: 5000, creditCents: 5000 },
  ],
};

type Answer = () => Promise<Response>;

const json =
  (...answer: Parameters<typeof Response.json>): Answer =>
  () =>
    Promise.resolve(Response.json(...answer));

const reviewed = (extra: Partial<ReleaseReview> = {}) =>
  json({ state: "found", review: { ...REVIEW, ...extra } });

const listed = (
  releases: ReleaseSummary[] = [],
  nextBefore: number | null = null,
) =>
  json({
    state: "found",
    list: { legalEntityId: ENTITY, releases, nextBefore },
  });

const lost: Answer = () => Promise.reject(new TypeError("Failed to fetch"));

const applied: Answer = json({
  outcome: "applied",
  legalEntityId: ENTITY,
  releaseId: MADE.id,
  sequence: 1,
});

const EVERYTHING_RELEASED: Partial<ReleaseReview> = {
  months: [
    { periodStart: "2026-01-01", state: "open", posted: 3, released: 3 },
  ],
  gifts: [],
  recorded: [],
  reviewSha256: null,
};

const answers = {
  review: reviewed(),
  list: listed(),
  one: json({ state: "found", release: DETAIL }),
  entry: lost,
  write: applied,
};

const sentSchema = z.looseObject({ commandId: z.uuid() });

const sent = vi.fn<(body: z.infer<typeof sentSchema>) => void>();

const read = vi.fn<(address: string) => void>();

let client: QueryClient;

beforeEach(() => {
  answers.review = reviewed();
  answers.list = listed();
  answers.one = json({ state: "found", release: DETAIL });
  answers.entry = lost;
  answers.write = applied;
  sent.mockReset();
  read.mockReset();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.stubGlobal("fetch", (address: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      sent(sentSchema.parse(JSON.parse(z.string().parse(init.body))));

      return answers.write();
    }

    read(address);

    if (address.startsWith("/api/admin/accounting/entries/")) {
      return answers.entry();
    }

    if (address.startsWith(`${ROUTE}/review`)) {
      return answers.review();
    }

    return address.startsWith(`${ROUTE}/release`)
      ? answers.one()
      : answers.list();
  });
});

afterEach(() => {
  cleanup();
  client.clear();
  vi.unstubAllGlobals();
});

const mount = () =>
  render(
    <QueryClientProvider client={client}>
      <Releases legalEntityId={ENTITY} />
    </QueryClientProvider>,
  );

async function show() {
  const view = mount();
  await view.findByRole("heading", { name: /^Step 1 of 2/u });

  return view;
}

type View = Awaited<ReturnType<typeof show>>;

const click = (view: View, name: string | RegExp) =>
  fireEvent.click(view.getByRole("button", { name }));

const says = (view: View) => view.container.textContent;

const stateOf = (view: View, name: string) =>
  view.getByText(name, { selector: "dt" }).nextElementSibling?.textContent;

async function toStepTwo(view: View) {
  click(view, "Next: how it will be recorded");
  const heading = await view.findByRole("heading", { name: /^Step 2 of 2/u });
  await waitFor(() => expect(document.activeElement).toBe(heading));
}

async function toRecorded() {
  const view = await show();
  await toStepTwo(view);

  return view;
}

async function asking(reason = "All checked.") {
  const view = await toRecorded();
  click(view, "Release and post these gifts");
  fireEvent.change(view.getByLabelText(REASON), { target: { value: reason } });

  return view;
}

const alertsOf = (view: View) =>
  view
    .queryAllByRole("alert")
    .map((alert) => alert.querySelector("[data-slot='alert-title']"))
    .map((title) => title?.textContent);

const refuse = () => {
  answers.write = json(
    { code: "stale", error: RELEASE_CHANGED },
    { status: 409 },
  );
};

const refresh = async () => await client.refetchQueries();

describe("AL-1062: the review of the gifts to release", () => {
  it("says first what happened: what is in, what is left out, why and who settles it", async () => {
    const view = await show();
    expect(says(view)).toMatch(/Posted this month3 gifts, \$95\.00/u);
    expect(says(view)).toMatch(/In this release2 gifts, \$75\.00/u);
    expect(says(view)).toMatch(/Left out1 gift, \$20\.00/u);

    const [row] = within(
      view.getByRole("list", { name: "Left out, and why" }),
    ).getAllByRole("listitem");

    expect(row?.textContent).toMatch(
      /What the donor received isn’t settled\$20\.00Your team opens each gift in Contributions and answers “What the donor received”/u,
    );
    expect(says(view)).toContain("Gifts still waiting there aren’t in these");
    expect(says(view)).toMatch(/2 gifts dated before your books opened/u);
    expect(view.queryByRole("table")).toBeNull();
    expect(view.queryByRole("button", { name: /^Release/u })).toBeNull();
    expect(
      view.container.querySelector('a[href$="/contributions/gift-1"]'),
    ).toBeTruthy();
  });

  it("then shows both sides within each fund, with the gifts behind every line", async () => {
    const view = await toRecorded();
    expect(document.activeElement?.textContent).toContain(
      "How it will be recorded",
    );

    const table = view.getByRole("table", { name: `Fund: ${FUND}` });
    const rows = within(table).getAllByRole("row");
    expect(rows[1]?.textContent).toMatch(/^1100 Clearing.*2 gifts.*\$75\.00$/u);
    expect(rows[2]?.textContent).toMatch(
      /^4000 Contributions.*with donor restrictions.*\$75\.00$/u,
    );
    expect(rows[3]?.textContent).toBe("Balanced in this fund$75.00$75.00");
    expect(says(view)).toContain("chosen under earlier rules and still count");
  });

  it("keeps the four states apart", async () => {
    const view = await show();
    expect(stateOf(view, "Sources covered")).toBe("Yes");
    expect(stateOf(view, "Balanced")).toBe("Yes");
    expect(stateOf(view, "Ready for accounting")).toBe("Yes");
    expect(stateOf(view, "Released and posted")).toBe("Not yet");
    expect(
      statesOf({
        ...REVIEW,
        source: { ...REVIEW.source, status: "evidence_stale" },
        recorded: [line("debit", 100, []), line("credit", 90, [])],
        reviewSha256: null,
      }).map(({ met, says: words }) => [met, words]),
    ).toEqual([
      [false, "No"],
      [false, "No"],
      [false, "Not yet"],
      [false, "Not yet"],
    ]);
  });

  it("names everything that holds a release back and offers none", async () => {
    answers.review = reviewed({
      reviewSha256: null,
      blocks: [
        { cause: "mapping", reason: "mapping_missing", accountRole: null },
        {
          cause: "account",
          reason: "account_unknown",
          accountRole: "contribution_income",
        },
      ],
    });
    const view = await toRecorded();
    expect(says(view)).toContain(RELEASE_BLOCKED.mapping_missing);
    expect(says(view)).toContain(
      `For contribution income: ${RELEASE_BLOCKED.account_unknown}`,
    );
    expect(view.queryByRole("button", { name: /^Release/u })).toBeNull();
  });

  it.each([
    [
      "not_recorded",
      "Asym checks new organizations within a few hours. There’s nothing for your team to do. Contact Asym if you still see this tomorrow.",
    ],
    [
      "evidence_stale",
      "Asym’s check of your gifts is out of date. Asym runs it again by itself. Contact Asym if you still see this tomorrow.",
    ],
    [
      "disabled",
      "Asym stopped releases here because of how your gifts are recorded, so that your books stay right. Asym has to put it right. Your gifts and receipts go on as usual. Contact Asym if you still see this tomorrow.",
    ],
  ] as const)(
    "says who acts and when while the gifts are %s",
    async (reason, words) => {
      answers.review = reviewed({
        reviewSha256: null,
        blocks: [{ cause: "source", reason, accountRole: null }],
      });
      const view = await toRecorded();
      expect(says(view)).toContain(words);
    },
  );

  it("has plain words for every reason a gift is left out", async () => {
    answers.review = reviewed({
      gifts: LEFT_OUT_REASONS.map((reason, place) =>
        gift(1, 100, { postedGiftId: `left-${place}`, state: "waits", reason }),
      ),
      recorded: [],
      reviewSha256: null,
    });
    const view = await show();

    const rows = within(
      view.getByRole("list", { name: "Left out, and why" }),
    ).getAllByRole("listitem");

    expect(rows.length).toBeGreaterThanOrEqual(LEFT_OUT_REASONS.length);
    expect(says(view)).not.toMatch(/[a-z]_[a-z]|undefined/u);
    expect(says(view)).toContain("None of these gifts can be released now.");
  });

  it("names the entry by hand that has to go before Asym books its gift", async () => {
    const byHand = (place: number, entryDate: string) =>
      gift(place, 100, {
        state: "waits",
        reason: "booked_by_hand",
        inTheWay: { entryId: `entry-${place}`, entryDate },
      });

    answers.review = reviewed({
      gifts: [
        byHand(1, "2026-01-05"),
        byHand(2, "2026-01-05"),
        byHand(3, "2026-01-09"),
      ],
      recorded: [],
      reviewSha256: null,
    });
    const view = await show();

    const [first, second] = within(
      view.getByRole("list", { name: "Left out, and why" }),
    )
      .getAllByRole("listitem")
      .map(({ textContent }) => textContent)
      .filter((words) => words.includes("by hand"));

    expect(first).toContain("Booked by hand on January 5, 2026");
    expect(first).toContain("2 gifts");
    expect(first).toContain(
      "Take that entry back under “Refunds and disputes”, in “Decided so far”. Then Asym books the gift.",
    );
    expect(second).toContain("Booked by hand on January 9, 2026");
  });

  it("says that the team settles undecided donor terms on this page", async () => {
    answers.review = reviewed({
      gifts: [
        gift(1, 100, { state: "waits", reason: "gift_with_undecided_terms" }),
      ],
      recorded: [],
      reviewSha256: null,
    });
    const view = await show();

    const row = within(
      view.getByRole("list", { name: "Left out, and why" }),
    ).getAllByRole("listitem")[0];

    expect(row?.textContent).toContain(
      "Your team settles this under “Donor terms” on this page, and at its end for the gifts your team placed. A few gifts can’t be decided there yet, and it says which.",
    );
    expect(row?.textContent).not.toContain("Nothing for your team to do");
  });

  it("sends nobody to a page that can't end the wait of what the donor received", async () => {
    answers.review = reviewed({
      gifts: [
        gift(1, 100, { state: "waits", reason: "contribution_not_confirmed" }),
        gift(2, 200, { state: "waits", reason: "exchange_payment" }),
      ],
      recorded: [],
      reviewSha256: null,
    });
    const view = await show();
    const list = view.getByRole("list", { name: "Left out, and why" });
    const rows = within(list).getAllByRole("listitem");

    const saying = (words: string) =>
      rows.find(({ textContent }) => textContent.includes(words))?.textContent;

    const unanswered = saying("What the donor received isn’t settled");
    expect(unanswered).toContain("under “Funds” in Settings");
    expect(unanswered).toContain(
      "“The gift is an item, not money” is no answer for money paid online.",
    );
    expect(unanswered).toContain(
      "If your team changed the split, every line may need the same answer.",
    );
    expect(unanswered).not.toMatch(/tax/iu);

    const bought = saying("Gifts the donor got something for");
    expect(bought).toContain("Nothing for your team to do.");
    expect(bought).not.toMatch(/Contributions|Settings/u);
  });

  it.each<[ReviewedGift["reason"], RegExp]>([
    [
      "gift_recorded_outside_asym",
      /No release takes these\..*under “Entries”, with “Record gifts from another system”/u,
    ],
    ["fund_not_settled", /under “Funds for your missionaries”/u],
    [
      "gift_toward_missionary",
      /newest rules under “How your books record gifts”/u,
    ],
    [
      "preference_choice_not_decided",
      /decides this under “How your books record gifts”/u,
    ],
  ])("says where the team settles %s", async (reason, where) => {
    answers.review = reviewed({
      gifts: [gift(1, 100, { state: "waits", reason })],
      recorded: [],
      reviewSha256: null,
    });
    const view = await show();

    const row = within(
      view.getByRole("list", { name: "Left out, and why" }),
    ).getAllByRole("listitem")[0];

    expect(row?.textContent).toMatch(where);
  });

  it("says what a refresh dropped and asks for a new review", async () => {
    const view = await asking();
    answers.review = reviewed({
      gifts: [
        gift(1, 5000),
        gift(2, 2500, { state: "waits", reason: "gift_correction" }),
      ],
      recorded: [
        line("debit", 5000, ["posted-1"]),
        line("credit", 5000, ["posted-1"]),
      ],
      reviewSha256: OTHER_SHA,
    });
    await refresh();
    await view.findByText("Changed since you looked");
    expect(says(view)).toContain("No longer in this release: 1 gift, $25.00.");
    expect(view.queryByRole("form")).toBeNull();
    expect(view.queryByRole("button", { name: /^Release/u })).toBeNull();
    click(view, "Review again");
    await view.findByRole("heading", { name: /^Step 1 of 2/u });
    expect(view.queryByText("Changed since you looked")).toBeNull();
    await toStepTwo(view);
    expect(
      view.getByRole("button", { name: "Release and post these gifts" }),
    ).toBeTruthy();
  });

  it("keeps what somebody typed until they cancel, also after Review again", async () => {
    const view = await asking("Checked against the bank.");
    answers.review = reviewed({ reviewSha256: OTHER_SHA });
    await refresh();
    await view.findByText("Changed since you looked");
    expect(document.activeElement?.textContent).toBe("Review again");
    expect(alertsOf(view)).toEqual(["Changed since you looked"]);
    click(view, "Review again");
    const first = await view.findByRole("heading", { name: /^Step 1 of 2/u });
    await waitFor(() => expect(document.activeElement).toBe(first));
    await toStepTwo(view);
    click(view, "Release and post these gifts");
    expect(view.getByLabelText(REASON)).toHaveProperty(
      "value",
      "Checked against the bank.",
    );
    click(view, "Cancel");
    click(view, "Release and post these gifts");
    expect(view.getByLabelText(REASON)).toHaveProperty("value", "");
  });

  it("never adds a gift without saying so", async () => {
    const view = await toRecorded();
    answers.review = reviewed({
      gifts: [...REVIEW.gifts, gift(4, 100)],
      reviewSha256: OTHER_SHA,
    });
    await refresh();
    await view.findByText("Changed since you looked");
    expect(document.activeElement?.textContent).not.toBe("Review again");
    expect(says(view)).toContain("New in this release: 1 gift, $1.00.");
    expect(view.queryByRole("button", { name: /^Release/u })).toBeNull();
  });

  it("asks for a new review when only the way of recording changed", async () => {
    const view = await toRecorded();
    answers.review = reviewed({ reviewSha256: OTHER_SHA });
    await refresh();
    await expect(
      view.findByText(
        "Something about these gifts, how they are recorded, or Asym’s check of them changed.",
      ),
    ).resolves.toBeTruthy();
  });

  it("walks through a month with more gifts than one release holds", async () => {
    answers.review = reviewed({ nextAfter: "posted-3", stoppedBy: "gifts" });
    const view = await show();
    expect(
      view.getByText(
        "One release takes up to 100 gifts, so this part stops there.",
      ),
    ).toBeTruthy();
    answers.review = reviewed();
    click(view, "Next gifts of the month");
    await waitFor(() => {
      expect(read).toHaveBeenCalledWith(
        `${ROUTE}/review?legalEntityId=${ENTITY}&periodStart=2026-01-01&after=posted-3`,
      );
    });
    await view.findByRole("button", { name: "First gifts of the month" });
    expect(view.getByText("This is the last part of the month.")).toBeTruthy();
  });

  it("says when it stops because the next gift has too many lines", async () => {
    answers.review = reviewed({ nextAfter: "posted-3", stoppedBy: "lines" });
    const view = await show();
    expect(
      view.getByText(
        "One release takes up to 200 lines. The next gift doesn’t fit anymore, so this part stops before it.",
      ),
    ).toBeTruthy();
    expect(
      view.getByRole("button", { name: "Next gifts of the month" }),
    ).toBeTruthy();
  });

  it("shows that it loads, that it failed, and that there is nothing yet", async () => {
    answers.review = lost;
    const view = mount();
    expect(
      view.getByRole("status", { name: "Loading the gifts to release" }),
    ).toBeTruthy();
    await view.findByText("Your gifts couldn’t load");
    answers.review = json({
      state: "nothing_posted",
      openingDate: "2026-01-01",
    });
    click(view, "Try again");
    await view.findByText("No gifts to release yet");
    expect(view.getByText("None yet.")).toBeTruthy();
  });

  it("keeps the last review when a refresh fails, and says it may be old", async () => {
    const view = await show();
    answers.review = lost;
    await refresh();
    await view.findByText("This review may be old");
    expect(view.getByRole("heading", { name: /^Step 1/u })).toBeTruthy();
  });

  it("says that money of a gift went back and that these books don’t record it", async () => {
    answers.review = reviewed({
      gifts: [gift(1, 5000, { returned: 1500 }), gift(2, 2500)],
    });
    const view = await show();
    const note = /Money went back for 1 gift: \$15\.00\. .*full amount/u;
    expect(says(view)).toMatch(note);
    expect(says(view)).toContain("$50.00, of which $15.00 went back");
    await toStepTwo(view);
    expect(says(view)).toMatch(note);
  });

  it("says that a month is closed where the person chooses it and before they release", async () => {
    answers.review = reviewed({
      months: [
        {
          periodStart: "2026-01-01",
          state: "soft_closed",
          posted: 3,
          released: 0,
        },
      ],
      periodState: "soft_closed",
    });
    const view = await asking();
    expect(view.getByRole("combobox", { name: "Month" }).textContent).toContain(
      "January 2026, soft closed: 0 of 3 released",
    );
    expect(view.getByRole("form").textContent).toContain(
      "January 2026 is soft closed. You may still release gifts into it.",
    );
  });

  it("says that a part of the month holds no more gifts", async () => {
    answers.review = reviewed({ gifts: [], recorded: [], reviewSha256: null });
    const view = await show();
    expect(says(view)).toContain("No more gifts to release in this part.");
  });

  it("writes an amount below zero with the sign in front", () => {
    expect(
      [0, -5, -50, -125, -123_456].map((cents) => inDollars(cents)),
    ).toEqual(["$0.00", "-$0.05", "-$0.50", "-$1.25", "-$1,234.56"]);
  });

  it("writes money of another currency in its own way", () => {
    expect(inMoney(12_345, "usd")).toBe("$123.45");
    expect(inMoney(12_345, "eur")).toBe("€123.45");
    expect(inMoney(12_345, "jpy")).toBe("¥12,345");
  });
});

describe("AL-1063: the release", () => {
  it("sends exactly the reviewed gifts and digest, then shows the release", async () => {
    const view = await asking();
    expect(says(view)).toContain(
      "You can’t undo this. It posts these gifts to your books, one entry for each",
    );
    answers.review = reviewed(EVERYTHING_RELEASED);
    answers.list = listed([MADE]);
    click(view, "Release and post");
    await view.findByText("Release 1", { selector: "p" });
    expect(sent.mock.calls).toEqual([
      [
        {
          legalEntityId: ENTITY,
          postedGiftIds: ["posted-1", "posted-2"],
          reviewSha256: SHA,
          reason: "All checked.",
          commandId: sent.mock.calls[0]?.[0].commandId,
        },
      ],
    ]);
    await waitFor(() => {
      expect(document.activeElement?.textContent).toBe("Releases");
    });
    expect(view.getByText("Posted")).toBeTruthy();
    expect(says(view)).not.toMatch(/not posted|can’t record releases/u);
    expect(
      view.getByText("Every gift of this month is released."),
    ).toBeTruthy();
    expect(view.queryByText("Changed since you looked")).toBeNull();
    expect(view.queryByRole("alert")).toBeNull();
  });

  it("keeps the last review and the month when the next part or another month can’t be read", async () => {
    answers.review = reviewed({ nextAfter: "posted-3", stoppedBy: "gifts" });
    const view = await show();
    answers.review = lost;
    click(view, "Next gifts of the month");
    await view.findByText("That couldn’t load. This is what you saw before");
    const heading = view.getByRole("heading", { name: "Releases" });
    await waitFor(() => expect(document.activeElement).toBe(heading));
    expect(view.getByRole("heading", { name: /^Step 1/u })).toBeTruthy();
    expect(view.getByRole("combobox", { name: "Month" })).toBeTruthy();
  });

  it("keeps its place in a long month after a release", async () => {
    answers.review = reviewed({ nextAfter: "posted-3", stoppedBy: "gifts" });
    const view = await show();
    answers.review = reviewed({ gifts: [gift(4, 900)] });
    click(view, "Next gifts of the month");
    await view.findByRole("button", { name: "First gifts of the month" });
    await toStepTwo(view);
    click(view, "Release and post these gifts");
    fireEvent.change(view.getByLabelText(REASON), {
      target: { value: "All checked." },
    });
    answers.list = listed([MADE]);
    read.mockReset();
    click(view, "Release and post");
    await waitFor(() => {
      expect(document.activeElement?.textContent).toBe("Releases");
    });
    expect(
      view.getByRole("button", { name: "First gifts of the month" }),
    ).toBeTruthy();
    expect(
      read.mock.calls.flat().filter((address) => address.includes("/review")),
    ).toEqual([
      `${ROUTE}/review?legalEntityId=${ENTITY}&periodStart=2026-01-01&after=posted-3`,
    ]);
  });

  it("clears a refusal when the person cancels or opens the form again", async () => {
    const view = await asking();
    refuse();
    click(view, "Release and post");
    await view.findByText("Nothing was posted");
    click(view, "Cancel");
    await waitFor(() => {
      expect(view.queryByText("Nothing was posted")).toBeNull();
    });
    click(view, "Release and post these gifts");
    expect(view.queryByText("Nothing was posted")).toBeNull();
  });

  it("keeps a lost answer in sight, and its command, when the form opens again", async () => {
    const view = await asking();
    answers.write = lost;
    click(view, "Release and post");
    await view.findByText("The release isn’t confirmed");
    click(view, "Cancel");
    expect(view.getByText("The release isn’t confirmed")).toBeTruthy();
    click(view, "Release and post these gifts");
    fireEvent.change(view.getByLabelText(REASON), {
      target: { value: "All checked." },
    });
    click(view, "Release and post");
    await waitFor(() => {
      expect(sent).toHaveBeenCalledTimes(2);
    });
    const [first, second] = sent.mock.calls.map(([body]) => body.commandId);
    expect(second).toBe(first);
  });

  it("closes the form and says why when the right to release goes away", async () => {
    const view = await asking();
    answers.review = reviewed({ mayRelease: false });
    await refresh();
    await waitFor(() => {
      expect(view.queryByRole("form")).toBeNull();
    });
    const heading = view.getByRole("heading", { name: /^Step 2 of 2/u });
    expect(document.activeElement).toBe(heading);
    expect(
      view.container.querySelector(
        `[id="${heading.getAttribute("aria-describedby")}"]`,
      )?.textContent,
    ).toBe(
      "You can’t release gifts any more. Finance staff and administrators of this organization can.",
    );
  });

  it("asks the person not to name a donor or a missionary in the reason", async () => {
    const view = await asking();
    expect(view.getByRole("form").textContent).toContain(
      "Your team and your accountant will see this. Don’t name a donor or a missionary here.",
    );
  });

  it("sends nothing without a reason", async () => {
    const view = await asking(" ");
    click(view, "Release and post");
    await waitFor(() => {
      expect(document.activeElement?.getAttribute("role")).toBe("alert");
    });
    expect(sent).not.toHaveBeenCalled();
  });

  it("offers no release to a person who may only look, and says who can", async () => {
    answers.review = reviewed({ mayRelease: false });
    const view = await toRecorded();
    expect(view.queryByRole("button", { name: /^Release/u })).toBeNull();
    expect(view.getByText(/Finance staff and administrators/u)).toBeTruthy();
  });

  it("says that nothing was released when something changed first", async () => {
    const view = await asking();
    refuse();
    answers.review = reviewed({
      gifts: [gift(1, 5000)],
      reviewSha256: OTHER_SHA,
    });
    click(view, "Release and post");
    await view.findByText("Nothing was posted");
    expect(view.getByText(RELEASE_CHANGED)).toBeTruthy();
    expect(view.getByText("Changed since you looked")).toBeTruthy();
    expect(view.queryByRole("form")).toBeNull();
    expect(document.activeElement?.textContent).toBe("Review again");
    expect(alertsOf(view)).toEqual(["Nothing was posted"]);
    click(view, "Review again");
    await view.findByRole("heading", { name: /^Step 1 of 2/u });
    expect(view.queryByText("Nothing was posted")).toBeNull();
  });

  it("speaks of no earlier request when a colleague released the gifts first with the same reason", async () => {
    const view = await asking();
    refuse();
    answers.review = reviewed(EVERYTHING_RELEASED);
    answers.list = listed([MADE]);
    click(view, "Release and post");
    await view.findByText("Nothing was posted");
    expect(view.getByText(RELEASE_CHANGED)).toBeTruthy();
    expect(says(view)).not.toMatch(/went through|The gifts are posted/u);
    expect(view.queryByRole("form")).toBeNull();
  });

  it("repeats a lost request exactly, and stops when the page shows it was stored", async () => {
    const view = await asking();
    answers.write = lost;
    click(view, "Release and post");
    await within(view.getByRole("form")).findByText(
      "The release isn’t confirmed",
    );
    answers.review = reviewed(EVERYTHING_RELEASED);
    answers.list = listed([MADE]);
    click(view, "Release and post");
    await view.findByText("Release 1", { selector: "p" });
    const [first, second] = sent.mock.calls.map(([body]) => body.commandId);
    expect(second).toBe(first);
    await waitFor(() => {
      expect(view.queryByRole("alert")).toBeNull();
    });
  });

  it("gives the focus back to the button after a problem", async () => {
    const view = await asking();
    let answer = () => {};

    answers.write = () =>
      new Promise((_resolve, reject) => {
        answer = () => reject(new TypeError("Failed to fetch"));
      });

    click(view, "Release and post");
    await view.findByRole("button", { name: "Posting…" });
    act(() => {
      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
    });
    answer();
    await view.findByText("The release isn’t confirmed");
    await waitFor(() => {
      expect(document.activeElement?.textContent).toBe("Release and post");
    });
  });

  it("says once that the gifts were released when the page shows it after a lost answer", async () => {
    const view = await asking();
    answers.write = lost;
    click(view, "Release and post");
    await view.findByText("The release isn’t confirmed");
    const focused: (string | null)[] = [];

    view.container.addEventListener("focusin", ({ target }) => {
      focused.push(target instanceof Element ? target.textContent : null);
    });
    answers.review = reviewed(EVERYTHING_RELEASED);
    answers.list = listed([MADE]);
    await refresh();
    await view.findByText("The gifts are posted");
    expect(
      view.getByText(/went through.*Its reason: “All checked\.”/u),
    ).toBeTruthy();
    expect(view.queryByRole("form")).toBeNull();
    expect(view.queryByRole("alert")).toBeNull();
    expect(view.queryByText("Changed since you looked")).toBeNull();
    expect(document.activeElement?.textContent).toBe("Releases");
    expect(focused).toStrictEqual(["Releases"]);
  });

  it("says that somebody else released the same gifts first when the answer was lost", async () => {
    const view = await asking();
    answers.write = lost;
    answers.review = reviewed(EVERYTHING_RELEASED);
    answers.list = listed([{ ...MADE, reason: "Mine." }]);
    click(view, "Release and post");
    await expect(
      view.findByText(/Somebody else released these gifts first/u),
    ).resolves.toBeTruthy();
  });

  it("says that the gifts were released when the page can’t load it", async () => {
    const view = await asking();
    answers.review = lost;
    answers.list = lost;
    click(view, "Release and post");
    await view.findByText("The gifts are posted");
    expect(view.getByText("This review may be old")).toBeTruthy();
    expect(view.getByText("These releases may be old")).toBeTruthy();
    expect(alertsOf(view)).toEqual(["This review may be old"]);
  });

  it("opens one release with its gifts, accounts and fingerprints", async () => {
    answers.list = listed([MADE]);
    const view = await show();
    const open = await view.findByRole("button", { name: "Show release 1" });
    answers.one = lost;
    fireEvent.click(open);
    await view.findByText("Release 1 couldn’t load");
    answers.one = json({ state: "found", release: DETAIL });
    click(view, "Try again");
    await view.findByRole("table", { name: `Fund: ${FUND}` });
    expect(says(view)).toContain(OTHER_SHA);
    expect(says(view)).toContain("by Ada Finance");
    expect(says(view)).toContain("$50.00, of which $15.00 went back");
    expect(read).toHaveBeenCalledWith(
      `${ROUTE}/release?legalEntityId=${ENTITY}&releaseId=${MADE.id}`,
    );
    click(view, "Hide release 1");
    expect(view.queryByRole("table")).toBeNull();
  });

  it("opens an original gift-only release beside a newer release with the amounts intact", async () => {
    const giftOnly = {
      id: MADE.id,
      sequence: MADE.sequence,
      periodStart: MADE.periodStart,
      currency: MADE.currency,
      giftCount: MADE.giftCount,
      amount: MADE.amount,
      reason: MADE.reason,
      releasedAt: MADE.releasedAt,
      releasedByName: MADE.releasedByName,
      reviewSha256: MADE.reviewSha256,
    };

    answers.list = json({
      state: "found",
      list: {
        legalEntityId: ENTITY,
        releases: [{ ...MADE, sequence: 2, id: "release-two" }, giftOnly],
        nextBefore: null,
      },
    });
    answers.one = json({
      state: "found",
      release: {
        ...giftOnly,
        legalEntityId: ENTITY,
        policyVersion: DETAIL.policyVersion,
        mappingVersion: DETAIL.mappingVersion,
        evidenceSha256: OTHER_SHA,
        gifts: DETAIL.gifts,
        recorded: DETAIL.recorded,
      },
    });
    const view = await show();
    await view.findByRole("button", { name: "Show release 2" });
    click(view, "Show release 1");
    await view.findByRole("table", { name: `Fund: ${FUND}` });
    expect(says(view)).toContain("$50.00, of which $15.00 went back");
    expect(says(view)).toContain("Balanced in this fund$75.00$75.00");
    expect(says(view)).toContain(OTHER_SHA);
  });

  it("refuses an incomplete money release instead of presenting it as an old gift", async () => {
    const money = { ...MADE, holds: "money" } as const;
    answers.list = listed([money]);
    answers.one = json({
      state: "found",
      release: { ...DETAIL, ...money, gifts: [], money: undefined },
    });
    const view = await show();
    fireEvent.click(
      await view.findByRole("button", { name: "Show release 1" }),
    );
    await view.findByText("Release 1 couldn’t load");
    expect(view.queryByRole("table")).toBeNull();
  });

  it("shows the entry of each gift of a release, and loads one again after a failure", async () => {
    answers.list = listed([MADE]);
    const view = await show();
    fireEvent.click(
      await view.findByRole("button", { name: "Show release 1" }),
    );
    await view.findByText(/^2 entries, one for each gift$/u);
    const name = "entry of January 1, 2026, $50.00";
    click(view, `Show ${name}`);
    await view.findByText("This entry couldn’t load");
    answers.entry = json({ entry: ENTRY });
    click(view, "Try again");
    await view.findByText("4000 Contributions of the month");
    expect(read).toHaveBeenCalledWith(
      `/api/admin/accounting/entries/entry-1?legalEntityId=${ENTITY}`,
    );
    click(view, `Hide ${name}`);
    expect(view.queryByText("4000 Contributions of the month")).toBeNull();
    expect(
      view.getByRole("button", {
        name: "Show entry of January 2, 2026, $25.00",
      }),
    ).toBeTruthy();
  });

  it("sends a reason of several lines as one line, and knows it again after a lost answer", async () => {
    const view = await asking("All\n checked.");
    answers.write = lost;
    answers.review = reviewed(EVERYTHING_RELEASED);
    answers.list = listed([MADE]);
    click(view, "Release and post");
    await view.findByText("The gifts are posted");
    expect(sent.mock.calls[0]?.[0]).toMatchObject({ reason: "All checked." });
  });

  it.each([401, 403, 429])(
    "keeps the command of a lost request when the next answer is %i",
    async (status) => {
      const view = await asking();
      answers.write = lost;
      click(view, "Release and post");
      await view.findByText("The release isn’t confirmed");
      answers.write = json({ code: "refused", error: "Not now." }, { status });
      click(view, "Release and post");
      await waitFor(() => {
        expect(sent).toHaveBeenCalledTimes(2);
      });
      await view.findByRole("button", { name: "Release and post" });
      answers.write = applied;
      click(view, "Release and post");
      await waitFor(() => {
        expect(sent).toHaveBeenCalledTimes(3);
      });
      expect(
        new Set(sent.mock.calls.map(([body]) => body.commandId)).size,
      ).toBe(1);
    },
  );

  const refusedAfterLost = async (status: number) => {
    const view = await asking();
    answers.write = lost;
    click(view, "Release and post");
    await view.findByText("The release isn’t confirmed");
    answers.write = json({ code: "refused", error: "Not now." }, { status });
    click(view, "Release and post");
    await waitFor(() => {
      expect(sent).toHaveBeenCalledTimes(2);
    });
    await view.findByRole("button", { name: "Release and post" });

    return view;
  };

  const releaseAgain = (view: View, reason: string) => {
    click(view, "Release and post these gifts");
    fireEvent.change(view.getByLabelText(REASON), {
      target: { value: reason },
    });
    click(view, "Release and post");
  };

  it.each([401, 403, 429])(
    "still says that a lost request isn’t confirmed when the next answer is %i, also after Cancel",
    async (status) => {
      const view = await refusedAfterLost(status);
      expect(alertsOf(view)).toEqual(["The release isn’t confirmed"]);
      expect(view.getByRole("alert").textContent).toContain(
        "An earlier try may still have gone through.",
      );
      click(view, "Cancel");
      expect(alertsOf(view)).toEqual(["The release isn’t confirmed"]);
      releaseAgain(view, "All checked, again.");
      await waitFor(() => {
        expect(sent).toHaveBeenCalledTimes(3);
      });
      expect(
        new Set(sent.mock.calls.map(([body]) => body.commandId)).size,
      ).toBe(1);
    },
  );

  it("says that somebody else was first when a refusal follows a lost answer", async () => {
    const view = await refusedAfterLost(429);
    answers.review = reviewed(EVERYTHING_RELEASED);
    answers.list = listed([{ ...MADE, reason: "Mine." }]);
    await refresh();
    await expect(
      view.findByText(/Somebody else released these gifts first/u),
    ).resolves.toBeTruthy();
  });

  const lostThenTyped = async (typed: string) => {
    const view = await asking();
    answers.write = lost;
    click(view, "Release and post");
    await view.findByText("The release isn’t confirmed");
    fireEvent.change(view.getByLabelText(REASON), { target: { value: typed } });

    return view;
  };

  const saysEarlierReason = async (view: View) => {
    await view.findByText("The gifts are posted");
    expect(
      view.getByText(/went through.*Its reason: “All checked\.”/u),
    ).toBeTruthy();
    expect(says(view)).not.toMatch(/close this form|from the list/u);
    expect(view.queryByRole("form")).toBeNull();
    expect(view.queryByRole("alert")).toBeNull();
  };

  it("says with which reason the gifts were released when another one is typed now", async () => {
    const view = await lostThenTyped("All checked, again.");
    answers.review = reviewed({
      gifts: [gift(3, 2000)],
      reviewSha256: OTHER_SHA,
    });
    answers.list = listed([MADE]);
    await refresh();
    await saysEarlierReason(view);
    expect(view.queryByText("Changed since you looked")).toBeNull();
    click(view, "Next: how it will be recorded");
    expect(view.queryByText("The gifts are posted")).toBeNull();
  });

  it.each([
    ["lost", lost],
    [
      "refused",
      json({ code: "stale", error: RELEASE_CHANGED }, { status: 409 }),
    ],
    [
      "refused as used",
      json(
        { code: "semantic_conflict", error: "Used for something else." },
        { status: 409 },
      ),
    ],
  ] as const)(
    "says it too when the other reason was sent and that answer was %s",
    async (_name, answer) => {
      const view = await lostThenTyped("All checked, again.");
      answers.write = answer;
      answers.review = reviewed(EVERYTHING_RELEASED);
      answers.list = listed([MADE]);
      click(view, "Release and post");
      await saysEarlierReason(view);
      expect(view.queryByText("The release isn’t confirmed")).toBeNull();
    },
  );

  it("names the entries of each release for a screen reader", async () => {
    answers.list = listed([MADE]);
    const view = await show();
    fireEvent.click(
      await view.findByRole("button", { name: "Show release 1" }),
    );
    const summary = await view.findByText(/^2 entries/u);
    expect(summary.textContent).toBe(
      "2 entries, one for each gift: in release 1",
    );
  });

  it("names gifts with a condition and money held for others as owed, not as income", async () => {
    answers.review = reviewed({
      recorded: [
        line("debit", 7500, ["posted-1", "posted-2"]),
        {
          ...line("credit", 5000, ["posted-1"]),
          accountRole: "conditional_gift_liability",
          account: { accountId: "three", number: "2300", name: "Refundable" },
          donorRestriction: "not_applicable",
        },
        {
          ...line("credit", 2500, ["posted-2"]),
          accountRole: "agent_gift_liability",
          account: { accountId: "four", number: "2310", name: "Held" },
          donorRestriction: "not_applicable",
        },
      ],
    });
    const view = await toRecorded();
    expect(
      view.getByText("Gifts with a condition, not income yet"),
    ).toBeTruthy();
    expect(
      view.getByText("Gifts you hold for someone else, never income"),
    ).toBeTruthy();
    expect(says(view)).not.toMatch(/Gifts with(out)? donor restrictions/u);
  });

  it("loads older releases", async () => {
    answers.list = listed([{ ...MADE, sequence: 2, id: "release-two" }], 2);
    const view = await show();
    answers.list = listed([MADE]);
    fireEvent.click(
      await view.findByRole("button", { name: "Older releases" }),
    );
    await view.findByText("Release 1", { selector: "p" });
    expect(read).toHaveBeenCalledWith(
      `${ROUTE}?legalEntityId=${ENTITY}&before=2`,
    );
    expect(view.queryByRole("button", { name: "Older releases" })).toBeNull();
  });
});
