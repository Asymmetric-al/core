// @vitest-environment jsdom
import {
  cleanup,
  configure,
  fireEvent,
  render,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ProcessorMoney } from "../../../../../apps/admin/app/(app)/accounting/processor-money";
import {
  booksInWords,
  causeInWords,
} from "../../../../../apps/admin/app/(app)/accounting/processor-money-words";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import { MOVEMENT_WAITS } from "../../../../../packages/api/src/admin/accounting/payout-releases-answer";
import {
  processorMoneyAnswerSchema,
  processorMoneySchema,
} from "../../../../../packages/api/src/admin/accounting/processor-money-answer";
import type {
  MoneySide,
  ProcessorMoney as Money,
} from "../../../../../packages/api/src/admin/accounting/processor-money-answer";
import type {
  PayoutEvent,
  PayoutInBooks,
} from "../../../../../packages/api/src/admin/accounting/processor-payouts";
import { ENTITY } from "./accounting-chart-fixture";
import { SECOND } from "./accounting-payouts-fixture";

const ROUTE = `/api/admin/accounting/processor-money?legalEntityId=${ENTITY}`;

const NAME = "Money at your payment processor";

const same = (amount: number): MoneySide => ({
  books: amount,
  processor: amount,
  explained: [],
  unexplained: 0,
});

const MONEY: Money = {
  legalEntityId: ENTITY,
  accounts: 1,
  knownUntil: "2026-12-24T10:00:00Z",
  funds: [
    {
      fundId: "eeeeeeee-0000-4000-8000-000000000000",
      fundName: "Clean water",
      there: 2500,
      onItsWay: 6000,
    },
    {
      fundId: "eeeeeeee-0000-4000-8000-000000000001",
      fundName: null,
      there: -100,
      onItsWay: 3700,
    },
  ],
  there: same(2400),
  onItsWay: same(9700),
};

const DIFFERS: Partial<Money> = {
  there: {
    books: 2400,
    processor: 7250,
    explained: [
      { cause: "cost_not_released", count: 2, amount: -150 },
      { cause: "gift_not_released", count: 1, amount: 5000 },
    ],
    unexplained: 0,
  },
  onItsWay: {
    books: 9700,
    processor: 0,
    explained: [{ cause: "arrival_not_released", count: 1, amount: -9700 }],
    unexplained: 0,
  },
};

type Answer = () => Promise<Response>;

const json =
  (...answer: Parameters<typeof Response.json>): Answer =>
  () =>
    Promise.resolve(Response.json(...answer));

const found = (money: Partial<Money> = {}) =>
  json({ state: "found", found: { ...MONEY, ...money } });

const answers = { money: found() };

let client: QueryClient;

configure({ asyncUtilTimeout: 10_000 });

beforeEach(() => {
  answers.money = found();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.stubGlobal("fetch", (url: string) =>
    url === ROUTE
      ? answers.money()
      : Promise.reject(new Error(`Unexpected address ${url}`)),
  );
});

afterEach(() => {
  cleanup();
  client.clear();
  vi.unstubAllGlobals();
});

const show = () =>
  render(
    <QueryClientProvider client={client}>
      <ProcessorMoney legalEntityId={ENTITY} />
    </QueryClientProvider>,
  );

const section = async (view: ReturnType<typeof show>) => {
  await view.findByRole("table");

  return within(view.getByRole("region", { name: NAME }));
};

const rowsOf = (one: Awaited<ReturnType<typeof section>>) =>
  one
    .getAllByRole("row")
    .map((row) =>
      [...row.querySelectorAll("th, td")].map(
        (cell) => (cell.querySelector("[aria-hidden]") ?? cell).textContent,
      ),
    );

