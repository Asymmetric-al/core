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

import { CostReleases } from "../../../../../apps/admin/app/(app)/accounting/cost-releases";
import { Releases } from "../../../../../apps/admin/app/(app)/accounting/releases";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import {
  COSTS_CHANGED,
  COST_RELEASE_BLOCKED,
  LATE_COSTS,
  UNREAD_COSTS,
} from "../../../../../packages/api/src/admin/accounting/cost-releases-answer";
import type {
  CostDecision,
  CostReview,
  ReviewedCost,
} from "../../../../../packages/api/src/admin/accounting/cost-releases-answer";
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

const START = "Release and post these fees";

const WHERE = "Where do these fees go in your books?";

const FIRST_OPEN = "The first day of the first open month, March 2026";

const idOf = (place: number) =>
  `11111111-1111-4111-8111-${String(place).padStart(12, "0")}`;

const cost = (
  place: number,
  amount: number,
  extra: Partial<ReviewedCost> = {},
): ReviewedCost => ({
  costId: idOf(place),
  componentId: `txn_${place}`,
  sourceId: `ch_${place}`,
  sourceKind: "charge",
  class: "charge",
  event: "processor_cost",
  accountRole: "processor_fee",
  amount,
  whole: amount,
  bookedBefore: 0,
  state: "in",
  reason: null,
  inTheWay: null,
  happenedOn: "2026-02-10",
  recordedOn: "2026-02-11",
  accountingDate: "2026-02-10",
  ...extra,
});

const unread = (place: number, reason: ReviewedCost["reason"]) =>
  cost(place, 0, {
    class: null,
    event: null,
    accountRole: null,
    amount: null,
    whole: null,
    state: "waits",
    reason,
    accountingDate: null,
  });

const READY: CostDecision = {
  state: "ready",
  reason: null,
  treatment: "own_date",
  treatments: ["own_date"],
  firstOpenMonth: null,
};

const line = (
  side: "debit" | "credit",
  amount: number,
  extra: Partial<RecordedLine> = {},
): RecordedLine => ({
  side,
  accountRole: side === "debit" ? "processor_fee" : "processor_clearing",
  account:
    side === "debit"
      ? { accountId: "two", number: "5300", name: "Card fees" }
      : { accountId: "one", number: "1100", name: "Clearing" },
  fundId: "fund-one",
  fundName: "General",
  donorRestriction: side === "debit" ? "without_donor_restrictions" : null,
  purpose: null,
  amount,
  gifts: [],
  ...extra,
});

const REVIEW: CostReview = {
  legalEntityId: ENTITY,
  openingDate: "2026-01-01",
  inTheOpening: 0,
  inOtherCurrency: 0,
  evidence: { accounts: 1, knownUntil: "2026-03-02T10:00:00Z" },
  limit: 100,
  stoppedBy: null,
  nextAfter: null,
  mayRelease: true,
  mayChoose: true,
  months: [{ monthStart: "2026-02-01", state: "open", costs: 2 }],
  monthStart: "2026-02-01",
  periodStart: "2026-02-01",
  periodState: "open",
  decision: READY,
  policyVersion: 5,
  correctionVersion: null,
  blocks: [],
  costs: [cost(1, 320), cost(2, 146, { happenedOn: "2026-02-12" })],
  recorded: [line("debit", 466), line("credit", 466)],
  reviewSha256: SHA,
};

const MADE: ReleaseSummary = {
  id: "release-three",
  sequence: 3,
  holds: "costs",
  refundTotals: null,
  costTotals: {
    charged: { costs: 2, amount: 466 },
    returned: { costs: 0, amount: 0 },
  },
  payoutTotals: null,
  periodStart: "2026-02-01",
  currency: "usd",
  giftCount: 2,
  amount: 466,
  reason: "All checked.",
  releasedAt: "2026-03-03T10:00:00Z",
  releasedByName: "Ada Finance",
  reviewSha256: SHA,
};

const releasedOn = (happenedOn: string, accountingDate = happenedOn) => ({
  happenedOn,
  recordedOn: "2026-02-13",
  accountingDate,
  treatment: "own_date" as const,
});

