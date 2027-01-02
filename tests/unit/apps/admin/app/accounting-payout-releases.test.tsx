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

import { PayoutReleases } from "../../../../../apps/admin/app/(app)/accounting/payout-releases";
import { Releases } from "../../../../../apps/admin/app/(app)/accounting/releases";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import {
  DESTINATION_CHANGED,
  DESTINATION_PROBLEMS,
} from "../../../../../packages/api/src/admin/accounting/payout-destinations-answer";
import type { PayoutDestinations } from "../../../../../packages/api/src/admin/accounting/payout-destinations-answer";
import {
  LATE_PAYOUTS,
  MOVEMENT_WAITS,
  PAYOUTS_CHANGED,
  PAYOUT_RELEASE_BLOCKED,
  PAYOUT_WAITS,
} from "../../../../../packages/api/src/admin/accounting/payout-releases-answer";
import type { PayoutReview } from "../../../../../packages/api/src/admin/accounting/payout-releases-answer";
import type { ReleaseSummary } from "../../../../../packages/api/src/admin/accounting/releases-answer";
import { ENTITY } from "./accounting-chart-fixture";

import {
  ROUTE,
  DESTINATIONS,
  TITLE,
  SHA,
  OTHER_SHA,
  CHECKED,
  NEXT,
  START,
  WHERE,
  FIRST_OPEN,
  CODES,
  idOf,
  CHECKING,
  SHARES,
  left,
  arrived,
  waiting,
  REVIEW,
  NOTHING_IN,
  NOTHING_LEFT,
  MADE,
  DETAIL,
  CHOOSING,
  CHOSEN,
  destination,
  bankAccount,
  FOUND,
  LINKED,
} from "./accounting-payout-releases-fixture";

configure({ asyncUtilTimeout: 10_000 });

type Answer = () => Promise<Response>;

const json =
  (...answer: Parameters<typeof Response.json>): Answer =>
  () =>
    Promise.resolve(Response.json(...answer));

const reviewed = (extra: Partial<PayoutReview> = {}) =>
  json({ state: "found", review: { ...REVIEW, ...extra } });

const listed = (...releases: ReleaseSummary[]) =>
  json({
    state: "found",
    list: { legalEntityId: ENTITY, releases, nextBefore: null },
  });

const destined = (extra: Partial<PayoutDestinations> = {}) =>
  json({ state: "found", found: { ...FOUND, ...extra } });

const lost: Answer = () => Promise.reject(new TypeError("Failed to fetch"));

const applied: Answer = json({
  outcome: "applied",
  legalEntityId: ENTITY,
  releaseId: MADE.id,
  sequence: 4,
});

const saved: Answer = json({
  outcome: "applied",
  legalEntityId: ENTITY,
  revision: 1,
});

const answers = {
  review: reviewed(),
  list: listed(),
  destinations: destined(),
  write: applied,
  link: saved,
};

const bodySchema = z.looseObject({});

type Body = z.infer<typeof bodySchema>;

const asked = vi.fn<(body: Body) => void>();

const sent = vi.fn<(body: Body) => void>();

const linked = vi.fn<(body: Body) => void>();

const POSTS = new Map([
  [`${ROUTE}/payouts/review`, { seen: asked, answer: () => answers.review() }],
  [`${ROUTE}/payouts`, { seen: sent, answer: () => answers.write() }],
  [DESTINATIONS, { seen: linked, answer: () => answers.link() }],
]);

let client: QueryClient;