describe("the money at the payment processor on the Accounting page", () => {
  it("does not promise that releases alone will make both totals agree", async () => {
    answers.money = found(DIFFERS);
    const one = await section(show());
    expect(one.queryByText(/Once everything is released/u)).toBeNull();
    expect(one.getByText(/lists each remaining difference/u)).toBeTruthy();
  });

  it("does not claim that the Funds agree when opposite amounts cancel", async () => {
    answers.money = found({
      funds: MONEY.funds.map((fund, index) => ({
        ...fund,
        there: index === 0 ? -2000 : 2000,
        onItsWay: 0,
      })),
      there: same(0),
      onItsWay: same(0),
    });
    const one = await section(show());
    expect(one.queryByText(/say the same/u)).toBeNull();
    expect(one.getByText(/totals match/u)).toBeTruthy();
  });

  it("shows each Fund's money and distinguishes matching totals from agreement by Fund", async () => {
    const one = await section(show());
    expect(rowsOf(one)).toStrictEqual([
      ["Fund", "At your payment processor", "On its way to your bank"],
      ["Clean water", "$25.00", "$60.00"],
      ["A missionary’s fund", "-$1.00", "$37.00"],
      ["In your books", "$24.00", "$97.00"],
      ["Your payment processor says", "$24.00", "$97.00"],
      ["Difference", "$0.00", "$0.00"],
    ]);
    expect(
      one.getByText(
        "The totals match. Check the amounts for each fund separately.",
      ),
    ).toBeTruthy();
    expect(one.queryByRole("list")).toBeNull();
    expect(
      one.getByText(/has read your payment processor’s records up to/u),
    ).toBeTruthy();
  });

  it("says what makes the difference at each place, and what the team does about it", async () => {
    answers.money = found(DIFFERS);
    const one = await section(show());
    expect(rowsOf(one).slice(-3)).toStrictEqual([
      ["In your books", "$24.00", "$97.00"],
      ["Your payment processor says", "$72.50", "$0.00"],
      ["Difference", "$48.50", "-$97.00"],
    ]);

    const listed = (name: string) =>
      within(one.getByRole("list", { name }))
        .getAllByRole("listitem")
        .map((item) =>
          [...item.querySelectorAll("p")].map((line) => line.textContent),
        );

    expect(
      listed("What makes the difference at your payment processor"),
    ).toStrictEqual([
      [
        "2 fees aren’t released yet, -$1.50",
        "Your team releases fees under “Processing fees”.",
      ],
      [
        "1 gift isn’t released yet, $50.00",
        "Your team releases gifts under “Releases”.",
      ],
    ]);
    expect(
      listed("What makes the difference on its way to your bank"),
    ).toStrictEqual([
      [
        "1 payout arrived at your bank, and that isn’t released yet, -$97.00",
        "Your team releases payouts under “Payouts to your bank”.",
      ],
    ]);
    expect(one.queryByText(/totals match/u)).toBeNull();
  });

  it("never hides an amount that it can't explain", async () => {
    answers.money = found({
      there: { ...same(2400), processor: 2300, unexplained: -100 },
    });
    const one = await section(show());
    expect(
      one.getByText("Asym can’t say what the other -$1.00 is"),
    ).toBeTruthy();
    expect(one.queryByText(/totals match/u)).toBeNull();
  });

  it("compares nothing while the processor's records don't reach the opening", async () => {
    const unread = { processor: null, explained: [], unexplained: null };
    answers.money = found({
      knownUntil: null,
      there: { ...unread, books: 2400 },
      onItsWay: { ...unread, books: 9700 },
    });
    const one = await section(show());
    expect(rowsOf(one).at(-1)).toStrictEqual([
      "In your books",
      "$24.00",
      "$97.00",
    ]);
    expect(one.queryByText("Your payment processor says")).toBeNull();
    expect(one.getByText(/so it can’t compare them/u)).toBeTruthy();
  });

  it.each([
    [
      "no payment processor and no money there",
      found({ accounts: 0, funds: [], there: same(0), onItsWay: same(0) }),
    ],
    [
      "books that aren't kept in Asym",
      json({ state: "blocked", reason: "books_not_started" }),
    ],
  ])("stays away for %s", async (_name, answer) => {
    answers.money = answer;
    const view = show();
    await vi.waitFor(() => expect(view.container.textContent).toBe(""));
    expect(view.queryByRole("region")).toBeNull();
  });

  it("says that the amounts couldn't load, and asks again", async () => {
    answers.money = json({ error: "No." }, { status: 503 });
    const view = show();
    await expect(
      view.findByText("The money at your payment processor couldn’t load"),
    ).resolves.toBeTruthy();
    answers.money = found();
    fireEvent.click(view.getByRole("button", { name: "Try again" }));
    await section(view);
    expect(view.queryByText(/couldn’t load/u)).toBeNull();
  });
});