const DETAIL: ReleaseDetail = {
  ...MADE,
  legalEntityId: ENTITY,
  policyVersion: 5,
  mappingVersion: null,
  evidenceSha256: OTHER_SHA,
  gifts: [],
  refunds: [],
  costs: [
    {
      costId: idOf(1),
      componentId: "txn_1",
      event: "processor_cost",
      class: "charge",
      accountRole: "processor_fee",
      amount: 320,
      entryId: "entry-1",
      dates: releasedOn("2026-02-10"),
    },
    {
      costId: idOf(2),
      componentId: "txn_2",
      event: "processor_cost",
      class: "provider_fee",
      accountRole: "processor_fee",
      amount: 146,
      entryId: "entry-2",
      dates: releasedOn("2026-01-31", "2026-02-01"),
    },
  ],
  payouts: [],
  money: [],
  shortfalls: [],
  recorded: [
    line("debit", 466, { gifts: [idOf(1), idOf(2)] }),
    line("credit", 466, { gifts: [idOf(1), idOf(2)] }),
  ],
};

const CHOOSING: Partial<CostReview> = {
  months: [{ monthStart: "2026-02-01", state: "hard_closed", costs: 1 }],
  periodStart: null,
  periodState: null,
  decision: {
    state: "choose",
    reason: "several_ways",
    treatment: null,
    treatments: ["first_open_month", "reopen_own_month"],
    firstOpenMonth: "2026-03-01",
  },
  costs: [
    cost(1, 320, {
      state: "choose",
      reason: "several_ways",
      accountingDate: null,
    }),
  ],
  recorded: [],
  reviewSha256: null,
};

const CHOSEN: Partial<CostReview> = {
  ...CHOOSING,
  periodStart: "2026-03-01",
  periodState: "open",
  correctionVersion: 2,
  decision: {
    state: "ready",
    reason: null,
    treatment: "first_open_month",
    treatments: ["first_open_month", "reopen_own_month"],
    firstOpenMonth: "2026-03-01",
  },
  costs: [cost(1, 320, { accountingDate: "2026-03-01" })],
  recorded: [line("debit", 320), line("credit", 320)],
  reviewSha256: SHA,
};

const NOTHING_LEFT: Partial<CostReview> = {
  months: [],
  monthStart: null,
  periodStart: null,
  periodState: null,
  decision: null,
  costs: [],
  recorded: [],
  reviewSha256: null,
};

type Answer = () => Promise<Response>;

const json =
  (...answer: Parameters<typeof Response.json>): Answer =>
  () =>
    Promise.resolve(Response.json(...answer));