beforeEach(() => {
  answers.review = reviewed();
  answers.list = listed();
  answers.destinations = destined();
  answers.write = applied;
  answers.link = saved;
  asked.mockReset();
  sent.mockReset();
  linked.mockReset();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.stubGlobal("fetch", (address: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      const route = POSTS.get(address);

      if (!route) {
        throw new Error(`Nothing is sent to ${address}`);
      }

      route.seen(bodySchema.parse(JSON.parse(z.string().parse(init.body))));

      return route.answer();
    }

    if (address.startsWith(DESTINATIONS)) {
      return answers.destinations();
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
      <PayoutReleases legalEntityId={ENTITY} funds={[]} canManage />
    </QueryClientProvider>,
  );

async function show() {
  const view = mount();
  await view.findByRole("heading", { name: /^Step 1 of 2/u });
  await view.findByRole("heading", { name: "Where your payouts go" });

  return view;
}

type View = ReturnType<typeof mount>;

const says = (view: View) => view.container.textContent;

const click = (view: View, name: string | RegExp) =>
  fireEvent.click(view.getByRole("button", { name }));

const itemsOf = (view: View, name = "Payouts not released yet") => [
  ...view.getByRole("list", { name }).children,
];

const wordsOf = (view: View, name?: string) =>
  itemsOf(view, name).map(({ textContent }) => textContent);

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

const linkForm = async (view: View, name = /^Choose bank account/u) => {
  click(view, name);

  return await view.findByRole("form", {
    name: "Bank account these payouts go to",
  });
};

const why = (view: View, value = "The last four digits are the same.") =>
  fireEvent.change(view.getByLabelText("How do you know it’s this one?"), {
    target: { value },
  });

describe("AL-3702: the review of the payouts", () => {
  it("shows each step of a payout with its day, its amount, its bank account and its part of every fund", async () => {
    const view = await show();
    expect(says(view)).toContain(
      "In this release, into February 2026: 1 payout left your payment processor, $167.02; 1 payout arrived at your bank, $167.02.",
    );

    const [out, there] = wordsOf(view);
    expect(out).toContain(
      "Payout left your payment processor$167.02February 14, 2026. See this payout",
    );
    expect(there).toContain(
      "Payout arrived at your bank$167.02Expected February 16, 2026, Checking (ends in 4242). See this payout",
    );

    for (const part of [
      "4 funds",
      "General-$7.98",
      "Clean water$85.00",
      "School meals$40.00",
      "A missionary’s fund$50.00",
    ]) {
      expect(out).toContain(part);
    }

    expect(
      view
        .getAllByRole("link", { name: /^See this payout/u })
        .map((link) => link.getAttribute("href")),
    ).toStrictEqual([
      expect.stringContaining(`entity=${ENTITY}&payout=po_1`),
      expect.stringContaining(`entity=${ENTITY}&payout=po_1`),
    ]);
    expect(says(view)).toContain(
      "Each payout goes into your books on its own day.",
    );
    expect(says(view)).toContain(
      "Asym has read your payment processor’s payouts up to",
    );
  });

  it("says when the payment processor takes money from the bank, and when a payout comes back", async () => {
    answers.review = reviewed({
      payouts: [
        left(1, -2500),
        arrived(2, -2500),
        left(3, 9700, {
          event: "payout_returned",
          failureCode: "account_closed",
          bank: CHECKING,
        }),
        left(4, 9700, { reversesPayoutId: "po_9" }),
      ],
    });
    const view = await show();
    const [taking, paid, back, reversal] = wordsOf(view);
    expect(taking).toContain(
      "Your payment processor started to take money from your bank-$25.00",
    );
    expect(paid).toContain("Your bank paid your payment processor-$25.00");
    expect(back).toContain("Payout came back to your payment processor$97.00");
    expect(back).toContain("Its reason: account closed.");
    expect(reversal).toContain("It takes back an earlier payout.");
    expect(says(view)).toContain(
      "2 payouts left your payment processor, $72.00; 1 payout arrived at your bank, -$25.00; 1 payout came back, $97.00.",
    );
  });

  it("says how much of a payout comes out of the opening balances", async () => {
    answers.review = reviewed({
      payouts: [
        left(1, 9700, { fromTheOpening: 4000 }),
        arrived(2, 9700, { fromTheOpening: 9700 }),
        left(3, 9700, { fromTheOpening: 0 }),
        left(4, 9700),
      ],
    });
    const [part, all, ...none] = wordsOf(await show());
    expect(part).toContain("$40.00 of it comes out of your opening balances.");
    expect(all).toContain("All of it comes out of your opening balances.");
    expect(none).toHaveLength(2);
    expect(none.join(" ")).not.toContain("opening");
  });

  it("says how a payout that names no gifts is shared, and what was there", async () => {
    answers.review = reviewed({
      payouts: [
        left(1, 15_000, { byBalance: { held: 29_130, rule: "shared" } }),
        left(2, 14_130, { byBalance: { held: 14_130, rule: "swept" } }),
        left(3, 9700),
      ],
    });
    const [part, all, withAList] = wordsOf(await show());
    expect(part).toContain(
      "Your books show $291.30 at the payment processor. This payout takes part of that balance. Each fund with a positive balance contributes in proportion to its share.",
    );
    expect(all).toContain(
      "This payout takes everything your payment processor held for you in your books then, so each fund gives exactly what it had there.",
    );
    expect(withAList).not.toContain("held");
  });

  it("distinguishes the expected day from the day in the books", async () => {
    answers.destinations = destined({ destinations: [LINKED] });
    answers.review = reviewed({
      openingDate: "2026-02-01",
      months: [{ monthStart: "2026-02-01", state: "open", payouts: 1 }],
      payouts: [
        arrived(1, 16_702, {
          happenedOn: "2026-01-31",
          accountingDate: "2026-02-01",
          fromTheOpening: 16_702,
        }),
      ],
    });
    const [payout] = wordsOf(await show());
    expect(payout).toContain(
      "Expected January 31, 2026. In your books February 1, 2026",
    );
  });

  it("says how the books treat a payout that came back after the opening", async () => {
    answers.review = reviewed({
      ...NOTHING_IN,
      payouts: [
        waiting(1, "payout_crosses_the_opening", { event: "payout_returned" }),
      ],
    });
    const [payout] = wordsOf(await show(), "Payouts that wait");
    expect(payout).toContain(
      "Asym counts this payout as in your bank before your books opened, but it came back after that",
    );
  });

  it("asks for the bank statement when an arrival could be on either side of the opening", async () => {
    answers.review = reviewed({
      ...NOTHING_IN,
      payouts: [
        waiting(1, "payout_arrival_unclear", { event: "payout_arrived" }),
      ],
    });
    const [uncertain] = wordsOf(await show(), "Payouts that wait");

    expect(uncertain).toContain(
      "Asym can’t tell whether this payout reached your bank before your books opened",
    );
    expect(uncertain).toContain(
      "Check the deposit date on your bank statement against your opening balances.",
    );
  });

  it("says what a payout that names no gifts waits for", async () => {
    answers.review = reviewed({
      ...NOTHING_IN,
      payouts: [
        waiting(1, "balance_differs", {
          byBalance: { held: 25_130, rule: null },
        }),
        waiting(2, "movements_waiting", {
          byBalance: { held: null, rule: null },
          waits: [{ reason: "payout_not_released", count: 1, amount: -15_000 }],
        }),
        waiting(3, "later_payout_booked", {
          byBalance: { held: null, rule: null },
          waits: [{ reason: "cost_not_released", count: 1, amount: -100 }],
        }),
      ],
    });
    const [differs, before, older] = wordsOf(await show(), "Payouts that wait");
    expect(differs).toContain(
      "This payout doesn’t match the amount available. Your books show a total of $251.30 at the payment processor.",
    );
    expect(differs).toContain(
      "Check the payout amount against the processor’s records.",
    );
    expect(before).toContain(
      "Not everything your payment processor held for you when this payout left is in your books yet.",
    );
    expect(before).toContain(
      "1 earlier payout step isn’t released yet, -$150.00. Your team releases payouts here.",
    );
    expect(older).toContain(
      "A payout that left later is already in your books. Asym worked out that one without this one, so it can’t tell any more which funds this money came from.",
    );
    expect(older).toContain("1 fee isn’t released yet, -$1.00.");
  });

  it("names the gift whose Fund is missing at the opening", async () => {
    answers.review = reviewed({
      ...NOTHING_IN,
      payouts: [
        waiting(1, "movements_waiting", {
          waits: [
            {
              reason: "opening_gift_unknown",
              gift: "txn_opening",
              count: 1,
              amount: 6000,
            },
          ],
        }),
      ],
    });
    const [item] = wordsOf(await show(), "Payouts that wait");
    expect(item).toContain("txn_opening");
    expect(item).toContain(
      "Check the gift in Giving against your opening balances.",
    );
  });

  it("has true words for every reason a payout waits by itself", async () => {
    answers.review = reviewed({
      ...NOTHING_IN,
      payouts: PAYOUT_WAITS.map((reason, place) => waiting(place, reason)),
    });
    const view = await show();
    const items = wordsOf(view, "Payouts that wait");
    expect(items).toHaveLength(PAYOUT_WAITS.length);
    expect(new Set(items).size).toBe(PAYOUT_WAITS.length);

    for (const words of items) {
      expect(words).not.toMatch(CODES);
      expect(words.split("See this payout")[1]?.length).toBeGreaterThan(40);
    }

    expect(says(view)).toContain("None of these payouts can be released now.");
    expect(view.queryByRole("button", { name: NEXT })).toBeNull();
  });

  it("names the day a bank account is reconciled to", async () => {
    answers.review = reviewed({
      ...NOTHING_IN,
      payouts: [
        waiting(1, "bank_balance_reconciled", {
          event: "payout_arrived",
          bank: CHECKING,
          reconciledUntil: "2026-02-28",
        }),
      ],
    });
    expect(says(await show())).toContain(
      "Its bank account is already reconciled to February 28, 2026. Your team reopens that reconciliation first, under “Bank reconciliation”.",
    );
  });

  it("lists what isn’t in the books yet, each with its count, its amount and who settles it", async () => {
    answers.review = reviewed({
      ...NOTHING_IN,
      payouts: [
        waiting(1, "movements_waiting", {
          waits: [
            { reason: "gift_not_released", count: 3, amount: 16_902 },
            { reason: "cost_not_released", count: 1, amount: -200 },
            { reason: "cost_not_ready", count: 1, amount: -300 },
          ],
        }),
      ],
    });
    const view = await show();
    const [item] = itemsOf(view, "Payouts that wait");
    expect(
      [...(item?.querySelectorAll("ul li") ?? [])].map(
        ({ textContent }) => textContent,
      ),
    ).toStrictEqual([
      "3 gifts aren’t released yet, $169.02. Your team releases gifts under “Releases”.",
      "1 fee isn’t released yet, -$2.00. Your team releases fees under “Processing fees”.",
      "1 transaction has a fee Asym can’t work out, -$3.00. “Processing fees” says what Asym is waiting for.",
    ]);
  });

  it.each([1, 1200])(
    "has true words for everything that can keep a payout waiting (%i of each)",
    async (count) => {
      answers.review = reviewed({
        ...NOTHING_IN,
        payouts: [
          waiting(1, "movements_waiting", {
            waits: MOVEMENT_WAITS.map((reason) => ({
              reason,
              count,
              amount: 500,
            })),
          }),
        ],
      });
      const view = await show();
      const [item] = itemsOf(view, "Payouts that wait");
      const reasons = [...(item?.querySelectorAll("ul li") ?? [])];
      expect(reasons).toHaveLength(MOVEMENT_WAITS.length);

      for (const { textContent } of reasons) {
        expect(textContent).not.toMatch(CODES);
        expect(textContent).toContain(count === 1 ? "1 " : "1,200 ");
        expect(textContent).toContain("$5.00");
      }
    },
  );

  it("releases the steps it is sure of while others wait", async () => {
    answers.review = reviewed({
      payouts: [left(1, 16_702), waiting(2, "payout_not_read")],
    });
    const view = await show();
    expect(says(view)).toContain(
      "In this release, into February 2026: 1 payout left your payment processor, $167.02.",
    );
    expect(wordsOf(view)).toHaveLength(1);
    expect(wordsOf(view, "Payouts that wait")).toHaveLength(1);
    expect(view.getByRole("button", { name: NEXT })).toBeTruthy();
  });

  it.each(LATE_PAYOUTS)(
    "says once for the whole month why its payouts wait (%s)",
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
        payouts: [1, 2].map((place) =>
          left(place, 16_702, {
            state: "waits",
            reason,
            accountingDate: null,
          }),
        ),
      });
      const view = await show();
      expect(view.getAllByRole("note")).toHaveLength(1);
      expect(view.getByRole("note").textContent).not.toMatch(CODES);
      expect(wordsOf(view)).toHaveLength(2);
      expect(view.queryByRole("button", { name: NEXT })).toBeNull();
    },
  );

  it("asks a team to confirm the newest rules first when theirs are older than payouts", async () => {
    answers.review = reviewed({
      ...NOTHING_IN,
      payouts: [left(1, 16_702, { state: "held" })],
      blocks: [
        {
          cause: "policy",
          reason: "payout_rules_not_confirmed",
          accountRole: null,
        },
      ],
    });
    const view = await show();
    expect(
      view.getByText(PAYOUT_RELEASE_BLOCKED.payout_rules_not_confirmed),
    ).toBeTruthy();
    expect(view.queryByRole("button", { name: NEXT })).toBeNull();
  });

  it.each([
    ["bank", "your bank account"],
    ["payout_in_transit", "payouts on their way to your bank"],
  ] as const)(
    "names the missing account in words (%s)",
    async (role, words) => {
      answers.review = reviewed({
        ...NOTHING_IN,
        blocks: [
          { cause: "account", reason: "account_unknown", accountRole: role },
        ],
      });
      expect(says(await show())).toContain(
        `For ${words}: ${PAYOUT_RELEASE_BLOCKED.account_unknown}`,
      );
    },
  );

  it("asks once where the payouts of a closed month go, and sends the answer for that month", async () => {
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
      "By version 6 of your rules for gifts and version 2 of your rules under “When something changes later”.",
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
    await view.findByText("No payouts to release.");
    expect(sent.mock.calls[0]?.[0]).toMatchObject({
      factIds: [idOf(1)],
      treatment: "first_open_month",
      reason: "Agreed.",
    });
  });

  it("walks on when the next payout doesn’t fit in one release anymore", async () => {
    answers.review = reviewed({ stoppedBy: "lines", nextAfter: idOf(2) });
    const view = await show();
    expect(says(view)).toContain(
      "The next payout doesn’t fit in one release anymore, so this part stops before it.",
    );
    answers.review = reviewed();
    click(view, "Next payouts");
    await view.findByRole("button", { name: "First payouts" });
    expect(asked.mock.lastCall?.[0]).toMatchObject({
      monthStart: "2026-02-01",
      after: idOf(2),
    });
    await view.findByText("These are the last payouts of this month.");
    await waitFor(() => {
      expect(document.activeElement?.textContent).toBe(TITLE);
    });
  });

  it("shows where each fund’s money moves, and that no income or cost changes", async () => {
    const view = await show();
    await toStepTwo(view);

    const rows = within(view.getByRole("table", { name: "Fund: Clean water" }))
      .getAllByRole("row")
      .map(({ textContent }) => textContent);

    expect(rows.slice(1, 5)).toStrictEqual([
      "1150 On its wayMore on its way to your bank$85.00",
      "1100 ClearingLess held by your payment processor$85.00",
      "1010 CheckingMore in your bank account$85.00",
      "1150 On its wayLess on its way to your bank$85.00",
    ]);
    expect(says(view)).toContain("No income or cost changes");
    expect(says(view)).toContain("By version 6 of your rules for gifts.");
  });

  it("says that there is nothing to release, what the opening holds, and what it can't record", async () => {
    answers.review = reviewed({
      ...NOTHING_LEFT,
      inTheOpening: 12,
      inOtherCurrency: 1,
      evidence: { accounts: 1, knownUntil: null },
    });
    const view = mount();
    await view.findByText("No payouts to release.");
    expect(says(view)).toContain(
      "12 payouts from before your books opened are already in your opening balances",
    );
    expect(says(view)).toContain(
      "1 payout in another currency isn’t released here",
    );
    expect(says(view)).toContain("so payouts may still be missing here");
  });

  it("shows that it loads, that it failed, and nothing for books that never started", async () => {
    answers.review = lost;
    const view = mount();
    expect(
      view.getByRole("status", { name: "Loading the payouts to release" }),
    ).toBeTruthy();
    await view.findByText("Your payouts couldn’t load");
    answers.review = json({ state: "books_not_started" });
    click(view, "Try again");
    await waitFor(() => {
      expect(view.queryByRole("heading", { name: TITLE })).toBeNull();
    });
  });
});

