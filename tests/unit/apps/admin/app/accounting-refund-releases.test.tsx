// @vitest-environment jsdom
import {
  cleanup,
  configure,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { RefundReleases } from "../../../../../apps/admin/app/(app)/accounting/refund-releases";
import { Releases } from "../../../../../apps/admin/app/(app)/accounting/releases";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import {
  REFUNDS_CHANGED,
  REFUND_REASONS,
  REFUND_RELEASE_BLOCKED,
} from "../../../../../packages/api/src/admin/accounting/refund-releases-answer";
import type {
  RefundReview,
  ReviewedRefund,
} from "../../../../../packages/api/src/admin/accounting/refund-releases-answer";
import type {
  RecordedLine,
  ReleaseDetail,
  ReleaseSummary,
} from "../../../../../packages/api/src/admin/accounting/releases-answer";
import { ENTITY } from "./accounting-chart-fixture";

configure({ asyncUtilTimeout: 10_000 });

const ROUTE = "/api/admin/accounting/releases";

const SHA = "a".repeat(64);

const OTHER_SHA = "b".repeat(64);

const CHECKED = "What did you check?";

const NEXT = "Next: how it will be recorded";

const START = "Release and post these refunds";

const idOf = (place: number) =>
  `11111111-1111-4111-8111-${String(place).padStart(12, "0")}`;

const refund = (
  place: number,
  amount: number,
  extra: Partial<ReviewedRefund> = {},
): ReviewedRefund => ({
  refundId: idOf(place),
  event: "refund",
  postedGiftId: `posted-${place}`,
  contributionId: `gift-${place}`,
  giftDate: "2026-01-05",
  giftEntryId: `entry-${place}`,
  amount,
  currency: "usd",
  state: "in",
  reason: null,
  happenedOn: "2026-02-10",
  recordedOn: "2026-02-11",
  accountingDate: "2026-02-10",
  treatment: "own_date",
  treatments: ["own_date"],
  firstOpenMonth: null,
  recorded: [
    { accountRole: "contribution_income", fundId: "fund-one", amount },
  ],
  ...extra,
});

const waiting = (
  place: number,
  reason: ReviewedRefund["reason"],
  extra: Partial<ReviewedRefund> = {},
) =>
  refund(place, 1000, {
    state: "waits",
    reason,
    accountingDate: null,
    treatment: null,
    recorded: [],
    ...extra,
  });

const line = (
  side: "debit" | "credit",
  amount: number,
  extra: Partial<RecordedLine> = {},
): RecordedLine => ({
  side,
  accountRole: side === "debit" ? "contribution_income" : "processor_clearing",
  account:
    side === "debit"
      ? { accountId: "two", number: "4000", name: "Contributions" }
      : { accountId: "one", number: "1100", name: "Clearing" },
  fundId: "fund-one",
  fundName: "Water wells",
  donorRestriction: side === "debit" ? "with_donor_restrictions" : null,
  purpose: side === "debit" ? "gift" : null,
  amount,
  gifts: [idOf(1)],
  ...extra,
});

const REVIEW: RefundReview = {
  legalEntityId: ENTITY,
  openingDate: "2026-01-01",
  inTheOpening: 0,
  limit: 100,
  stoppedBy: null,
  nextAfter: null,
  mayRelease: true,
  mayChoose: true,
  months: [{ periodStart: "2026-02-01", state: "open", refunds: 1 }],
  periodStart: "2026-02-01",
  periodState: "open",
  policyVersion: 4,
  correctionVersion: 2,
  mappingVersion: 3,
  blocks: [],
  refunds: [refund(1, 2500), waiting(2, "gift_not_released")],
  recorded: [line("debit", 2500), line("credit", 2500)],
  shortfalls: [],
  reviewSha256: SHA,
};

const MADE: ReleaseSummary = {
  id: "release-two",
  sequence: 2,
  holds: "refunds",
  periodStart: "2026-02-01",
  currency: "usd",
  giftCount: 1,
  amount: 2500,
  refundTotals: {
    refunded: { refunds: 1, amount: 2500 },
    returned: { refunds: 0, amount: 0 },
  },
  reason: "All checked.",
  releasedAt: "2026-03-03T10:00:00Z",
  releasedByName: "Ada Finance",
  reviewSha256: SHA,
};

const DETAIL: ReleaseDetail = {
  ...MADE,
  legalEntityId: ENTITY,
  policyVersion: 4,
  mappingVersion: 3,
  evidenceSha256: OTHER_SHA,
  gifts: [],
  refunds: [
    {
      refundId: idOf(1),
      event: "refund",
      postedGiftId: "posted-1",
      contributionId: "gift-1",
      giftDate: "2026-01-05",
      amount: 2500,
      entryId: "entry-9",
      giftEntryId: "entry-1",
      dates: {
        happenedOn: "2026-01-20",
        recordedOn: "2026-02-11",
        accountingDate: "2026-02-01",
        treatment: "first_open_month",
      },
    },
  ],
  shortfalls: [{ fundId: "fund-one", fundName: "Water wells", amount: 700 }],
  recorded: REVIEW.recorded,
};

const CHOOSING: Partial<RefundReview> = {
  months: [],
  periodStart: null,
  periodState: null,
  refunds: [
    waiting(1, "several_ways", {
      state: "choose",
      treatments: ["first_open_month", "reopen_own_month"],
      firstOpenMonth: "2026-03-01",
    }),
  ],
  recorded: [],
  reviewSha256: null,
};

const CHOSEN: Partial<RefundReview> = {
  months: [{ periodStart: "2026-03-01", state: "open", refunds: 1 }],
  periodStart: "2026-03-01",
  refunds: [
    refund(1, 2500, {
      accountingDate: "2026-03-01",
      treatment: "first_open_month",
      treatments: ["first_open_month", "reopen_own_month"],
      firstOpenMonth: "2026-03-01",
    }),
  ],
};

type Answer = () => Promise<Response>;

const json =
  (...answer: Parameters<typeof Response.json>): Answer =>
  () =>
    Promise.resolve(Response.json(...answer));

const reviewed = (extra: Partial<RefundReview> = {}) =>
  json({ state: "found", review: { ...REVIEW, ...extra } });

const listed = (...releases: ReleaseSummary[]) =>
  json({
    state: "found",
    list: { legalEntityId: ENTITY, releases, nextBefore: null },
  });

const lost: Answer = () => Promise.reject(new TypeError("Failed to fetch"));

const applied: Answer = json({
  outcome: "applied",
  legalEntityId: ENTITY,
  releaseId: MADE.id,
  sequence: 2,
});

const NOTHING_LEFT: Partial<RefundReview> = {
  months: [],
  periodStart: null,
  periodState: null,
  refunds: [],
  recorded: [],
  reviewSha256: null,
};

const answers = { review: reviewed(), list: listed(), write: applied };

const bodySchema = z.looseObject({});

const asked = vi.fn<(body: z.infer<typeof bodySchema>) => void>();

const sent = vi.fn<(body: z.infer<typeof bodySchema>) => void>();

let client: QueryClient;

beforeEach(() => {
  answers.review = reviewed();
  answers.list = listed();
  answers.write = applied;
  asked.mockReset();
  sent.mockReset();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.stubGlobal("fetch", (address: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      const body = bodySchema.parse(JSON.parse(z.string().parse(init.body)));

      if (address === `${ROUTE}/refunds/review`) {
        asked(body);

        return answers.review();
      }

      if (address !== `${ROUTE}/refunds`) {
        throw new Error(`Nothing is sent to ${address}`);
      }

      sent(body);

      return answers.write();
    }

    if (address.startsWith(`${ROUTE}/release?`)) {
      return json({ state: "found", release: DETAIL })();
    }

    return address.startsWith(`${ROUTE}/review`)
      ? json({ state: "nothing_posted", openingDate: "2026-01-01" })()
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
      <RefundReleases legalEntityId={ENTITY} />
    </QueryClientProvider>,
  );

async function show() {
  const view = mount();
  await view.findByRole("heading", { name: /^Step 1 of 2/u });

  return view;
}

type View = ReturnType<typeof mount>;

const says = (view: View) => view.container.textContent;

const click = (view: View, name: string | RegExp) =>
  fireEvent.click(view.getByRole("button", { name }));

const itemsOf = (view: View) =>
  within(
    view.getByRole("list", { name: "Refunds not released yet" }),
  ).getAllByRole("listitem");

const refresh = async () => await client.refetchQueries();

async function pick(view: View, label: string, name: string) {
  fireEvent.click(view.getByRole("combobox", { name: label }));
  const option = await view.findByRole("option", { name });
  fireEvent.pointerDown(option);
  fireEvent.click(option);
}

const choose = async (view: View, name: string) =>
  await pick(view, "Where does it go in your books?", name);

async function toStepTwo(view: View) {
  fireEvent.click(await view.findByRole("button", { name: NEXT }));
  const heading = await view.findByRole("heading", { name: /^Step 2 of 2/u });
  await waitFor(() => expect(document.activeElement).toBe(heading));
}

async function writing(reason = "All checked.") {
  const view = await show();
  await toStepTwo(view);
  click(view, START);
  fireEvent.change(view.getByLabelText(CHECKED), { target: { value: reason } });

  return view;
}

const refuse = () => {
  answers.write = json(
    { code: "stale", error: REFUNDS_CHANGED },
    { status: 409 },
  );
};

describe("AL-1091: the review of refunds", () => {
  it("says for each refund what happened, when, and what it lowers", async () => {
    answers.review = reviewed({
      refunds: [
        refund(1, 2500, {
          recorded: [
            {
              accountRole: "conditional_gift_liability",
              fundId: "fund-one",
              amount: 1500,
            },
            { accountRole: "refund", fundId: "fund-one", amount: 600 },
            { accountRole: "refund", fundId: "fund-two", amount: 400 },
          ],
        }),
        refund(2, 900, { event: "refund_returned" }),
      ],
    });
    const view = await show();
    const [first, second] = itemsOf(view).map((item) => item.textContent);
    expect(first).toBe(
      "Refund of $25.00In this releaseFrom the gift of January 5, 2026. The money went back February 10, 2026. Asym recorded it February 11, 2026.It goes into your books on February 10, 2026. It lowers what you owe on gifts with a condition by $15.00, then contribution income, on the line for refunds by $10.00.",
    );
    expect(second).toContain("Failed refund of $9.00");
    expect(second).toContain("The money came back February 10, 2026.");
    expect(second).toContain("It raises again contribution income by $9.00.");
    expect(says(view)).toContain(
      "In this release, into February 2026: 1 refund, $25.00 out; 1 failed refund, $9.00 back.",
    );
    expect(
      view.container.querySelector('a[href$="/contributions/gift-1"]'),
    ).toBeTruthy();
  });

  it("has true words for every reason a refund waits", async () => {
    answers.review = reviewed({
      ...NOTHING_LEFT,
      refunds: REFUND_REASONS.map((reason, place) => waiting(place, reason)),
    });
    const view = await show();
    expect(itemsOf(view)).toHaveLength(REFUND_REASONS.length);
    expect(says(view)).not.toMatch(/[a-z]_[a-z]|undefined/u);
    expect(says(view)).toContain("None of these refunds can be released now.");
    expect(view.queryByRole("button", { name: NEXT })).toBeNull();
  });

  it("only says that a refund of money already passed on waits, with nothing to do and no advice", async () => {
    answers.review = reviewed({
      ...NOTHING_LEFT,
      refunds: [waiting(1, "nothing_left")],
    });
    const view = await show();
    const [item] = itemsOf(view);
    expect(item?.textContent).toContain(
      "Your books hold too little of this gift. This refund waits for a decision. Asym can’t book it yet.",
    );
    expect(item?.textContent).not.toMatch(/by hand|enter|accountant/iu);
    expect(
      within(view.container).queryAllByRole("button", { hidden: true }),
    ).toEqual([]);
    expect(view.queryByRole("combobox")).toBeNull();
  });

  it("asks for nothing when a refund failed that the books never took", async () => {
    answers.review = reviewed({
      ...NOTHING_LEFT,
      refunds: [
        waiting(1, "refund_not_in_the_books", { event: "refund_returned" }),
      ],
    });
    const [item] = itemsOf(await show());
    expect(item?.textContent).toContain(
      "The refund it returns isn’t in your books, so there is nothing to put back. Nothing for your team to do.",
    );
  });

  it("says why a refund of restricted money from before the books waits, and asks nobody for anything", async () => {
    answers.review = reviewed({
      ...NOTHING_LEFT,
      refunds: [waiting(1, "opening_restriction_unknown")],
    });
    const view = await show();
    const [item] = itemsOf(view);
    expect(item?.textContent).toContain(
      "Its gift is in your opening balances, under a donor restriction. Asym doesn’t know which one, and never guesses. So this refund waits for a decision.",
    );
    expect(
      within(view.container).queryAllByRole("button", { hidden: true }),
    ).toEqual([]);
  });

  it("asks nobody to release the change a refund waits for, because that one can wait too", async () => {
    answers.review = reviewed({
      ...NOTHING_LEFT,
      refunds: [
        waiting(1, "gift_correction"),
        waiting(2, "another_refund_first", { event: "refund_returned" }),
      ],
    });
    const [, item] = itemsOf(await show());
    expect(item?.textContent).toContain(
      "Another change to this gift comes first. The other refund or failed refund of this gift goes in first. While that one waits, this one waits with it.",
    );
    expect(item?.textContent).not.toMatch(/release the|release that/iu);
  });

  it("never says “yet” of a refund whose gift never goes into the books", async () => {
    answers.review = reviewed({
      ...NOTHING_LEFT,
      refunds: [waiting(1, "test_payment", { state: "excluded" })],
    });
    const [item] = itemsOf(await show());
    expect(item?.textContent).toContain("Its gift never goes into these books");
    expect(item?.textContent).not.toContain("yet");
  });

  it("says that a refund waits for a gift the books never held", async () => {
    answers.review = reviewed({
      ...NOTHING_LEFT,
      refunds: [waiting(1, "gift_not_in_the_books")],
    });
    const [item] = itemsOf(await show());
    expect(item?.textContent).toContain(
      "This gift reached Asym after your books opened. Its refund waits until the gift itself is in your books.",
    );
  });

  it("sends a refund for the accountant to the month and the rules, and one from before the books to the rules alone", async () => {
    answers.review = reviewed({
      ...NOTHING_LEFT,
      refunds: [
        waiting(1, "policy_names_no_treatment"),
        waiting(2, "policy_names_no_treatment", { happenedOn: "2025-12-20" }),
      ],
    });
    const view = await show();
    const [first, second] = itemsOf(view).map((item) => item.textContent);
    expect(first).toContain(
      "Then reopen its month under “Periods”, or confirm other rules",
    );
    expect(second).toContain("The money moved before your books opened.");
    expect(second).toContain("then confirm other rules");
    expect(second).not.toContain("reopen");
    expect(says(view)).not.toMatch(/by hand/u);
  });

  it("names what holds every refund back, in the words for refunds", async () => {
    answers.review = reviewed({
      refunds: [refund(1, 2500, { state: "held" })],
      blocks: [
        {
          cause: "policy",
          reason: "event_date_not_covered",
          accountRole: null,
        },
        { cause: "account", reason: "account_unknown", accountRole: "refund" },
      ],
      reviewSha256: null,
    });
    const view = await show();
    expect(says(view)).toContain(REFUND_RELEASE_BLOCKED.event_date_not_covered);
    expect(says(view)).toContain(
      `For refunds: ${REFUND_RELEASE_BLOCKED.account_unknown}`,
    );
    expect(says(view)).toContain("They come in once those are settled.");
    expect(view.queryByRole("button", { name: NEXT })).toBeNull();
  });

  it("lets a person choose where a refund goes, asks the server again and keeps the focus", async () => {
    answers.review = reviewed(CHOOSING);
    const view = await show();
    expect(itemsOf(view)[0]?.textContent).toContain("Choose first");
    answers.review = reviewed(CHOSEN);
    await choose(view, "The first open month, March 2026");
    await view.findByRole("button", { name: NEXT });
    expect(asked.mock.lastCall?.[0]).toEqual({
      legalEntityId: ENTITY,
      periodStart: null,
      after: null,
      refunds: [{ refundId: idOf(1), treatment: "first_open_month" }],
    });
    expect(itemsOf(view)[0]?.textContent).toContain(
      "It goes into your books on March 1, 2026, the first day of the first open month.",
    );
    expect(
      view.getByRole("combobox", { name: "Where does it go in your books?" })
        .textContent,
    ).toContain("The first open month, March 2026");
    await toStepTwo(view);
    click(view, START);
    fireEvent.change(
      view.getByLabelText(
        "What did you check, and why do they go into this month?",
      ),
      { target: { value: "Agreed." } },
    );
    click(view, "Release and post");
    await waitFor(() => {
      expect(sent).toHaveBeenCalledOnce();
    });
    expect(sent.mock.calls[0]?.[0]).toMatchObject({
      refunds: [{ refundId: idOf(1), treatment: "first_open_month" }],
      reason: "Agreed.",
    });
  });

  it("takes a choice back", async () => {
    answers.review = reviewed(CHOOSING);
    const view = await show();
    answers.review = reviewed(CHOSEN);
    await choose(view, "The first open month, March 2026");
    await view.findByRole("button", { name: NEXT });
    answers.review = reviewed(CHOOSING);
    await choose(view, "Not chosen yet");
    await waitFor(() => {
      expect(view.queryByRole("button", { name: NEXT })).toBeNull();
    });
    expect(itemsOf(view)[0]?.textContent).toContain("Choose first");
  });

  it("goes nowhere while the server still answers a choice", async () => {
    answers.review = reviewed({
      ...REVIEW,
      refunds: [refund(3, 100), ...(CHOOSING.refunds ?? [])],
    });
    const view = await show();

    const { promise: held, resolve: answer } =
      Promise.withResolvers<undefined>();

    answers.review = async () => {
      await held;

      return await reviewed(CHOSEN)();
    };

    await choose(view, "Its own month, once a person reopens it");
    click(view, "Checking…");
    expect(view.getByRole("heading", { name: /^Step 1 of 2/u })).toBeTruthy();
    answer(undefined);
    await view.findByRole("button", { name: NEXT });
  });

  it("offers no choice to a person who may not make it, and says who can", async () => {
    answers.review = reviewed({ ...CHOOSING, mayChoose: false });
    const view = await show();
    expect(view.queryByRole("combobox")).toBeNull();
    expect(says(view)).toContain(
      "Someone who may post to closed months chooses where it goes.",
    );
  });

  it("asks for one month at a time", async () => {
    answers.review = reviewed({
      months: [
        { periodStart: "2026-02-01", state: "open", refunds: 1 },
        { periodStart: "2026-03-01", state: "soft_closed", refunds: 2 },
      ],
    });
    const view = await show();
    await pick(
      view,
      "Month in your books",
      "March 2026, soft closed: 2 to release",
    );
    await waitFor(() => {
      expect(asked.mock.lastCall?.[0]).toMatchObject({
        periodStart: "2026-03-01",
      });
    });
  });

  it("walks through more refunds than one release holds", async () => {
    answers.review = reviewed({ stoppedBy: "refunds", nextAfter: idOf(2) });
    const view = await show();
    expect(says(view)).toContain(
      "One release takes up to 100 refunds, so this part stops there. A month counts only the refunds of this part. Other parts can hold more for the same month.",
    );
    answers.review = reviewed();
    click(view, "Next refunds");
    await view.findByRole("button", { name: "First refunds" });
    expect(asked.mock.lastCall?.[0]).toMatchObject({ after: idOf(2) });
    await view.findByText(/^These are the last refunds\./u);
    await waitFor(() => {
      expect(document.activeElement?.textContent).toBe("Refunds");
    });
    click(view, "First refunds");
    fireEvent.focus(document.body);
    await waitFor(() => {
      expect(view.queryByRole("button", { name: "First refunds" })).toBeNull();
    });
    await waitFor(() => {
      expect(document.activeElement?.textContent).toBe("Refunds");
    });
  });

  it("says so when no refund of a part goes into a month yet", async () => {
    answers.review = reviewed({
      ...NOTHING_LEFT,
      refunds: [waiting(1, "gift_not_released")],
      stoppedBy: "refunds",
      nextAfter: idOf(1),
    });
    expect(says(await show())).toContain(
      "None of these goes into a month yet. Other parts can hold some that do.",
    );
  });

  it("keeps the last review and the month when another month can’t be read", async () => {
    answers.review = reviewed({
      months: [
        { periodStart: "2026-02-01", state: "open", refunds: 1 },
        { periodStart: "2026-03-01", state: "open", refunds: 2 },
      ],
    });
    const view = await show();
    answers.review = lost;
    await pick(view, "Month in your books", "March 2026: 2 to release");
    const error = await view.findByRole("alert");
    expect(error.textContent).toContain(
      "That couldn’t load. This is what you saw before",
    );
    expect(itemsOf(view)).toHaveLength(2);
    expect(
      view.getByRole("combobox", { name: "Month in your books" }).textContent,
    ).toContain("February 2026");
  });

  it("warns about a restricted fund that falls short, and still lets a person release", async () => {
    answers.review = reviewed({
      shortfalls: [
        { fundId: "fund-one", fundName: "Water wells", amount: 700 },
        { fundId: "fund-two", fundName: null, amount: 100 },
      ],
    });
    const view = await show();
    await toStepTwo(view);
    expect(
      view
        .getByText("This leaves a donor restriction short")
        .closest('[class*="line-clamp"]'),
    ).toBeNull();
    expect(says(view)).toContain(
      "More goes back than is left of the gifts with the same donor restriction in:",
    );
    expect(says(view)).toContain("Water wells: $7.00 short");
    expect(says(view)).toContain("A missionary’s fund: $1.00 short");
    expect(view.getByRole("button", { name: START })).toBeTruthy();
  });

  it("warns about the same donor restriction when 40.00 goes back while another restriction in the Fund holds 50.00", async () => {
    answers.review = reviewed({
      refunds: [refund(1, 4000)],
      recorded: [
        line("debit", 4000, { fundName: "Field work in Asia" }),
        line("credit", 4000, { fundName: "Field work in Asia" }),
      ],
      shortfalls: [
        { fundId: "fund-one", fundName: "Field work in Asia", amount: 4000 },
      ],
    });
    const view = await show();
    await toStepTwo(view);
    const text = says(view);
    expect(text).toContain("This leaves a donor restriction short");
    expect(text).toContain(
      "More goes back than is left of the gifts with the same donor restriction in:",
    );
    expect(text).toContain("Field work in Asia: $40.00 short");
    expect(text).not.toContain("gifts with donor restrictions in:");
    expect(text).not.toContain("restricted fund short");
  });

  it("shows both sides of the entry in words for money that goes back", async () => {
    const view = await show();
    await toStepTwo(view);

    const rows = within(
      view.getByRole("table", { name: "Fund: Water wells" }),
    ).getAllByRole("row");

    expect(rows[1]?.textContent).toMatch(
      /^4000 ContributionsLess from gifts with donor restrictions1 refund or failed refund.*\$25\.00$/u,
    );
    expect(rows[2]?.textContent).toMatch(
      /^1100 ClearingMoney going back through the payment processor.*\$25\.00$/u,
    );
    expect(says(view)).toContain(
      "By version 4 of your rules for gifts, version 2 of your rules under “When something changes later” and version 3 of the funds",
    );
  });

  it("says that there is nothing to release, and what the opening holds already", async () => {
    answers.review = reviewed({ ...NOTHING_LEFT, inTheOpening: 2 });
    const view = mount();
    await view.findByText("No refunds to release.");
    expect(says(view)).toContain(
      "2 refunds from before your books opened are already in your opening balances, so they aren’t released here.",
    );
  });

  it("shows that it loads, that it failed, and nothing for books that never started", async () => {
    answers.review = lost;
    const view = mount();
    expect(
      view.getByRole("status", { name: "Loading the refunds to release" }),
    ).toBeTruthy();
    await view.findByText("Your refunds couldn’t load");
    answers.review = json({ state: "books_not_started" });
    click(view, "Try again");
    await waitFor(() => {
      expect(view.queryByRole("heading", { name: "Refunds" })).toBeNull();
    });
  });

  it("keeps the last review when a refresh fails, and says it may be old", async () => {
    const view = await show();
    answers.review = lost;
    await refresh();
    await view.findByText("These refunds may be old");
    expect(itemsOf(view)).toHaveLength(2);
  });
});

describe("AL-1091: the release of refunds", () => {
  it("sends exactly the reviewed refunds and digest, then starts over", async () => {
    const view = await writing("All\n checked.");
    expect(view.getByRole("form").textContent).toContain(
      "Release and post into February 2026: 1 refund, $25.00?",
    );
    answers.review = reviewed(NOTHING_LEFT);
    answers.list = listed(MADE);
    click(view, "Release and post");
    await view.findByText("No refunds to release.");
    expect(sent.mock.calls).toEqual([
      [
        {
          legalEntityId: ENTITY,
          refunds: [{ refundId: idOf(1), treatment: "own_date" }],
          reviewSha256: SHA,
          reason: "All checked.",
          commandId: sent.mock.calls[0]?.[0].commandId,
        },
      ],
    ]);
    await waitFor(() => {
      expect(document.activeElement?.textContent).toBe("Refunds");
    });
    expect(view.getByText("The refunds are posted")).toBeTruthy();
    expect(view.queryByRole("alert")).toBeNull();
  });

  it("says that the refunds were released when the page can’t load it", async () => {
    const view = await writing();
    answers.review = lost;
    answers.list = lost;
    click(view, "Release and post");
    await view.findByText("The refunds are posted");
    expect(view.getByText(/couldn’t load the change/u)).toBeTruthy();
  });

  const changedNotice = async (view: View) => {
    await view.findByText("Changed since you looked");
    const [notice, ...others] = view.getAllByRole("alert");
    expect(others).toEqual([]);

    return notice?.textContent;
  };

  it.each([
    [
      "other figures",
      { reviewSha256: OTHER_SHA },
      "Step 1 of 2: What happened",
    ],
    ["no refund at all", NOTHING_LEFT, "No refunds to release."],
  ] as const)(
    "keeps what a person wrote when the review changed to %s, asks them to look again and sends nothing",
    async (_, extra, place) => {
      const view = await writing("Agreed with the bank.");
      answers.review = reviewed(extra);
      await refresh();
      await changedNotice(view);
      expect(document.activeElement?.textContent).toBe("Review again");
      expect(view.getByLabelText(CHECKED)).toHaveProperty(
        "value",
        "Agreed with the bank.",
      );
      expect(view.queryByRole("button", { name: /^Release/u })).toBeNull();
      fireEvent.submit(view.getByRole("form"));
      expect(sent).not.toHaveBeenCalled();
      click(view, "Review again");
      await waitFor(() => {
        expect(document.activeElement?.textContent).toBe(place);
      });
      answers.review = reviewed({ reviewSha256: OTHER_SHA });
      await refresh();
      await toStepTwo(view);
      click(view, START);
      expect(view.getByLabelText(CHECKED)).toHaveProperty(
        "value",
        "Agreed with the bank.",
      );
      click(view, "Release and post");
      await waitFor(() => {
        expect(sent).toHaveBeenCalledOnce();
      });
      expect(sent.mock.calls[0]?.[0]).toMatchObject({
        reviewSha256: OTHER_SHA,
        reason: "Agreed with the bank.",
      });
    },
  );

  it("doesn’t take a cancelled form for a new look", async () => {
    const view = await writing();
    answers.review = reviewed({ reviewSha256: OTHER_SHA });
    await refresh();
    await changedNotice(view);
    click(view, "Cancel");
    expect(view.queryByRole("form")).toBeNull();
    expect(view.getByText("Changed since you looked")).toBeTruthy();
    expect(view.queryByRole("button", { name: START })).toBeNull();
  });

  it("says which refunds dropped out, which are new, and which go elsewhere or have other figures", async () => {
    answers.review = reviewed({
      refunds: [refund(1, 100), refund(2, 200), refund(3, 300), refund(4, 400)],
    });
    const view = await show();
    await toStepTwo(view);
    answers.review = reviewed({
      refunds: [
        waiting(2, "refund_in_another_month", {
          accountingDate: "2026-03-01",
        }),
        refund(3, 300, { accountingDate: "2026-02-01" }),
        refund(4, 400),
        refund(5, 500, { event: "refund_returned" }),
        refund(6, 600),
      ],
      reviewSha256: OTHER_SHA,
    });
    await refresh();
    const notice = await changedNotice(view);

    for (const words of [
      "No longer in this release: 1 refund, $1.00.",
      "Now goes into another month: 1 refund, $2.00.",
      "New in this release: 1 refund, $6.00 out; 1 failed refund, $5.00 back.",
      "Now with other figures or another date: 1 refund, $3.00.",
    ]) {
      expect(notice).toContain(words);
    }

    expect(notice).not.toContain("$4.00");
  });

  it.each([
    ["amount", { amount: 900 }],
    [
      "recorded lines",
      {
        recorded: [{ accountRole: "refund", fundId: "fund-one", amount: 700 }],
      },
    ],
  ] satisfies [string, Partial<ReviewedRefund>][])(
    "names a refund with the same date and another %s",
    async (_, extra) => {
      answers.review = reviewed({ refunds: [refund(1, 700)] });
      const view = await show();
      await toStepTwo(view);
      answers.review = reviewed({
        refunds: [refund(1, 700, extra)],
        reviewSha256: OTHER_SHA,
      });
      await refresh();
      await expect(changedNotice(view)).resolves.toContain(
        "Now with other figures or another date: 1 refund",
      );
    },
  );

  const EARLIER: Partial<RefundReview> = {
    months: [
      { periodStart: "2026-01-01", state: "open", refunds: 1 },
      { periodStart: "2026-02-01", state: "open", refunds: 1 },
    ],
    periodStart: "2026-01-01",
    refunds: [
      refund(3, 900, { accountingDate: "2026-01-25" }),
      waiting(1, "refund_in_another_month", {
        amount: 2500,
        accountingDate: "2026-02-10",
      }),
    ],
    reviewSha256: OTHER_SHA,
  };

  it("stays in the month a person is in when an earlier one appears, and keeps what they wrote", async () => {
    const view = await writing("Agreed with the bank.");
    await waitFor(() => {
      expect(asked.mock.lastCall?.[0]).toMatchObject({
        periodStart: "2026-02-01",
      });
    });
    answers.review = async () =>
      await reviewed(
        asked.mock.lastCall?.[0].periodStart === "2026-02-01"
          ? { months: EARLIER.months }
          : EARLIER,
      )();
    await refresh();
    await view.findByRole("combobox", { name: "Month in your books" });
    expect(view.queryByRole("alert")).toBeNull();
    expect(view.getByLabelText(CHECKED)).toHaveProperty(
      "value",
      "Agreed with the bank.",
    );
    click(view, "Release and post");
    await waitFor(() => {
      expect(sent).toHaveBeenCalledOnce();
    });
  });

  it("never says that a refund goes elsewhere when its date is the same", async () => {
    const view = await show();
    await toStepTwo(view);
    answers.review = reviewed(EARLIER);
    await refresh();
    const notice = await changedNotice(view);
    expect(notice).toContain("No longer in this release: 1 refund, $25.00.");
    expect(notice).not.toContain("another month");
  });

  it("starts at the first step when a person takes another month, also from the second", async () => {
    const months: RefundReview["months"] = [
      { periodStart: "2026-02-01", state: "open", refunds: 1 },
      { periodStart: "2026-03-01", state: "open", refunds: 1 },
    ];

    answers.review = reviewed({ months });
    const view = await show();
    await toStepTwo(view);
    answers.review = reviewed({
      months,
      periodStart: "2026-03-01",
      reviewSha256: OTHER_SHA,
    });
    await pick(view, "Month in your books", "March 2026: 1 to release");
    await view.findByRole("heading", { name: /^Step 1 of 2/u });
    expect(view.queryByRole("alert")).toBeNull();
  });

  it("shows what was sent while it is being posted, whatever the review says by then", async () => {
    const view = await writing();

    const { promise: held, resolve: answer } =
      Promise.withResolvers<undefined>();

    answers.write = async () => {
      await held;

      return await applied();
    };

    click(view, "Release and post");
    await waitFor(() => {
      expect(sent).toHaveBeenCalledOnce();
    });
    answers.review = reviewed({
      refunds: [refund(1, 9900)],
      inTheOpening: 1,
      reviewSha256: OTHER_SHA,
    });
    await refresh();
    await view.findByText(/^1 refund from before your books opened/u);
    expect(view.getByRole("form").textContent).toContain(
      "Release and post into February 2026: 1 refund, $25.00?",
    );
    expect(says(view)).not.toContain("$99.00");
    expect(view.queryByText("Changed since you looked")).toBeNull();
    answer(undefined);
    await view.findByText("The refunds are posted");
  });

  it("forgets the choices of a person after their release", async () => {
    answers.review = reviewed(CHOOSING);
    const view = await show();
    answers.review = reviewed(CHOSEN);
    await choose(view, "The first open month, March 2026");
    await toStepTwo(view);
    click(view, START);
    fireEvent.change(
      view.getByLabelText(
        "What did you check, and why do they go into this month?",
      ),
      { target: { value: "Agreed." } },
    );
    answers.review = reviewed(NOTHING_LEFT);
    answers.list = listed(MADE);
    click(view, "Release and post");
    await view.findByText("No refunds to release.");
    await waitFor(() => {
      expect(asked.mock.lastCall?.[0]).toMatchObject({ refunds: [] });
    });
  });

  it("says that nothing was released when something changed first", async () => {
    const view = await writing();
    refuse();
    answers.review = reviewed({ reviewSha256: OTHER_SHA });
    click(view, "Release and post");
    await view.findByText("Nothing was posted");
    expect(view.getByText(REFUNDS_CHANGED)).toBeTruthy();
    expect(view.getByText("Changed since you looked")).toBeTruthy();
    expect(view.getAllByRole("alert")).toHaveLength(1);
  });

  it("repeats a lost request with the same command, and stops once the page shows it", async () => {
    const view = await writing();
    answers.write = lost;
    click(view, "Release and post");
    await view.findByText("The release isn’t confirmed");
    expect(says(view)).toContain("they won’t be posted twice");
    click(view, "Release and post");
    await waitFor(() => {
      expect(sent).toHaveBeenCalledTimes(2);
    });
    const [first, second] = sent.mock.calls.map(([body]) => body.commandId);
    expect(second).toBe(first);
    answers.review = reviewed(NOTHING_LEFT);
    answers.list = listed(MADE);
    await refresh();
    await view.findByText("The refunds are posted");
    expect(view.queryByRole("form")).toBeNull();
  });

  it("offers no release to a person who may only look, and closes the form when the right goes away", async () => {
    const view = await writing();
    answers.review = reviewed({ mayRelease: false });
    await refresh();
    await waitFor(() => {
      expect(view.queryByRole("form")).toBeNull();
    });
    expect(document.activeElement).toBe(
      view.getByRole("heading", { name: /^Step 2 of 2/u }),
    );
    expect(says(view)).toContain(
      "You can’t release refunds any more. Finance staff and administrators of this organization can.",
    );
  });

  it("says that a month is soft closed before they release", async () => {
    answers.review = reviewed({ periodState: "soft_closed" });
    const view = await writing();
    expect(view.getByRole("form").textContent).toContain(
      "February 2026 is soft closed. You may still release refunds into it.",
    );
  });
});

describe("AL-1091: a release of refunds in the list", () => {
  it("never shows one sum of refunds and failed refunds", async () => {
    answers.list = listed({
      ...MADE,
      giftCount: 3,
      amount: 8000,
      refundTotals: {
        refunded: { refunds: 2, amount: 5000 },
        returned: { refunds: 1, amount: 3000 },
      },
    });

    const view = render(
      <QueryClientProvider client={client}>
        <Releases legalEntityId={ENTITY} />
      </QueryClientProvider>,
    );

    await view.findByText(
      /2 refunds, \$50\.00 out; 1 failed refund, \$30\.00 back/u,
    );
    expect(says(view)).not.toContain("$80.00");
  });

  it("shows its refunds with both dates, and what it left short", async () => {
    answers.list = listed(MADE);

    const view = render(
      <QueryClientProvider client={client}>
        <Releases legalEntityId={ENTITY} />
      </QueryClientProvider>,
    );

    fireEvent.click(
      await view.findByRole("button", { name: "Show release 2" }),
    );
    await view.findByText(/^1 entry, one for each refund$/u);
    expect(says(view)).toContain("February 2026: 1 refund, $25.00Released");
    expect(says(view)).toContain("In this release: 1 refund, $25.00.");
    expect(says(view)).toContain(
      "Refund of $25.00, from the gift of January 5, 2026: went back January 20, 2026, in the books February 1, 2026",
    );
    expect(says(view)).toContain("This release left a donor restriction short");
    expect(says(view)).toContain(
      "More goes back than is left of the gifts with the same donor restriction in:",
    );
    expect(says(view)).toContain("Water wells: $7.00 short");
    expect(
      view.getByRole("button", {
        name: "Show entry of February 1, 2026, refund of $25.00",
      }),
    ).toBeTruthy();
  });
});