const reviewed = (extra: Partial<CostReview> = {}) =>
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
  sequence: 3,
});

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

      if (address === `${ROUTE}/costs/review`) {
        asked(body);

        return answers.review();
      }

      if (address !== `${ROUTE}/costs`) {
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
      <CostReleases legalEntityId={ENTITY} />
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

const groupsOf = (view: View, name = "Fees not released yet") =>
  [...view.getByRole("list", { name }).children].map(
    (group) => group.textContent,
  );

const refresh = async () => await client.refetchQueries();

async function pick(view: View, label: string, name: string) {
  fireEvent.click(view.getByRole("combobox", { name: label }));
  const option = await view.findByRole("option", { name });
  fireEvent.pointerDown(option);
  fireEvent.click(option);
}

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

describe("AL-3702: the review of the payment processor's fees", () => {
  it("counts and adds up the fees of a month by kind, and lists each with its day", async () => {
    answers.review = reviewed({
      costs: [
        cost(1, 320),
        cost(2, 146, { happenedOn: "2026-02-12" }),
        cost(3, 1500, { class: "dispute", accountRole: "dispute_fee" }),
        cost(4, 60, { event: "processor_cost_returned", whole: -60 }),
        cost(5, 200, { class: "provider_fee" }),
      ],
    });
    const view = await show();
    expect(says(view)).toContain(
      "In this release, into February 2026: 4 fees, $21.66; 1 fee given back, $0.60.",
    );
    expect(groupsOf(view)).toStrictEqual([
      "Fees for payments$4.662 fees: Fees for paymentsFebruary 10, 2026, $3.20February 12, 2026, $1.46",
      "Fees for disputes$15.001 fee: Fees for disputesFebruary 10, 2026, $15.00",
      "Fees for payments, given back$0.601 fee: Fees for payments, given backFebruary 10, 2026, $0.60",
      "Other fees of the payment processor$2.001 fee: Other fees of the payment processorFebruary 10, 2026, $2.00",
    ]);
    expect(says(view)).toContain(
      "Each fee goes into your books on its own day.",
    );
    expect(says(view)).toContain(
      "Asym has read your payment processor’s fees up to",
    );
  });

  it("says from what to what the payment processor changed a fee that was released before", async () => {
    answers.review = reviewed({
      costs: [cost(1, 30, { whole: 350, bookedBefore: 320 })],
    });
    expect(says(await show())).toContain(
      "The payment processor changed this fee: from $3.20, already in your books, to $3.50.",
    );
  });

  it("has true words for every reason a fee waits by itself, and never an amount it doesn't know", async () => {
    answers.review = reviewed({
      ...NOTHING_LEFT,
      monthStart: "2026-02-01",
      costs: UNREAD_COSTS.map((reason, place) => unread(place, reason)),
    });
    const view = await show();
    const groups = groupsOf(view, "Fees that wait");
    expect(groups.join(" ")).not.toMatch(/[a-z]_[a-z]|undefined|\$/u);
    expect(groups).toHaveLength(5);
    expect(says(view)).toContain("None of these fees can be released now.");
    expect(view.queryByRole("button", { name: NEXT })).toBeNull();
  });

  it("names the entry by hand that has to go before Asym books a fee", async () => {
    answers.review = reviewed({
      costs: [
        cost(1, 320),
        cost(2, 1500, {
          state: "waits",
          reason: "booked_by_hand",
          accountingDate: null,
          inTheWay: { entryId: "entry-one", entryDate: "2026-02-12" },
        }),
        cost(3, 700, { state: "waits", reason: "more_than_moved" }),
      ],
    });
    const view = await show();
    const groups = groupsOf(view, "Fees that wait");
    expect(groups).toHaveLength(2);
    expect(groups.join(" ")).toContain(
      "Booked by hand on February 12, 2026$15.00Take that entry back under “Refunds and disputes”, in “Decided so far”. Then Asym books the fee.",
    );
    expect(groups.join(" ")).not.toMatch(/[a-z]_[a-z]|undefined/u);
    expect(groupsOf(view, "Fees not released yet")).toHaveLength(1);
  });

  it("releases the fees it is sure of while others wait", async () => {
    answers.review = reviewed({
      costs: [cost(1, 320), unread(2, "cost_not_read")],
    });
    const view = await show();
    expect(says(view)).toContain(
      "In this release, into February 2026: 1 fee, $3.20.",
    );
    expect(groupsOf(view, "Fees that wait")).toStrictEqual([
      expect.stringMatching(
        /^Not confirmed by the payment processor yetAsym reads it again by itself\./u,
      ),
    ]);
    expect(view.getByRole("button", { name: NEXT })).toBeTruthy();
  });

  it.each(LATE_COSTS)(
    "says once for the whole month why its fees wait (%s)",
    async (reason) => {
      answers.review = reviewed({
        ...CHOOSING,
        decision: {
          state: "waits",
          reason,
          treatment: null,
          treatments: [],
          firstOpenMonth: null,
        },
        costs: [1, 2].map((place) =>
          cost(place, 320, { state: "waits", reason, accountingDate: null }),
        ),
      });
      const view = await show();
      expect(view.getAllByRole("note")).toHaveLength(1);
      expect(says(view)).not.toMatch(/[a-z]_[a-z]|undefined/u);
      expect(groupsOf(view)).toHaveLength(1);
      expect(view.queryByRole("button", { name: NEXT })).toBeNull();
    },
  );

  it.each([
    ["cost_fund_missing", "Say first which fund pays"],
    ["cost_fund_not_usable", "Choose another one"],
  ] as const)(
    "says what a team does when no fund can take the fees (%s)",
    async (reason, words) => {
      answers.review = reviewed({
        costs: [cost(1, 320, { state: "held" })],
        recorded: [],
        blocks: [{ cause: "policy", reason, accountRole: null }],
        reviewSha256: null,
      });
      const view = await show();
      expect(COST_RELEASE_BLOCKED[reason]).toContain(words);
      expect(view.getByText(COST_RELEASE_BLOCKED[reason])).toBeTruthy();
      expect(view.queryByRole("button", { name: NEXT })).toBeNull();
    },
  );

  it("names the account that is missing in words", async () => {
    answers.review = reviewed({
      blocks: [
        {
          cause: "account",
          reason: "account_unknown",
          accountRole: "dispute_fee",
        },
      ],
      reviewSha256: null,
    });
    expect(says(await show())).toContain(
      `For fees for disputes: ${COST_RELEASE_BLOCKED.account_unknown}`,
    );
  });

  it("asks once where the fees of a closed month go, and sends the answer for that month", async () => {
    answers.review = reviewed(CHOOSING);
    const view = await show();
    expect(asked.mock.lastCall?.[0]).toEqual({
      legalEntityId: ENTITY,
      monthStart: null,
      after: null,
      treatment: null,
    });
    answers.review = reviewed(CHOSEN);
    await pick(view, WHERE, FIRST_OPEN);
    await view.findByRole("button", { name: NEXT });
    expect(asked.mock.lastCall?.[0]).toEqual({
      legalEntityId: ENTITY,
      monthStart: "2026-02-01",
      after: null,
      treatment: "first_open_month",
    });
    expect(says(view)).toContain(
      "They go into your books on March 1, 2026, the first day of the first open month.",
    );
    await toStepTwo(view);
    expect(says(view)).toContain(
      "By version 5 of your rules for gifts and version 2 of your rules under “When something changes later”.",
    );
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
    await view.findByText("No fees to release.");
    expect(sent.mock.calls[0]?.[0]).toMatchObject({
      costIds: [idOf(1)],
      treatment: "first_open_month",
      reason: "Agreed.",
    });
    expect(asked.mock.lastCall?.[0]).toEqual({
      legalEntityId: ENTITY,
      monthStart: null,
      after: null,
      treatment: null,
    });
  });

  it("never shows the answer for one month as the answer for another", async () => {
    answers.review = reviewed(CHOOSING);
    const view = await show();
    answers.review = reviewed({ ...CHOOSING, monthStart: "2026-01-01" });
    await pick(view, WHERE, FIRST_OPEN);
    await waitFor(() => {
      expect(asked.mock.lastCall?.[0]).toMatchObject({
        treatment: "first_open_month",
      });
    });
    await waitFor(() => {
      expect(view.getByRole("combobox", { name: WHERE }).textContent).toContain(
        "Not chosen yet",
      );
    });
  });

  it("never takes the answer for one month along to the next fees of another", async () => {
    answers.review = reviewed(CHOOSING);
    const view = await show();
    answers.review = reviewed({
      ...CHOOSING,
      monthStart: "2026-01-01",
      stoppedBy: "costs",
      nextAfter: idOf(2),
    });
    await pick(view, WHERE, FIRST_OPEN);
    await view.findByRole("button", { name: "Next fees" });
    click(view, "Next fees");
    await waitFor(() => {
      expect(asked.mock.lastCall?.[0]).toMatchObject({
        monthStart: "2026-01-01",
        after: idOf(2),
        treatment: null,
      });
    });
  });

  it("asks nothing any more once a closed month was reopened", async () => {
    answers.review = reviewed(CHOOSING);
    const view = await show();
    answers.review = reviewed();
    await pick(view, WHERE, FIRST_OPEN);
    await waitFor(() => {
      expect(view.queryByRole("combobox", { name: WHERE })).toBeNull();
    });
    await toStepTwo(view);
    click(view, START);
    expect(view.getByLabelText(CHECKED)).toBeTruthy();
  });

  it("offers no choice to a person who may not make it, and says who can", async () => {
    answers.review = reviewed({ ...CHOOSING, mayChoose: false });
    const view = await show();
    expect(view.queryByRole("combobox")).toBeNull();
    expect(view.getByRole("note").textContent).toBe(
      "This month is hard closedSomeone who may post to closed months chooses where its fees go.",
    );
  });

  it("takes another month without the place and the answer of the last one", async () => {
    const months: CostReview["months"] = [
      { monthStart: "2026-02-01", state: "hard_closed", costs: 1 },
      { monthStart: "2026-03-01", state: "soft_closed", costs: 1200 },
    ];

    answers.review = reviewed({ ...CHOOSING, months });
    const view = await show();
    answers.review = reviewed({ ...CHOSEN, months });
    await pick(view, WHERE, "Their own month, once a person reopens it");
    await view.findByRole("button", { name: NEXT });
    await pick(
      view,
      "Month of the fees",
      "March 2026, soft closed: 1,200 fees",
    );
    await waitFor(() => {
      expect(asked.mock.lastCall?.[0]).toEqual({
        legalEntityId: ENTITY,
        monthStart: "2026-03-01",
        after: null,
        treatment: null,
      });
    });
  });

  it("walks through more fees than one release holds, in the same month", async () => {
    answers.review = reviewed({ stoppedBy: "costs", nextAfter: idOf(2) });
    const view = await show();
    expect(says(view)).toContain(
      "One release takes up to 100 fees, so this part stops there.",
    );
    answers.review = reviewed();
    click(view, "Next fees");
    await view.findByRole("button", { name: "First fees" });
    expect(asked.mock.lastCall?.[0]).toMatchObject({
      monthStart: "2026-02-01",
      after: idOf(2),
    });
    await view.findByText("These are the last fees of this month.");
    await waitFor(() => {
      expect(document.activeElement?.textContent).toBe("Processing fees");
    });
  });

  it("shows both sides of the entries as a cost, and no list of gifts", async () => {
    const view = await show();
    await toStepTwo(view);

    const rows = within(view.getByRole("table", { name: "Fund: General" }))
      .getAllByRole("row")
      .map(({ textContent }) => textContent);

    expect(rows.slice(1, 3)).toStrictEqual([
      "5300 Card feesCost of your organization: processing fees$4.66",
      "1100 ClearingKept by the payment processor$4.66",
    ]);
    expect(says(view)).toContain("No gift changes");
    expect(says(view)).toContain("By version 5 of your rules for gifts.");
  });

  it("says that there is nothing to release, what the opening holds, and what it can't record", async () => {
    answers.review = reviewed({
      ...NOTHING_LEFT,
      inTheOpening: 12,
      inOtherCurrency: 1,
      evidence: { accounts: 1, knownUntil: null },
    });
    const view = mount();
    await view.findByText("No fees to release.");
    expect(says(view)).toContain(
      "12 fees from before your books opened are already in your opening balances",
    );
    expect(says(view)).toContain("1 fee in another currency isn’t released");
    expect(says(view)).toContain("so fees may still be missing here");
  });

  it("shows that it loads, that it failed, and nothing for books that never started", async () => {
    answers.review = lost;
    const view = mount();
    expect(
      view.getByRole("status", { name: "Loading the fees to release" }),
    ).toBeTruthy();
    await view.findByText("Your fees couldn’t load");
    answers.review = json({ state: "books_not_started" });
    click(view, "Try again");
    await waitFor(() => {
      expect(
        view.queryByRole("heading", { name: "Processing fees" }),
      ).toBeNull();
    });
  });
});

describe("AL-3702: the release of the payment processor's fees", () => {
  it("sends exactly the reviewed fees and digest, then starts over", async () => {
    answers.review = reviewed({
      costs: [cost(1, 320), cost(2, 146), unread(3, "cost_not_read")],
    });
    const view = await writing("All\n checked.");
    expect(view.getByRole("form").textContent).toContain(
      "Release and post into February 2026: 2 fees, $4.66?",
    );
    answers.review = reviewed(NOTHING_LEFT);
    answers.list = listed(MADE);
    click(view, "Release and post");
    await view.findByText("No fees to release.");
    expect(sent.mock.calls).toEqual([
      [
        {
          legalEntityId: ENTITY,
          costIds: [idOf(1), idOf(2)],
          treatment: "own_date",
          reviewSha256: SHA,
          reason: "All checked.",
          commandId: sent.mock.calls[0]?.[0].commandId,
        },
      ],
    ]);
    expect(view.getByText("The fees are posted")).toBeTruthy();
    await waitFor(() => {
      expect(document.activeElement?.textContent).toBe("Processing fees");
    });
  });

  it("says which fees dropped out, which are new, and which the payment processor changed", async () => {
    answers.review = reviewed({
      costs: [cost(1, 100), cost(2, 200), cost(3, 300)],
    });
    const view = await writing("Agreed with the bank.");
    answers.review = reviewed({
      costs: [
        cost(12, 250, { componentId: "txn_2" }),
        cost(3, 300),
        cost(4, 400),
      ],
      reviewSha256: OTHER_SHA,
    });
    await refresh();
    const notice = await view.findByRole("alert");

    for (const words of [
      "No longer in this release: 1 fee, $1.00.",
      "New in this release: 1 fee, $4.00.",
      "Now with another amount or another date: 1 fee, $2.50.",
    ]) {
      expect(notice.textContent).toContain(words);
    }

    expect(notice.textContent).not.toContain("$3.00");
    fireEvent.submit(view.getByRole("form"));
    expect(sent).not.toHaveBeenCalled();
    click(view, "Review again");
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
      costIds: [idOf(12), idOf(3), idOf(4)],
      reviewSha256: OTHER_SHA,
    });
  });

  it("says that nothing was released when something changed first", async () => {
    const view = await writing();
    answers.write = json(
      { code: "stale", error: COSTS_CHANGED },
      { status: 409 },
    );
    answers.review = reviewed({ reviewSha256: OTHER_SHA });
    click(view, "Release and post");
    await view.findByText("Nothing was posted");
    expect(view.getByText(COSTS_CHANGED)).toBeTruthy();
  });

  it("repeats a lost request with the same command, and stops once the page shows it", async () => {
    const view = await writing();
    answers.write = lost;
    click(view, "Release and post");
    await view.findByText("The release isn’t confirmed");
    click(view, "Release and post");
    await waitFor(() => {
      expect(sent).toHaveBeenCalledTimes(2);
    });
    const [first, second] = sent.mock.calls.map(([body]) => body.commandId);
    expect(second).toBe(first);
    answers.review = reviewed(NOTHING_LEFT);
    answers.list = listed(MADE);
    await refresh();
    await view.findByText("The fees are posted");
  });

  it("offers no release to a person who may only look", async () => {
    answers.review = reviewed({ mayRelease: false });
    const view = await show();
    await toStepTwo(view);
    expect(view.queryByRole("button", { name: START })).toBeNull();
    expect(says(view)).toContain(
      "Finance staff and administrators of this organization can release fees.",
    );
  });
});