describe("AL-3702: the release of the payouts", () => {
  it("sends exactly the reviewed steps and digest, then starts over", async () => {
    answers.review = reviewed({
      payouts: [
        left(1, 16_702),
        arrived(2, 16_702),
        waiting(3, "payout_not_read"),
      ],
    });
    const view = await writing("All\n checked.");
    expect(
      view.getByRole("form", { name: /^Release and post into/u }).textContent,
    ).toContain(
      "Release and post into February 2026: 1 payout left your payment processor, $167.02; 1 payout arrived at your bank, $167.02?",
    );
    answers.review = reviewed(NOTHING_LEFT);
    answers.list = listed(MADE);
    click(view, "Release and post");
    await view.findByText("No payouts to release.");
    expect(sent.mock.calls).toEqual([
      [
        {
          legalEntityId: ENTITY,
          factIds: [idOf(1), idOf(2)],
          treatment: "own_date",
          reviewSha256: SHA,
          reason: "All checked.",
          commandId: sent.mock.calls[0]?.[0].commandId,
        },
      ],
    ]);
    expect(view.getByText("The payouts are posted")).toBeTruthy();
    await waitFor(() => {
      expect(document.activeElement?.textContent).toBe(TITLE);
    });
  });

  it("says which steps dropped out, which are new, and which changed their funds or their bank account", async () => {
    answers.review = reviewed({
      payouts: [left(1, 100), left(2, 200), arrived(3, 300), left(5, 500)],
    });
    const view = await writing("Agreed with the bank.");
    answers.review = reviewed({
      payouts: [
        left(2, 200, { shares: SHARES.slice(0, 2) }),
        arrived(3, 300, { bank: { ...CHECKING, label: "Savings" } }),
        left(4, 400),
        left(5, 500),
      ],
      reviewSha256: OTHER_SHA,
    });
    await refresh();
    const notice = await view.findByRole("alert");

    for (const words of [
      "No longer in this release: 1 payout left your payment processor, $1.00.",
      "New in this release: 1 payout left your payment processor, $4.00.",
      "Now with other funds, another bank account or another date: 1 payout left your payment processor, $2.00; 1 payout arrived at your bank, $3.00.",
    ]) {
      expect(notice.textContent).toContain(words);
    }

    expect(notice.textContent).not.toContain("$5.00");
    fireEvent.submit(view.getByRole("form", { name: /^Release and post/u }));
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
      factIds: [idOf(2), idOf(3), idOf(4), idOf(5)],
      reviewSha256: OTHER_SHA,
    });
  });

  it("says that nothing was released when something changed first", async () => {
    const view = await writing();
    answers.write = json(
      { code: "stale", error: PAYOUTS_CHANGED },
      { status: 409 },
    );
    answers.review = reviewed({ reviewSha256: OTHER_SHA });
    click(view, "Release and post");
    await view.findByText("Nothing was posted");
    expect(view.getByText(PAYOUTS_CHANGED)).toBeTruthy();
  });

  it("offers no release to a person who may only look", async () => {
    answers.review = reviewed({ mayRelease: false });
    const view = await show();
    await toStepTwo(view);
    expect(view.queryByRole("button", { name: START })).toBeNull();
    expect(says(view)).toContain(
      "Finance staff and administrators of this organization can release payouts.",
    );
  });
});