describe("what the server says about the money at the processor", () => {
  it("is refused when the parts don't add up to the difference", () => {
    const answer = (there: MoneySide) =>
      processorMoneyAnswerSchema.safeParse({
        state: "found",
        found: { ...MONEY, there },
      }).success;

    expect(answer(same(2400))).toBe(true);
    expect(answer({ ...same(2400), processor: 2500 })).toBe(false);
    expect(answer({ ...same(2400), processor: 2500, unexplained: 100 })).toBe(
      true,
    );
    expect(answer({ ...same(2400), processor: null })).toBe(false);
    expect(answer({ ...same(2400), unexplained: null })).toBe(false);
  });

  it("has words for every cause, at both places", () => {
    const { cause } =
      processorMoneySchema.shape.there.shape.explained.element.shape;

    expect(cause.options).toStrictEqual(
      expect.arrayContaining([...MOVEMENT_WAITS]),
    );

    for (const place of ["there", "onItsWay"] as const) {
      const titles = cause.options.map((one) => {
        const { title, who } = causeInWords(place, {
          cause: one,
          count: 1200,
          amount: -250,
        });

        expect(title).toMatch(/, -\$2\.50$/u);
        expect(who).toMatch(/\.$/u);

        return title;
      });

      expect(new Set(titles).size).toBe(titles.length);
    }

    expect(
      causeInWords("onItsWay", {
        cause: "opening_differs",
        count: 1,
        amount: 100,
      }).title,
    ).toContain("on its way to your bank then");

    const differs = causeInWords("there", {
      cause: "amount_differs",
      count: 1,
      amount: 100,
    });

    expect(differs.title).toContain("amount or fee");
    expect(differs.who).toContain("Processing fees");

    const givenBack = causeInWords("there", {
      cause: "gift_given_back",
      count: 1,
      amount: 100,
    });

    expect(givenBack.title).toContain("refunded, failed or was disputed");
    expect(givenBack.who).not.toContain("never goes into your books");
    expect(givenBack.who).toContain("can’t tell by itself whose money it is");
  });
});

describe("a payout in the books, in words", () => {
  const says = (
    inBooks?: PayoutInBooks | null,
    payout: Partial<typeof SECOND> = {},
  ) =>
    booksInWords(
      { payout: { ...SECOND, livemode: true, ...payout }, inBooks },
      (day) => day,
    );

  const step = (event: PayoutEvent, entryDate: string, byHand = false) => ({
    event,
    entryDate,
    byHand,
    entryId: event,
  });

  it.each<[string, string[], Parameters<typeof says>]>([
    [
      "an older server",
      ["Asym doesn’t enter payouts or their fees in your books yet."],
      [],
    ],
    [
      "books outside Asym",
      ["Asym doesn’t enter payouts or their fees in your books yet."],
      [null],
    ],
    [
      "no step yet",
      [
        "Not in your books yet. Release it on the Accounting page, under “Payouts to your bank”.",
      ],
      [{ opening: null, steps: [] }],
    ],
    [
      "another currency",
      ["Asym can’t enter payouts in EUR in your books yet."],
      [{ opening: null, steps: [] }, { currency: "eur" }],
    ],
    [
      "another currency from before the opening",
      ["Asym can’t enter payouts in EUR in your books yet."],
      [{ opening: "bank", steps: [] }, { currency: "eur" }],
    ],
    [
      "nothing that moved",
      ["No money moved, so there’s nothing to enter."],
      [{ opening: null, steps: [] }, { amountMinor: 0 }],
    ],
    [
      "nothing that moved before the opening",
      ["No money moved, so there’s nothing to enter."],
      [{ opening: "bank", steps: [] }, { amountMinor: 0 }],
    ],
    [
      "a test payout with no steps",
      ["Test payments don’t go into your books."],
      [{ opening: null, steps: [] }, { livemode: false }],
    ],
    [
      "a test payout from before the opening with no steps",
      ["Test payments don’t go into your books."],
      [{ opening: "bank", steps: [] }, { livemode: false }],
    ],
    [
      "a test payout that has steps in the books",
      ["Payout left your payment processor: 2026-03-02."],
      [
        { opening: null, steps: [step("payout_left", "2026-03-02")] },
        { livemode: false },
      ],
    ],
    [
      "both steps, one by hand",
      [
        "Payout left your payment processor: 2026-03-02, with the funds a person gave.",
        "Payout arrived at your bank: 2026-03-04.",
      ],
      [
        {
          opening: null,
          steps: [
            step("payout_left", "2026-03-02", true),
            step("payout_arrived", "2026-03-04"),
          ],
        },
      ],
    ],
    [
      "money taken from the bank",
      [
        "Your payment processor started to take money from your bank: 2026-03-02.",
      ],
      [
        { opening: null, steps: [step("payout_left", "2026-03-02")] },
        { amountMinor: -500 },
      ],
    ],
    [
      "a payout counted in the bank at the opening",
      ["Asym counts this payout in the bank balance your books opened with."],
      [{ opening: "bank", steps: [] }],
    ],
    [
      "the opening balances and what came after",
      [
        "It was on its way to your bank when your books opened, so it’s in your opening balances.",
        "Payout arrived at your bank: 2026-03-04.",
      ],
      [
        {
          opening: "payout_in_transit",
          steps: [step("payout_arrived", "2026-03-04")],
        },
      ],
    ],
  ])("tells of %s", (_name, expected, asked) => {
    expect(says(...asked)).toStrictEqual(expected);
  });
});