describe("AL-3702: a release of fees in the list", () => {
  const list = async () => {
    const view = render(
      <QueryClientProvider client={client}>
        <Releases legalEntityId={ENTITY} />
      </QueryClientProvider>,
    );

    await view.findByText("Release 3");

    return view;
  };

  it("never adds what was given back to what was charged", async () => {
    answers.list = listed({
      ...MADE,
      amount: 526,
      costTotals: {
        charged: { costs: 2, amount: 466 },
        returned: { costs: 1, amount: 60 },
      },
    });
    const view = await list();
    expect(says(view)).toContain("2 fees, $4.66; 1 fee given back, $0.60");
    expect(says(view)).not.toContain("$5.26");
  });

  it("opens to its fees, each with its own entry, and names no rules it didn't use", async () => {
    answers.list = listed(MADE);
    const view = await list();
    click(view, "Show release 3");
    await view.findByText(/^2 entries, one for each fee$/u);
    expect(says(view)).toContain("In this release: 2 fees, $4.66.");
    expect(says(view)).toContain("Fee for a payment: $3.20, February 10, 2026");
    expect(says(view)).toContain(
      "Other fee of the payment processor: $1.46, January 31, 2026, in the books February 1, 2026",
    );
    expect(
      view.getByText("Rules and funds:").nextElementSibling?.textContent,
    ).toBe("version 5 of your rules");
    expect(
      view.getByRole("button", {
        name: "Show entry of February 10, 2026, Fee for a payment: $3.20",
      }),
    ).toBeTruthy();
  });
});