describe("AL-3702: which bank account the payouts go to", () => {
  it("shows what is known of the account, and sends the bank account a person chose with the reason", async () => {
    const view = await show();
    const [item] = itemsOf(view, "Where your payouts go");
    expect(item?.textContent).toContain(
      "Bank account not chosen yet3 payouts so far, the last one of $167.02 for February 16, 2026. Your payment processor calls this account ba_checking.",
    );
    expect(item?.textContent).toContain(
      "Say which of your bank accounts this is. Until then, payouts that arrive there wait.",
    );

    const form = await linkForm(view);
    click(view, "Save bank account");
    expect(linked).not.toHaveBeenCalled();
    expect(form.textContent).toContain("Choose a bank account.");
    fireEvent.click(view.getByRole("combobox", { name: "Your bank account" }));
    await view.findByRole("option", { name: "Savings" });
    expect(
      view.getAllByRole("option").map(({ textContent }) => textContent),
    ).toStrictEqual(["Checking", "Savings"]);

    const option = view.getByRole("option", { name: "Checking" });
    fireEvent.pointerDown(option);
    fireEvent.click(option);
    why(view);
    answers.destinations = destined({ destinations: [LINKED] });
    view.getByRole("button", { name: "Save bank account" }).focus();
    click(view, "Save bank account");
    await view.findByText("The bank account was saved");
    expect(linked.mock.calls).toEqual([
      [
        {
          legalEntityId: ENTITY,
          settlementAccountId: "settlement-one",
          destinationId: "ba_checking",
          bankAccountId: "bank-one",
          reason: "The last four digits are the same.",
          expectedRevision: 0,
          commandId: linked.mock.calls[0]?.[0].commandId,
        },
      ],
    ]);
    expect(wordsOf(view, "Where your payouts go")[0]).toMatch(/^Checking/u);
    expect(
      view.queryByRole("form", { name: "Bank account these payouts go to" }),
    ).toBeNull();
    await waitFor(() => {
      expect(document.activeElement?.textContent).toBe("Where your payouts go");
    });
  });

  it("lets a person take a wrong bank account away again", async () => {
    answers.destinations = destined({ destinations: [LINKED] });
    const view = await show();
    await linkForm(view, /^Change bank account/u);
    await pick(view, "Your bank account", "Not known anymore");
    why(view, "That was a mistake.");
    click(view, "Save bank account");
    await waitFor(() => {
      expect(linked).toHaveBeenCalledOnce();
    });
    expect(linked.mock.calls[0]?.[0]).toMatchObject({
      bankAccountId: null,
      reason: "That was a mistake.",
      expectedRevision: 1,
    });
  });

  it("says that nothing was saved when somebody else changed it first", async () => {
    const view = await show();
    await linkForm(view);
    await pick(view, "Your bank account", "Savings");
    why(view);
    answers.link = json(
      { code: "stale", error: DESTINATION_CHANGED },
      { status: 409 },
    );
    click(view, "Save bank account");
    await view.findByText("The bank account wasn’t saved");
    expect(view.getByText(DESTINATION_CHANGED)).toBeTruthy();
  });

  it.each(DESTINATION_PROBLEMS)(
    "says what keeps payouts to an account waiting (%s)",
    async (problem) => {
      answers.destinations = destined({
        destinations: [destination({ problem, bankAccountId: "bank-one" })],
      });
      const view = await show();
      const [words] = wordsOf(view, "Where your payouts go");
      expect(words).toContain("wait.");
      expect(words?.replace("ba_checking", "")).not.toMatch(CODES);
    },
  );

  it("tells a person who may not change it who can, and marks an account of a test", async () => {
    answers.destinations = destined({
      mayChange: false,
      destinations: [destination({ livemode: false })],
    });
    const view = await show();
    expect(view.queryByRole("button", { name: /bank account/u })).toBeNull();
    expect(view.getByText("Test")).toBeTruthy();
    expect(says(view)).toContain(
      "Finance staff and administrators of this organization can choose the bank account.",
    );
  });

  it("says what to do first when there is no bank account in US dollars", async () => {
    answers.destinations = destined({
      bankAccounts: [bankAccount("bank-euro", "Euro account", "eur")],
    });
    const view = await show();
    const form = await linkForm(view);
    expect(form.textContent).toContain(
      "There’s no bank account in US dollars here yet. Add one under “Bank activity” first.",
    );
  });

  it("shows nothing about accounts while no payout names one, and says when it couldn’t read them", async () => {
    answers.destinations = lost;
    const view = mount();
    await view.findByText("The bank accounts of your payouts couldn’t load");
    answers.destinations = destined({ destinations: [] });
    click(view, "Try again");
    await waitFor(() => {
      expect(
        view.queryByText("The bank accounts of your payouts couldn’t load"),
      ).toBeNull();
    });
    expect(
      view.queryByRole("heading", { name: "Where your payouts go" }),
    ).toBeNull();
  });
});

describe("AL-3702: a release of payouts in the list", () => {
  const list = async () => {
    const view = render(
      <QueryClientProvider client={client}>
        <Releases legalEntityId={ENTITY} />
      </QueryClientProvider>,
    );

    await view.findByText("Release 4");

    return view;
  };

  it("names each kind of step by itself, and never adds them up", async () => {
    answers.list = listed({
      ...MADE,
      payoutTotals: {
        left: { payouts: 2, amount: 20_000 },
        arrived: { payouts: 1, amount: 16_702 },
        returned: { payouts: 1, amount: 3298 },
        takenBack: { payouts: 1, amount: 4400 },
      },
    });
    const view = await list();
    expect(says(view)).toContain(
      "2 payouts left your payment processor, $200.00; 1 payout arrived at your bank, $167.02; 1 payout came back, $32.98; 1 payout step taken back, $44.00",
    );
    expect(says(view)).not.toContain("$350.00");
  });

  it("opens to its steps, each with its own entry", async () => {
    answers.list = listed(MADE);
    const view = await list();
    click(view, "Show release 4");
    await view.findByText(/^2 entries, one for each step$/u);
    expect(says(view)).toContain(
      "Payout left your payment processor: $167.02, January 31, 2026, in the books February 1, 2026",
    );
    expect(says(view)).toContain(
      "Payout arrived at your bank: $167.02, expected February 2, 2026",
    );
    expect(
      view.getByText("Rules and funds:").nextElementSibling?.textContent,
    ).toBe("version 6 of your rules");
    expect(
      view.getByRole("button", {
        name: "Show entry of February 2, 2026, Payout arrived at your bank: $167.02",
      }),
    ).toBeTruthy();
  });
});
