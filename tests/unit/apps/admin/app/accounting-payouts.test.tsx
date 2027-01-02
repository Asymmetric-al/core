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
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import {
  PathnameContext,
  SearchParamsContext,
} from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import PayoutsPage from "../../../../../apps/admin/app/(app)/accounting/settlements/page-client";
import { QueryClientProvider } from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import {
  ACCOUNTING_AUTHORITIES,
  accountingSourceSchema,
} from "../../../../../packages/api/src/admin/accounting/answer";
import type {
  Payout,
  PayoutComposition,
  PayoutDetail,
  Payouts,
  UnattributedReason,
} from "../../../../../packages/api/src/admin/accounting/payouts-answer";
import { payoutDetailSchema } from "../../../../../packages/api/src/admin/accounting/payouts-answer";
import { getQueryClient } from "../../../../../packages/database/providers/query-client";
import { ENTITY } from "./accounting-chart-fixture";
import {
  BANK_LINE,
  COMPOSITION,
  CONTRIBUTION,
  DETAIL,
  FIRST,
  PAYOUTS,
  SECOND,
  TRANSACTIONS,
} from "./accounting-payouts-fixture";

import { createMCBootstrapState } from "@asym/lib/mission-control/bootstrap";
import { MCProvider } from "@asym/lib/mission-control/context";

const ROUTE = "/api/admin/accounting";

const PAGE = "/accounting/settlements";

const ONE = `${PAGE}?payout=po_second`;

const NEXT = "1/txn_gift5";

type Answer = (url: URL) => Promise<Response>;

const json =
  (...answer: Parameters<typeof Response.json>): Answer =>
  () =>
    Promise.resolve(Response.json(...answer));

const lost: Answer = () => Promise.reject(new TypeError("Failed to fetch"));

const listed = (extra: Partial<Payouts> = {}) =>
  json({ state: "found", payouts: { ...PAYOUTS, ...extra } });

const opened = (extra: Partial<PayoutDetail> = {}) =>
  json({ state: "found", detail: { ...DETAIL, ...extra } });

const paid = (
  payout: Partial<Payout>,
  composition: Partial<PayoutComposition> | null = {},
) =>
  opened({
    payout: { ...SECOND, ...payout },
    composition: composition && { ...COMPOSITION, ...composition },
  });

const doorway = json({
  state: "found",
  doorway: {
    view: "ready_for_accounting",
    legalEntity: { id: ENTITY, name: "Quiet Org Inc." },
    setup: { status: "not_started", revision: 0, startedAt: null },
    freshness: { observedAt: "2026-03-20T10:05:00Z", basis: "projection" },
    authorities: ACCOUNTING_AUTHORITIES,
    sources: accountingSourceSchema.shape.source.options.map((source) => ({
      source,
      status: "not_recorded",
    })),
  },
});

const usual = {
  capabilities: ["accounting.view"],
  doorway,
  list: listed(),
  payout: opened(),
};

const answers = { ...usual };

const asked = vi.fn<(path: string, query: Record<string, string>) => void>();

let visit: (href: string) => void = () => undefined;

const answerTo = (path: string): Answer => {
  if (path === ROUTE) {
    return answers.doorway;
  }

  if (path === `${ROUTE}/payouts`) {
    return answers.list;
  }

  return path.startsWith(`${ROUTE}/payouts/`)
    ? answers.payout
    : json({ user: { id: "staff", email: "staff@example.test" } });
};

const client = getQueryClient();

configure({ asyncUtilTimeout: 10_000 });

beforeEach(() => {
  Object.assign(answers, usual);
  asked.mockReset();
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal("fetch", (given: string) => {
    const url = new URL(given, "http://localhost");
    asked(url.pathname, Object.fromEntries(url.searchParams));

    return answerTo(url.pathname)(url);
  });
});

afterEach(() => {
  cleanup();
  client.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const ROUTER = {
  push() {},
  replace() {},
  back() {},
  forward() {},
  refresh() {},
  prefetch() {},
  experimental_gesturePush() {},
  bfcacheId: "",
};

function Address({ at, children }: { at: string; children: ReactNode }) {
  const [href, setHref] = useState(at);
  const url = new URL(href, "http://localhost");

  useEffect(() => {
    visit = setHref;
  }, []);

  return (
    <AppRouterContext value={ROUTER}>
      <PathnameContext value={url.pathname}>
        <SearchParamsContext value={url.searchParams}>
          {children}
        </SearchParamsContext>
      </PathnameContext>
    </AppRouterContext>
  );
}

const show = (at = PAGE) => {
  const initialState = createMCBootstrapState({
    userId: "staff",
    tenantId: "11111111-1111-4111-8111-111111111111",
    email: "staff@example.test",
    role: "finance",
    capabilities: answers.capabilities,
  });

  return render(
    <QueryClientProvider client={client}>
      <MCProvider initialState={initialState}>
        <Address at={at}>
          <PayoutsPage />
        </Address>
      </MCProvider>
    </QueryClientProvider>,
  );
};

const spoken = (element: Element) => {
  const copy = document.createElement("div");
  copy.innerHTML = element.innerHTML;

  for (const hidden of copy.querySelectorAll('[aria-hidden="true"]')) {
    hidden.remove();
  }

  return copy.textContent;
};

const amounts = (table: HTMLElement, name: RegExp | string) => {
  const row = within(table).getByRole("rowheader", { name }).closest("tr");

  if (!row) {
    throw new Error(`Expected the row ${String(name)}`);
  }

  return within(row)
    .getAllByRole("cell")
    .map((cell) => spoken(cell));
};

const askedFor = (path: string) =>
  asked.mock.calls
    .filter(([one]) => one === `${ROUTE}${path}`)
    .map(([, query]) => query);

const parts = async (view: ReturnType<typeof show>) =>
  await view.findByRole("table", { name: "What this payout is made of" });

const fact = (view: ReturnType<typeof show>, term: string) =>
  view.getByText(term, { selector: "dt" }).nextElementSibling?.textContent;

const BALANCE = {
  mode: "balance_window",
  balanceType: "payments",
  currency: "usd",
  fromAt: "2026-03-16T10:00:00+00:00",
  untilAt: "2026-03-17T10:00:01+00:00",
  readAt: "2026-03-20T10:00:00+00:00",
  pages: 2,
  movementCount: 4,
  amountMinor: 578,
  feeMinor: 150,
  netMinor: 428,
  unclassified: 1,
  classifications: [
    {
      class: "charge",
      count: 2,
      amountMinor: 7100,
      feeMinor: 150,
      netMinor: 6950,
    },
    {
      class: "payout",
      count: 1,
      amountMinor: -6592,
      feeMinor: 0,
      netMinor: -6592,
    },
    {
      class: null,
      count: 1,
      amountMinor: 70,
      feeMinor: 0,
      netMinor: 70,
      example: { type: "new_kind", reportingCategory: "unseen" },
    },
  ],
} as const;

const UNLISTED = {
  ...SECOND,
  state: "not_attributable",
  differenceMinor: null,
  transactionCount: null,
  readAt: null,
} as const;

const balanceDetail = {
  ...DETAIL,
  payout: UNLISTED,
  composition: null,
  balanceWindow: { ...BALANCE, classifications: [...BALANCE.classifications] },
};

describe("AL-1080: the payouts page", () => {
  it("lists the payouts with their standing, their bank comparison and how far they are read", async () => {
    const view = show();
    const list = await view.findByRole("list", { name: "Your payouts" });
    const [second, first] = within(list).getAllByRole("listitem");

    expect(askedFor("/payouts")).toEqual([{ legalEntityId: ENTITY }]);
    expect(second?.textContent).toContain("$65.92");
    expect(second?.textContent).toContain(
      "Paid, due at your bank March 19, 2026",
    );
    expect(second?.textContent).toContain("Closest bank row is $0.01 off");
    expect(first?.textContent).toContain("$167.02");
    expect(first?.textContent).toContain("A bank row has the same amount");
    expect(within(list).getAllByText("Test payments")).toHaveLength(2);
    expect(within(list).getAllByText("Adds up")).toHaveLength(2);
    expect(
      within(list)
        .getByRole("link", { name: /\$65\.92 payout of March 19, 2026/u })
        .getAttribute("href"),
    ).toBe(`${PAGE}?entity=${ENTITY}&payout=po_second`);
    expect(view.getByText(/Complete up to/u)).toBeTruthy();
  });

  it("shows what a payout is made of, by fund, down to the payout’s amount", async () => {
    const view = show(ONE);
    const table = await parts(view);

    expect(askedFor("/payouts/po_second")).toEqual([{ legalEntityId: ENTITY }]);
    expect(
      view.getByRole("heading", { level: 2, name: "Payout of $65.92" }),
    ).toBeTruthy();

    for (const [row, ...cells] of [
      ["Clean water", "minus $6.01", "$24.99", "minus $6.00", "minus $25.00"],
      ["School meals", "$36.00", "$40.00", "minus $4.00", "$0.00"],
      ["Teacher training", "$55.01", "$55.01", "$0.00", "$0.00"],
      ["Taken from these transactions", "minus $19.08", "", "", ""],
      ["All listed transactions", "$65.92", "", "", ""],
      ["This payout", "$65.92", "", "", ""],
    ] as const) {
      expect(amounts(table, row), row).toEqual(cells);
    }

    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((head) => head.textContent),
    ).toEqual(["Fund", "Total", "Gifts", "Refunds", "Disputes"]);
    expect(
      view.getByRole("heading", { level: 3, name: "By fund" }),
    ).toBeTruthy();
    expect(within(table).queryByText("Difference")).toBeNull();
    expect(within(table).queryByText("For no fund")).toBeNull();
    expect(within(table).queryByText("Not gifts")).toBeNull();
  });

  it("shows a bounded change independently of payout membership, funds and bank activity", async () => {
    answers.payout = opened(balanceDetail);
    const view = show(ONE);

    const table = await view.findByRole("table", {
      name: "Activity in the processor balance",
    });

    const region = view.getByRole("region", { name: "Balance activity" });

    expect(region.textContent).toContain("Payments balance in USD");
    expect(region.textContent).toContain("before Mar 17, 2026, 10:00:01 UTC");
    expect(region.textContent).toContain("Mar 16, 2026, 10:00:00 UTC");
    expect(region.textContent).toContain("Mar 20, 2026, 10:00:00 UTC");
    expect(region.textContent).toContain("2 pages");
    expect(region.textContent).toContain(
      "doesn’t identify which transactions funded this payout",
    );
    expect(region.textContent).toContain("new_kind, unseen");
    expect(region.textContent).toContain("Contact support");
    expect(region.textContent).toContain("already included");
    expect(amounts(table, "Payment")).toEqual([
      "2",
      "$71.00",
      "$1.50",
      "$69.50",
    ]);
    expect(amounts(table, "Payout transfer")).toEqual([
      "1",
      "minus $65.92",
      "$0.00",
      "minus $65.92",
    ]);
    expect(amounts(table, "Change in balance")).toEqual([
      "4",
      "$5.78",
      "$1.50",
      "$4.28",
    ]);
    expect(view.queryByRole("heading", { name: "By fund" })).toBeNull();
    expect(fact(view, "Fee check")).toBe(
      "The balance alone can’t show which fees belong to this payout.",
    );
    expect(fact(view, "Bank")).toBe(
      "No bank row near its day has the same amount.",
    );
    expect(fact(view, "Transfer")).toBe(
      "The payment processor says it was paid.",
    );
  });

  it.each([
    { mode: "payout" },
    { currency: "cad" },
    { fromAt: BALANCE.untilAt },
    { readAt: BALANCE.fromAt },
    { pages: 0 },
    { movementCount: 3 },
    { amountMinor: 600, netMinor: 450 },
    { feeMinor: 151 },
    { unclassified: 0 },
    {
      classifications: [BALANCE.classifications[0], BALANCE.classifications[0]],
    },
    {
      classifications: [
        {
          ...BALANCE.classifications[0],
          count: 4,
          amountMinor: 578,
          netMinor: 428,
        },
      ],
      unclassified: 0,
    },
    {
      classifications: BALANCE.classifications.map((line) => ({
        ...line,
        example: undefined,
      })),
    },
  ])("refuses an inconsistent balance window %j", (changes) => {
    expect(
      payoutDetailSchema.safeParse({
        ...balanceDetail,
        balanceWindow: { ...BALANCE, ...changes },
      }).success,
    ).toBe(false);
  });

  it.each([
    { payout: SECOND },
    { composition: COMPOSITION },
    { payout: { ...UNLISTED, state: "gone" } },
  ])("keeps balance evidence apart from other evidence %j", (changes) => {
    expect(
      payoutDetailSchema.safeParse({ ...balanceDetail, ...changes }).success,
    ).toBe(false);
  });

  it("keeps detail, gifts, transfer, bank and books apart and never says the money is matched", async () => {
    const view = show(ONE);
    await parts(view);

    expect(fact(view, "What it’s made of")).toContain("Adds up");
    expect(fact(view, "Gifts in Asym")).toBe(
      "Every payment, refund and dispute is tied to a posted gift in Asym.",
    );
    expect(fact(view, "Transfer")).toBe(
      "The payment processor says it was paid.",
    );
    expect(fact(view, "Bank")).toBe(
      "No bank row near its day has the same amount.",
    );
    expect(fact(view, "Books")).toBe(
      "Asym doesn’t enter payouts or their fees in your books yet.",
    );

    const bank = view.getByRole("list", { name: "Bank rows near its day" });
    expect(bank.textContent).toContain("$65.93");
    expect(bank.textContent).toContain("$0.01 more than the payout");
    expect(bank.textContent).toContain("Checking");
    expect(document.body.textContent).not.toMatch(
      /reconciled|deposited|\bdone\b/iu,
    );
  });

  it("says which steps of the payout are in the books, with their days", async () => {
    answers.payout = opened({
      inBooks: {
        opening: null,
        steps: [
          {
            event: "payout_left",
            entryId: "entry-1",
            entryDate: "2026-03-12",
            byHand: false,
          },
        ],
      },
    });
    const view = show(ONE);
    await parts(view);
    expect(fact(view, "Books")).toBe(
      "Payout left your payment processor: March 12, 2026.",
    );
  });

  it("doesn’t take an older server’s silence for a fee check", async () => {
    const view = show(ONE);
    await parts(view);
    expect(fact(view, "Fee check")).toContain("Not checked");
  });

  it.each([
    [1908, 3, "$19.08 in net fees and taxes"],
    [-102, 1, "$1.02 net credit"],
    [0, 2, "Fees and credits cancel out"],
    [0, 0, "No fees or taxes"],
  ] as const)(
    "checks %i across %i transactions without changing the payout",
    async (totalMinor, costCount, expected) => {
      answers.payout = opened({
        composition: { ...COMPOSITION, transactionFeesMinor: totalMinor },
        costEvidence: {
          costCount,
          totalMinor,
          missing: 0,
          differs: 0,
          unclassified: 0,
        },
      });
      const view = show(ONE);
      const table = await parts(view);
      const check = fact(view, "Fee check");
      expect(check).toContain(expected);
      expect(check).toContain("processor’s balance");
      expect(amounts(table, "This payout")[0]).toBe("$65.92");
      expect(fact(view, "Books")).toContain("doesn’t enter payouts");
      expect(fact(view, "Bank")).toContain("No bank row");
    },
  );

  it("keeps the listed fees visible when the separate balance check needs review", async () => {
    answers.payout = opened({
      costEvidence: {
        costCount: 1,
        totalMinor: null,
        missing: 1,
        differs: 2,
        unclassified: 1,
      },
    });
    const view = show(ONE);
    const table = await parts(view);
    expect(fact(view, "What it’s made of")).toContain("Adds up");
    const check = fact(view, "Fee check");
    expect(check).toContain("1 missing");
    expect(check).toContain("2 differ");
    expect(check).toContain("1 unclassified");
    expect(check).toContain("Compare");
    expect(check).not.toContain("$");
    expect(amounts(table, "Taken from these transactions")[0]).toBe(
      "minus $19.08",
    );
  });

  it.each([
    { missing: 1 },
    { differs: 1 },
    { unclassified: 1 },
    { totalMinor: null },
    { totalMinor: 1907 },
    { missing: -1 },
    { costCount: 0 },
    { costCount: 5 },
    { costCount: 4, missing: 2, totalMinor: null },
  ])("rejects an inconsistent fee check %j", (change) => {
    const costEvidence = {
      costCount: 3,
      totalMinor: 1908,
      missing: 0,
      differs: 0,
      unclassified: 0,
      ...change,
    };

    expect(
      payoutDetailSchema.safeParse({ ...DETAIL, costEvidence }).success,
    ).toBe(false);
  });

  it("rejects fee evidence when the payout itself doesn’t add up", () => {
    expect(
      payoutDetailSchema.safeParse({
        ...DETAIL,
        payout: { ...SECOND, state: "differs" },
        costEvidence: {
          costCount: 3,
          totalMinor: 1908,
          missing: 0,
          differs: 0,
          unclassified: 0,
        },
      }).success,
    ).toBe(false);
  });

  it("includes separate charges once when comparing fees", () => {
    const detail = {
      ...DETAIL,
      composition: {
        ...COMPOSITION,
        transactionFeesMinor: 1708,
        ownFeesMinor: 200,
      },
      costEvidence: {
        costCount: 3,
        totalMinor: 1908,
        missing: 0,
        differs: 0,
        unclassified: 0,
      },
    };

    expect(payoutDetailSchema.parse(detail)).toEqual(detail);
  });

  it("shows a difference of one cent as a difference", async () => {
    answers.payout = paid({
      amountMinor: 6593,
      state: "differs",
      problems: ["debit_differs", "sum_differs"],
      differenceMinor: 1,
    });
    const view = show(ONE);
    const table = await parts(view);

    expect(amounts(table, "All listed transactions")[0]).toBe("$65.92");
    expect(amounts(table, "This payout")[0]).toBe("$65.93");
    expect(amounts(table, "Difference")[0]).toBe("$0.01");
    expect(fact(view, "What it’s made of")).toContain("Doesn’t match");
    expect(
      view.getByText(
        "The listed transactions add up to $65.92, not to the payout’s $65.93.",
      ),
    ).toBeTruthy();
    expect(
      view.getByText(/balance transaction doesn’t match this payout/u),
    ).toBeTruthy();
  });

  it.each([
    ["debit_differs", /balance transaction doesn’t match this payout/u],
    [
      "debit_missing",
      /hasn’t independently confirmed how this payout affected your balance/u,
    ],
  ] as const)(
    "explains %s even when the listed transactions add up to the payout",
    async (problem, explanation) => {
      answers.payout = paid({ state: "differs", problems: [problem] });
      const view = show(ONE);
      const table = await parts(view);

      expect(amounts(table, "All listed transactions")[0]).toBe("$65.92");
      expect(amounts(table, "This payout")[0]).toBe("$65.92");
      expect(within(table).queryByText("Difference")).toBeNull();
      expect(view.getByText(explanation, { selector: "li" })).toBeTruthy();
      expect(fact(view, "What it’s made of")).not.toContain(
        "What the payment processor lists doesn’t match",
      );
    },
  );

  it("shows each part without a fund with its reason and never inside a fund", async () => {
    answers.payout = paid(
      {},
      {
        funds: COMPOSITION.funds.slice(1),
        unattributed: [
          { reason: "dispute_open", count: 1, amountMinor: -2500 },
          { reason: "not_in_giving", count: 2, amountMinor: 1899 },
        ],
        ownFeesMinor: 200,
        other: [{ class: "reserve", count: 1, amountMinor: 200 }],
        otherCurrencyCount: 1,
      },
    );
    const view = show(ONE);
    const table = await parts(view);

    expect(
      within(table).getByRole("rowheader", { name: "For no fund" }),
    ).toBeTruthy();
    expect(amounts(table, /^Open dispute \(1\)/u)).toEqual([
      "minus $25.00",
      "",
      "",
      "",
    ]);
    expect(amounts(table, /^No gift found \(2\)/u)[0]).toBe("$18.99");
    expect(amounts(table, "Charged on their own")[0]).toBe("minus $2.00");
    expect(amounts(table, "Money held back or let go (1)")[0]).toBe("$2.00");
    expect(fact(view, "Gifts in Asym")).toBe(
      "3 payments, refunds or disputes are counted for no fund. The reasons are below. Asym can’t place 1 other transaction: its kind isn’t known, or it’s in another currency.",
    );
    expect(
      view.getByText(/^1 transaction in another currency isn’t in these/u),
    ).toBeTruthy();
  });

  it("keeps two payments and one unmatched reversal out of funds without saying both payments failed", async () => {
    const [charge] = TRANSACTIONS;

    if (!charge) {
      throw new Error("Expected a payment in the payout");
    }

    const attempt = {
      ...charge,
      amountMinor: 3000,
      feeMinor: 0,
      contributionId: null,
      reason: "payment_failed" as const,
      parts: [],
    };

    answers.payout = opened({
      payout: { ...SECOND, amountMinor: 3000, transactionCount: 3 },
      bankLines: [{ ...BANK_LINE, amountMinor: 3001 }],
      composition: {
        ...COMPOSITION,
        funds: [],
        transactionFeesMinor: 0,
        unattributed: [
          { reason: "payment_failed", count: 3, amountMinor: 3000 },
        ],
        transactions: [
          attempt,
          { ...attempt, transactionId: "txn_retry" },
          {
            ...attempt,
            transactionId: "txn_reversal",
            class: "charge_failure",
            type: "payment_failure_refund",
            reportingCategory: "charge_failure",
            amountMinor: -3000,
          },
        ],
      },
    });
    const view = show(ONE);
    const table = await parts(view);
    expect(amounts(table, /^Linked to a failed payment \(3\)/u)[0]).toBe(
      "$30.00",
    );
    expect(amounts(table, "All listed transactions")[0]).toBe("$30.00");

    const rows = within(
      view.getByRole("list", { name: "Transactions" }),
    ).getAllByRole("listitem");

    expect(rows).toHaveLength(3);

    for (const row of rows) {
      expect(row.textContent).toContain(
        "Asym leaves all possible matches out of fund totals",
      );
      expect(row.textContent).not.toMatch(
        /took the payment back|Payment that failed/u,
      );
    }
  });

  it("says that the fund amounts are before fees, and not who pays the fees", async () => {
    const view = show(ONE);
    await parts(view);
    expect(
      view.getByText(
        "The fund amounts are before the payment processor’s fees. Any fees are listed on their own.",
      ),
    ).toBeTruthy();
    expect(document.body.textContent).not.toMatch(
      /belong to your organization|no fund carries/iu,
    );
  });

  it.each([
    ["not_in_giving", "No gift found", /recorded in an older way/u],
    ["gift_not_posted", "Gift not posted yet", /posts it in Contributions/u],
    [
      "not_booked",
      "Not on the gift",
      /The gift has no entry for this refund or dispute\./u,
    ],
    ["dispute_won", "Dispute you won", /The gift stays as it was/u],
    ["dispute_open", "Open dispute", /until the dispute is decided/u],
    [
      "payment_failed",
      "Linked to a failed payment",
      /leaves all possible matches out of fund totals/u,
    ],
    [
      "identity_differs",
      "Payment details disagree",
      /compare the payment references/iu,
    ],
    ["repeated", "Listed more than once", /more than once/u],
    ["amount_differs", "Amount isn’t the gift’s", /says another amount/u],
    [
      "other_currency",
      "Gift in another currency",
      /posted in another currency/u,
    ],
  ] satisfies [UnattributedReason, string, RegExp][])(
    "says why a part belongs to no fund: %s",
    async (reason, title, says) => {
      answers.payout = paid(
        {},
        {
          funds: [],
          unattributed: [{ reason, count: 1, amountMinor: -2500 }],
          transactions: TRANSACTIONS.slice(3).map((one) => ({
            ...one,
            reason,
            parts: [],
          })),
        },
      );
      const view = show(ONE);
      const table = await parts(view);

      const row = within(table).getByRole("rowheader", {
        name: new RegExp(`^${title} \\(1\\)`, "u"),
      });

      expect(row.textContent).toMatch(says);
      expect(
        view.getByRole("list", { name: "Transactions" }).textContent,
      ).toMatch(says);
      expect(fact(view, "Gifts in Asym")).toBe(
        "1 payment, refund or dispute is counted for no fund. The reason is below.",
      );
    },
  );

  it("doesn’t claim that every payment has its gift when it can’t place one", async () => {
    answers.payout = paid({}, { otherCurrencyCount: 2 });
    const view = show(ONE);
    await parts(view);

    expect(fact(view, "Gifts in Asym")).toBe(
      "Asym can’t place 2 transactions: their kind isn’t known, or they’re in another currency.",
    );
  });

  it("names gifts for missionaries as one group, without a name", async () => {
    answers.payout = paid(
      {},
      {
        funds: [
          {
            fundId: null,
            name: null,
            giftsMinor: 8500,
            refundsMinor: 0,
            disputesMinor: 0,
            totalMinor: 8500,
          },
        ],
        transactions: TRANSACTIONS.slice(0, 1).map((one) => ({
          ...one,
          parts: [{ fundId: null, name: null, amountMinor: 4000 }],
        })),
      },
    );
    const view = show(ONE);
    const table = await parts(view);

    expect(amounts(table, "Gifts for missionaries")[0]).toBe("$85.00");
    expect(
      within(view.getByRole("list", { name: "Transactions" })).getByText(
        "Gifts for missionaries",
      ),
    ).toBeTruthy();
  });

  it("lists the transactions with their funds, fee and a link to the gift", async () => {
    const view = show(ONE);
    await parts(view);
    const list = view.getByRole("list", { name: "Transactions" });
    const [gift3, gift5, refund] = within(list).getAllByRole("listitem");

    expect(gift3?.textContent).toContain("School meals");
    expect(gift3?.textContent).toContain("Fee $1.46");
    expect(gift5?.textContent).toContain(
      "Teacher training $55.01, Clean water $24.99",
    );
    expect(refund?.textContent).toContain("Refund");
    expect(refund?.textContent).not.toContain("Fee");
    expect(
      within(list)
        .getByRole("link", { name: "Open the gift of this payment, $40.00" })
        .getAttribute("href"),
    ).toBe(`/contributions/${CONTRIBUTION}`);
  });

  it("says what kind an unknown transaction is, and that support has to look", async () => {
    answers.payout = paid(
      { state: "unknown_kind" },
      {
        other: [{ class: null, count: 1, amountMinor: 100 }],
        transactions: TRANSACTIONS.slice(0, 1).map((one) => ({
          ...one,
          class: null,
          type: "newthing",
          reportingCategory: "new_thing",
          contributionId: null,
          parts: [],
        })),
      },
    );
    const view = show(ONE);
    const table = await parts(view);

    expect(amounts(table, "A kind Asym doesn’t know (1)")[0]).toBe("$1.00");
    expect(
      within(table).getByRole("rowheader", { name: "Unknown" }),
    ).toBeTruthy();
    expect(within(table).queryByText("Not gifts")).toBeNull();
    expect(fact(view, "Gifts in Asym")).toMatch(
      /^Asym can’t place 1 transaction:/u,
    );
    expect(
      view.getByText(/A kind Asym doesn’t know \(newthing, new_thing\)/u),
    ).toBeTruthy();
    expect(fact(view, "What it’s made of")).toContain("Contact support");
  });

  it.each([
    ["waiting", /hasn’t finished its list/u],
    ["not_read", /hasn’t read what this payout is made of/u],
    ["not_attributable", /doesn’t say which transactions/u],
    ["gone", /no longer knows this payout/u],
  ] as const)(
    "shows no parts for a payout that is %s, and says why",
    async (state, says) => {
      answers.payout = paid(
        {
          state,
          differenceMinor: null,
          transactionCount: null,
          readAt: null,
          unreadSince:
            state === "not_read" ? "2026-03-20T10:00:00+00:00" : null,
        },
        null,
      );
      const view = show(ONE);
      await expect(view.findByText(says)).resolves.toBeTruthy();

      expect(view.queryByRole("table")).toBeNull();
      expect(view.queryByRole("list", { name: "Transactions" })).toBeNull();
      expect(fact(view, "Gifts in Asym")).toBe("Not known for this payout.");
      expect(fact(view, "Transfer")).toBe(
        state === "gone"
          ? "What Asym read last: paid."
          : "The payment processor says it was paid.",
      );
      expect(view.queryAllByText(/Couldn’t be read since/u)).toHaveLength(
        state === "not_read" ? 1 : 0,
      );
    },
  );

  it.each([
    [
      { bankLines: [], bankAccountCount: 0 },
      /^No bank account in USD is set up/u,
    ],
    [
      { bankLines: [] },
      /^For posted deposits in USD, there’s no bank row near its day yet\. Check whether the bank activity for those days is in Accounting\.$/u,
    ],
    [
      { bankLines: [], payout: { ...SECOND, amountMinor: -6592 } },
      /^For posted withdrawals in USD, there’s no bank row near its day yet\./u,
    ],
    [
      { bankLines: [{ ...BANK_LINE, amountMinor: 6592, differenceMinor: 0 }] },
      /^One bank row near its day has the same amount\. Check/u,
    ],
    [
      {
        bankLines: ["1", "2"].map((end) => ({
          ...BANK_LINE,
          observationId: `bbbbbbbb-0000-4000-8000-00000000000${end}`,
          amountMinor: 6592,
          differenceMinor: 0,
        })),
      },
      /^More than one bank row near its day has the same amount/u,
    ],
    [
      { bankLines: [], payout: { ...SECOND, status: "failed" } },
      /^This payout didn’t go through/u,
    ],
  ] satisfies [Partial<PayoutDetail>, RegExp][])(
    "says what the bank shows: %#",
    async (extra, says) => {
      answers.payout = opened(extra);
      const view = show(ONE);
      await parts(view);

      expect(fact(view, "Bank")).toMatch(says);
    },
  );

  it("limits the list’s bank claim to rows it can compare", async () => {
    answers.list = listed({
      payouts: [{ ...SECOND, bankDifferenceMinor: null }],
    });
    const view = show();
    const list = await view.findByRole("list", { name: "Your payouts" });

    expect(list.textContent).toContain("No bank row to compare near its day");
  });

  it.each([
    ["in_transit", "in transit"],
    ["pending", "pending"],
    ["paid", "paid"],
    ["failed", "failed"],
    ["canceled", "canceled"],
    ["under_review", "under review"],
  ] as const)(
    "reports %s without implying a transfer when a payout nets to zero",
    async (status, label) => {
      const payout = {
        ...SECOND,
        status,
        amountMinor: 0,
        bankDifferenceMinor: null,
      };

      answers.list = listed({ payouts: [payout] });
      answers.payout = opened({ payout, bankLines: [] });
      const view = show();
      const list = await view.findByRole("list", { name: "Your payouts" });
      expect(list.textContent).toContain(`Marked “${label}”, payout date`);
      expect(list.textContent).toContain("No money moved");
      expect(list.textContent).not.toMatch(/due at your bank|no bank row/iu);

      act(() => visit(ONE));
      await parts(view);
      expect(fact(view, "Transfer")).toBe(
        `The payment processor marked this payout “${label}”. No money moved.`,
      );
      expect(fact(view, "Bank")).toBe(
        "No money moved, so there’s no bank transfer to compare.",
      );
      expect(document.body.textContent).not.toContain("due at your bank");
    },
  );

  it.each([
    [{ wasReversed: true }, "marked as reversed"],
    [{ isReversal: true }, "marked as a reversal"],
  ] as const)(
    "keeps a zero payout’s failure and reversal history without implying money came back: %#",
    async (history, description) => {
      answers.payout = opened({
        payout: {
          ...SECOND,
          ...history,
          amountMinor: 0,
          bankDifferenceMinor: null,
          status: "failed",
          failureCode: "account_closed",
        },
        bankLines: [],
      });
      const view = show(ONE);
      await parts(view);
      const transfer = fact(view, "Transfer");
      expect(transfer).toContain("account closed");
      expect(transfer).toContain(description);
      expect(transfer).not.toMatch(/went back|taken back|takes back/iu);
    },
  );

  it("says why a payout failed and that it was taken back", async () => {
    answers.payout = paid({
      status: "failed",
      failureCode: "account_closed",
      wasReversed: true,
    });
    const view = show(ONE);
    await parts(view);

    expect(fact(view, "Transfer")).toBe(
      "The payment processor says it failed. The money went back to your balance there. Its reason: account closed. It was taken back later.",
    );
  });

  it("says that a payout below zero takes money from the bank", async () => {
    const taken = {
      amountMinor: -10_000,
      differenceMinor: 0,
      bankDifferenceMinor: 100,
    };

    answers.list = listed({ payouts: [{ ...SECOND, ...taken }] });
    answers.payout = opened({
      payout: { ...SECOND, ...taken, status: "in_transit" },
      bankLines: [{ ...BANK_LINE, amountMinor: -9900, differenceMinor: 100 }],
    });
    const view = show();
    const list = await view.findByRole("list", { name: "Your payouts" });
    expect(list.textContent).toContain("Paid, due from your bank March 19");

    act(() => visit(ONE));
    await parts(view);
    expect(view.getByText(/due from your bank/u)).toBeTruthy();
    expect(fact(view, "Transfer")).toBe(
      "The payment processor says it’s taking this amount from your bank.",
    );
    expect(
      view.getByRole("list", { name: "Bank rows near its day" }).textContent,
    ).toContain("$1.00 less than the payout");
  });

  it.each([
    [
      "isk",
      /^ISK\s5,000$/u,
      /^2,499 ISK in the payment processor’s smallest unit$/u,
    ],
    [
      "ugx",
      /^UGX\s5,000$/u,
      /^2,499 UGX in the payment processor’s smallest unit$/u,
    ],
    ["mga", /^MGA\s500,000\.00$/u, /^MGA\s2,499\.00$/u],
  ] satisfies [string, RegExp, RegExp][])(
    "shows %s in the right units and compares no bank row",
    async (currency, total, gifts) => {
      answers.payout = opened({
        payout: { ...SECOND, currency, amountMinor: 500_000 },
        bankLines: [
          { ...BANK_LINE, amountMinor: 5000, differenceMinor: -495_000 },
        ],
      });
      const view = show(ONE);
      const table = await parts(view);

      expect(amounts(table, "This payout")[0]).toMatch(total);
      expect(amounts(table, "Clean water")[1]).toMatch(gifts);
      expect(fact(view, "Bank")).toBe(
        `Asym can’t compare ${currency.toUpperCase()} payouts with your bank rows yet.`,
      );
      expect(
        view.queryByRole("list", { name: "Bank rows near its day" }),
      ).toBeNull();
    },
  );

  it("hides the list’s bank difference when the processor counts in other units", async () => {
    answers.list = listed({
      payouts: [
        {
          ...SECOND,
          currency: "isk",
          amountMinor: 500_000,
          bankDifferenceMinor: -495_000,
        },
      ],
    });
    const view = show();
    const list = await view.findByRole("list", { name: "Your payouts" });

    expect(list.textContent).toContain("Not compared with your bank rows");
    expect(list.textContent).not.toContain("Closest bank row");
  });

  it("shows more transactions when asked, from the last one on", async () => {
    answers.payout = (url) =>
      paid(
        { transactionCount: 4 },
        url.searchParams.has("after")
          ? { transactions: TRANSACTIONS.slice(2) }
          : { transactions: TRANSACTIONS.slice(0, 2), nextAfter: NEXT },
      )(url);
    const view = show(ONE);
    await parts(view);

    expect(view.getByText(/^2 of 4 transactions/u)).toBeTruthy();
    const button = view.getByRole("button", { name: "Show more transactions" });
    button.focus();
    fireEvent.click(button);

    const told = await view.findByText(/^4 transactions, the newest first/u);
    expect(document.activeElement).toBe(told);
    expect(askedFor("/payouts/po_second").at(-1)).toEqual({
      legalEntityId: ENTITY,
      after: NEXT,
    });
  });

  it("keeps the latest transfer and bank facts while paging and when a later cursor changes", async () => {
    answers.payout = paid(
      {},
      { transactions: TRANSACTIONS.slice(0, 2), nextAfter: NEXT },
    );
    const view = show(ONE);
    await parts(view);
    expect(fact(view, "Transfer")).toContain("was paid");
    expect(view.getByText("Checking")).toBeTruthy();

    answers.payout = opened({
      payout: {
        ...SECOND,
        status: "failed",
        failureCode: "account_closed",
        bankDifferenceMinor: null,
      },
      bankLines: [],
      composition: {
        ...COMPOSITION,
        transactions: TRANSACTIONS.slice(2, 3),
        nextAfter: "1/txn_refund",
      },
    });
    const more = view.getByRole("button", { name: "Show more transactions" });
    fireEvent.click(more);
    await view.findByText(/^3 of 4 transactions/u);

    expect(fact(view, "Transfer")).toMatch(/failed.*account closed/u);
    expect(fact(view, "Bank")).toContain("didn’t go through");
    expect(
      view.queryByRole("list", { name: "Bank rows near its day" }),
    ).toBeNull();
    expect(view.getByText("Refund")).toBeTruthy();
    expect(view.getByRole("link", { name: /payment, \$40\.00/u })).toBeTruthy();

    answers.payout = json({ state: "changed" });
    fireEvent.click(more);
    await view.findByText("This payout was read again while you looked at it");
    expect(fact(view, "Transfer")).toMatch(/failed.*account closed/u);
    expect(view.queryByText("Checking")).toBeNull();
    expect(view.getByText(/^3 of 4 transactions/u)).toBeTruthy();
  });

  it("reloads from the beginning if a gift posts between transaction pages", async () => {
    answers.payout = paid(
      {},
      {
        funds: COMPOSITION.funds.map((fund) =>
          fund.name === "School meals"
            ? { ...fund, giftsMinor: 0, totalMinor: -400 }
            : fund,
        ),
        unattributed: [
          { reason: "gift_not_posted", count: 1, amountMinor: 4000 },
        ],
        transactions: TRANSACTIONS.slice(0, 2).map((row) =>
          row.transactionId === "txn_gift3"
            ? {
                ...row,
                reason: "gift_not_posted",
                parts: [],
                contributionId: null,
              }
            : row,
        ),
        nextAfter: NEXT,
      },
    );
    const view = show(ONE);
    await parts(view);
    const rows = view.getByRole("list", { name: "Transactions" });
    expect(rows.textContent).toContain("Gift not posted yet");

    answers.payout = opened({
      payout: {
        ...SECOND,
        status: "failed",
        failureCode: "account_closed",
        bankDifferenceMinor: null,
      },
      bankLines: [],
      bankAccountCount: 0,
      composition: { ...COMPOSITION, transactions: TRANSACTIONS.slice(2) },
    });
    fireEvent.click(
      view.getByRole("button", { name: "Show more transactions" }),
    );
    await view.findByText("This payout was read again while you looked at it");
    expect(fact(view, "Transfer")).toMatch(/failed.*account closed/u);
    expect(fact(view, "Bank")).toContain("didn’t go through");
    expect(view.queryByText("Checking")).toBeNull();
    expect(rows.textContent).toContain("Gift not posted yet");
    expect(within(rows).getAllByRole("listitem")).toHaveLength(2);
    expect(fact(view, "Gifts in Asym")).not.toContain("Every payment");

    answers.payout = usual.payout;
    fireEvent.click(view.getByRole("button", { name: "Try again" }));
    await view.findByText(/^4 transactions, the newest first/u);
    expect(askedFor("/payouts/po_second").at(-1)).toEqual({
      legalEntityId: ENTITY,
    });
    expect(view.queryByText("Gift not posted yet")).toBeNull();
  });

  it("says when the payout was read again meanwhile, and begins again when asked", async () => {
    let again = false;

    answers.payout = (url) =>
      url.searchParams.has("after") && !again
        ? json({ state: "changed" })(url)
        : paid(
            { transactionCount: 4 },
            again
              ? {}
              : { transactions: TRANSACTIONS.slice(0, 2), nextAfter: NEXT },
          )(url);
    const view = show(ONE);
    await parts(view);
    fireEvent.click(
      view.getByRole("button", { name: "Show more transactions" }),
    );

    const notice = await view.findByRole("alert");
    expect(notice.textContent).toContain(
      "This payout was read again while you looked at it",
    );
    expect(view.getByText(/^2 of 4 transactions/u)).toBeTruthy();
    expect(view.queryByText("More transactions couldn’t load")).toBeNull();
    expect(
      view.queryByRole("button", { name: "Show more transactions" }),
    ).toBeNull();

    again = true;
    const retry = within(notice).getByRole("button", { name: "Try again" });
    retry.focus();
    fireEvent.click(retry);
    const count = await view.findByText(/^4 transactions, the newest first/u);

    expect(document.activeElement).toBe(count);
    expect(view.queryByText(/was read again while/u)).toBeNull();
  });

  it("says when a payment or a transaction is listed twice", async () => {
    answers.payout = paid(
      { state: "differs", problems: ["in_another_payout"] },
      { unattributed: [{ reason: "repeated", count: 2, amountMinor: 6000 }] },
    );
    const view = show(ONE);
    const table = await parts(view);

    expect(amounts(table, /^Listed more than once \(2\)/u)[0]).toBe("$60.00");
    expect(
      view.getByText(/^Another payout lists one of these transactions too/u),
    ).toBeTruthy();
    expect(
      within(table).queryByRole("rowheader", { name: "Difference" }),
    ).toBeNull();
  });

  it("keeps one retry in flight while reloading changed transactions", async () => {
    answers.payout = paid(
      {},
      { transactions: TRANSACTIONS.slice(0, 2), nextAfter: NEXT },
    );
    const view = show(ONE);
    await parts(view);
    answers.payout = json({ state: "changed" });
    fireEvent.click(
      view.getByRole("button", { name: "Show more transactions" }),
    );
    const retry = await view.findByRole("button", { name: "Try again" });
    const pending = Promise.withResolvers<Response>();
    const load = vi.fn(() => pending.promise);
    answers.payout = load;
    act(() => {
      fireEvent.click(retry);
      fireEvent.click(retry);
    });

    try {
      await waitFor(() => expect(retry.textContent).toBe("Loading…"));
      expect(retry.getAttribute("aria-disabled")).toBe("true");
      expect(load).toHaveBeenCalledOnce();
    } finally {
      pending.resolve(await usual.payout(new URL("https://example.test")));
    }

    await view.findByText(/^4 transactions, the newest first/u);
  });

  it("keeps the transactions it has and focuses the count after a successful retry", async () => {
    answers.payout = (url) =>
      url.searchParams.has("after")
        ? lost(url)
        : paid(
            {},
            { transactions: TRANSACTIONS.slice(0, 2), nextAfter: NEXT },
          )(url);
    const view = show(ONE);
    await parts(view);
    fireEvent.click(
      view.getByRole("button", { name: "Show more transactions" }),
    );

    await expect(
      view.findByText("More transactions couldn’t load"),
    ).resolves.toBeTruthy();
    expect(
      within(view.getByRole("list", { name: "Transactions" })).getAllByRole(
        "listitem",
      ),
    ).toHaveLength(2);

    answers.payout = paid({}, { transactions: TRANSACTIONS.slice(2) });
    const retry = view.getByRole("button", { name: "Try again" });
    retry.focus();
    fireEvent.click(retry);
    const count = await view.findByText(/^4 transactions, the newest first/u);

    expect(document.activeElement).toBe(count);
  });

  it("keeps the payouts it has and focuses the count after a successful retry", async () => {
    answers.list = listed({ payouts: [SECOND], hasMore: true });
    const view = show();

    const earlier = await view.findByRole("button", {
      name: "Show earlier payouts",
    });

    answers.list = lost;
    fireEvent.click(earlier);
    const notice = await view.findByRole("alert");

    expect(notice.textContent).toContain("Earlier payouts couldn’t load");
    expect(view.getByRole("link", { name: /\$65\.92/u })).toBeTruthy();

    const pending = Promise.withResolvers<Response>();
    const load = vi.fn(() => pending.promise);
    answers.list = load;
    const retry = within(notice).getByRole("button", { name: "Try again" });
    retry.focus();
    act(() => {
      fireEvent.click(retry);
      fireEvent.click(retry);
    });

    try {
      await waitFor(() => expect(load).toHaveBeenCalledOnce());
    } finally {
      pending.resolve(
        await listed({ payouts: [FIRST], hasMore: true })(
          new URL("https://example.test"),
        ),
      );
    }

    const count = await view.findByText(/^2 payouts so far, the newest first/u);

    expect(document.activeElement).toBe(count);
  });

  it("shows earlier payouts from the last one on and updates the account reading", async () => {
    answers.list = (url) =>
      listed(
        url.searchParams.has("beforePayoutId")
          ? {
              payouts: [FIRST],
              readings: PAYOUTS.readings.map((reading) => ({
                ...reading,
                failure: "access_lost",
              })),
            }
          : { payouts: [SECOND], hasMore: true },
      )(url);
    const view = show();

    const earlier = await view.findByRole("button", {
      name: "Show earlier payouts",
    });

    expect(view.queryByText(/Asym lost access/u)).toBeNull();
    fireEvent.click(earlier);

    await expect(
      view.findByRole("link", { name: /\$167\.02/u }),
    ).resolves.toBeTruthy();
    expect(view.getByRole("link", { name: /\$65\.92/u })).toBeTruthy();
    expect(
      view.getByText(/Asym lost access to your payment account/u),
    ).toBeTruthy();
    expect(askedFor("/payouts").at(-1)).toEqual({
      legalEntityId: ENTITY,
      beforeCreatedAt: SECOND.createdAt,
      beforePayoutId: "po_second",
    });
    expect(
      view.queryByRole("button", { name: "Show earlier payouts" }),
    ).toBeNull();
    expect(view.getByText(/^2 payouts, the newest first/u)).toBeTruthy();
  });

  it("says that payouts aren’t read yet, or that some may be missing", async () => {
    answers.list = listed({ readings: [], payouts: [] });
    const off = show();
    await expect(
      off.findByText("Asym doesn’t read payouts yet"),
    ).resolves.toBeTruthy();
    expect(off.queryByText("There are no payouts yet.")).toBeNull();

    cleanup();
    client.clear();
    answers.list = listed({
      readings: PAYOUTS.readings.map((one) => ({
        ...one,
        completeUntil: null,
        failure: "access_lost",
      })),
      payouts: [],
    });
    const stopped = show();
    await expect(
      stopped.findByText(/Asym lost access to your payment account/u),
    ).resolves.toBeTruthy();
    expect(stopped.getByText("The last reading wasn’t complete")).toBeTruthy();
    expect(
      stopped.getByText(/in Settings, under Payment accounts\./u),
    ).toBeTruthy();
    expect(stopped.getByText(/hasn’t read every payout yet/u)).toBeTruthy();
    expect(stopped.getByText("No payout is read yet.")).toBeTruthy();
    expect(stopped.queryByText("There are no payouts yet.")).toBeNull();

    cleanup();
    client.clear();
    answers.list = listed({ payouts: [] });
    const none = show();
    await expect(
      none.findByText("There are no payouts yet."),
    ).resolves.toBeTruthy();
  });

  it("doesn’t claim there are no payouts when the last reading failed after a complete one", async () => {
    answers.list = listed({
      readings: PAYOUTS.readings.map((one) => ({
        ...one,
        failure: "read_failed",
      })),
      payouts: [],
    });
    const view = show();
    await view.findByText("The last reading wasn’t complete");

    expect(
      view.getByText(/Payouts or their transactions may be missing\./u),
    ).toBeTruthy();
    expect(view.queryByText("There are no payouts yet.")).toBeNull();
    expect(view.getByText("No payout is read yet.")).toBeTruthy();
  });

  it("says that only test payments are read, until a real account is", async () => {
    const view = show();
    await view.findByRole("list", { name: "Your payouts" });
    expect(
      view.getByText(
        "Asym reads only test payments for now, not real payouts.",
      ),
    ).toBeTruthy();

    cleanup();
    client.clear();
    answers.list = listed({
      readings: PAYOUTS.readings.flatMap((one) => [
        one,
        { ...one, livemode: true },
      ]),
    });
    const real = show();
    await real.findByRole("list", { name: "Your payouts" });
    expect(real.queryByText(/only test payments/u)).toBeNull();
  });

  it.each(["list", "payout"] as const)(
    "shows progress while retrying a stale %s",
    async (part) => {
      const view = show(part === "list" ? PAGE : ONE);

      const key =
        part === "list"
          ? ["admin", "accounting", "payouts", "list", ENTITY]
          : ["admin", "accounting", "payouts", "payout", ENTITY, "po_second"];

      await view.findByText(part === "list" ? "Your payouts" : "By fund");
      await waitFor(() => expect(client.getQueryData(key)).toBeDefined());
      answers[part] = lost;

      await act(async () => {
        await client.refetchQueries({ queryKey: key, exact: true });
      });

      const pending = Promise.withResolvers<Response>();
      answers[part] = () => pending.promise;
      const retry = await view.findByRole("button", { name: "Try again" });
      fireEvent.click(retry);

      try {
        await waitFor(() => expect(retry.textContent).toBe("Loading…"));
        expect(retry.getAttribute("aria-disabled")).toBe("true");
      } finally {
        pending.resolve(await usual[part](new URL("https://example.test")));
      }

      await waitFor(() => expect(client.isFetching()).toBe(0));
    },
  );

  it("offers another try when the list or a payout can’t load", async () => {
    answers.list = lost;
    const view = show();
    await expect(
      view.findByText("Your payouts couldn’t load"),
    ).resolves.toBeTruthy();
    answers.list = usual.list;
    fireEvent.click(view.getByRole("button", { name: "Try again" }));
    await expect(
      view.findByRole("list", { name: "Your payouts" }),
    ).resolves.toBeTruthy();

    answers.payout = json(
      { code: "unavailable", error: "No" },
      { status: 503 },
    );
    act(() => visit(ONE));
    await expect(
      view.findByText("This payout couldn’t load"),
    ).resolves.toBeTruthy();
  });

  it("says a payout that isn’t the organization’s isn’t here", async () => {
    answers.payout = json(
      { code: "not_permitted_or_not_found", error: "Accounting wasn’t found." },
      { status: 404 },
    );
    const view = show(ONE);
    await expect(
      view.findByText("You can’t open this payout"),
    ).resolves.toBeTruthy();
    expect(
      view
        .getByRole("link", { name: "Show your payouts" })
        .getAttribute("href"),
    ).toBe(`${PAGE}?entity=${ENTITY}`);
    expect(view.queryByText("This payout couldn’t load")).toBeNull();
  });

  it("removes the whole balance window after a refusal even when the next request fails", async () => {
    answers.payout = opened(balanceDetail);
    const view = show(ONE);
    await view.findByRole("region", { name: "Balance activity" });

    for (const status of [403, 503]) {
      answers.payout = json({ error: "Unavailable" }, { status });
      await act(async () => {
        await client.refetchQueries({ queryKey: ["admin", "accounting"] });
      });
      await waitFor(() => expect(client.isFetching()).toBe(0));
      expect(
        view.queryByRole("region", { name: "Balance activity" }),
      ).toBeNull();
      expect(document.body.textContent).not.toContain("$4.28");
      expect(document.body.textContent).not.toContain("new_kind");
    }
  });

  it.each([
    [404, "payout_not_found", true],
    [404, "not_permitted_or_not_found", false],
    [404, "unknown", false],
    [401, "payout_not_found", false],
    [403, "payout_not_found", false],
  ] as const)(
    "keeps sibling payouts only when the server confirms list access (%i %s)",
    async (status, code, keepList) => {
      const view = show();
      await view.findByRole("link", { name: /\$65\.92/u });
      const list = ["admin", "accounting", "payouts", "list", ENTITY];
      const cached = client.getQueryData(list);
      expect(cached).toBeDefined();
      act(() => visit(ONE));
      await parts(view);
      expect(document.body.textContent).toContain("$65.92");
      answers.payout = json({ code, error: "Unavailable" }, { status });

      const detail = [
        "admin",
        "accounting",
        "payouts",
        "payout",
        ENTITY,
        "po_second",
      ];

      await act(async () => {
        await client.refetchQueries({ queryKey: detail, exact: true });
      });
      expect(client.getQueryData(detail)).toBeUndefined();
      expect(client.getQueryData(list)).toBe(keepList ? cached : undefined);
      await waitFor(() =>
        expect(document.body.textContent).not.toContain("$65.92"),
      );
    },
  );

  it("keeps amounts hidden after Accounting refuses access and its next check fails", async () => {
    const view = show(ONE);
    await parts(view);

    const refreshAccounting = async () => {
      await act(async () => {
        await client.refetchQueries({
          queryKey: ["admin", "accounting"],
          exact: true,
        });
      });
    };

    answers.doorway = json({ error: "No" }, { status: 403 });
    await refreshAccounting();
    await view.findByText("No access to Accounting");
    expect(document.body.textContent).not.toContain("$65.92");

    answers.doorway = json({ error: "Unavailable" }, { status: 503 });
    await refreshAccounting();
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(document.body.textContent).not.toContain("$65.92");
    expect(view.getByText("Accounting couldn’t load")).toBeTruthy();

    answers.doorway = usual.doorway;
    answers.payout = json({ error: "Unavailable" }, { status: 503 });
    await refreshAccounting();
    await view.findByText("This payout couldn’t load");
    expect(document.body.textContent).not.toContain("$65.92");

    answers.payout = usual.payout;
    fireEvent.click(view.getByRole("button", { name: "Try again" }));
    await parts(view);
    expect(document.body.textContent).toContain("$65.92");
  });

  it("takes the list’s amounts away when the request for earlier payouts is refused", async () => {
    answers.list = listed({ payouts: [SECOND], hasMore: true });
    const view = show();

    const earlier = await view.findByRole("button", {
      name: "Show earlier payouts",
    });

    expect(view.getByRole("link", { name: /\$65\.92/u })).toBeTruthy();
    answers.list = json({ error: "No" }, { status: 403 });
    fireEvent.click(earlier);
    const notice = await view.findByRole("alert");

    expect(document.body.textContent).not.toContain("$65.92");
    expect(notice.textContent).toContain("Your payouts couldn’t load");
    expect(view.queryByText(/payout so far/u)).toBeNull();
    expect(view.queryByText("Show earlier payouts")).toBeNull();

    answers.list = json({ error: "Unavailable" }, { status: 503 });
    fireEvent.click(view.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(document.body.textContent).not.toContain("$65.92");
    expect(view.queryByText(/only test payments/u)).toBeNull();
    expect(view.getByText("Your payouts couldn’t load")).toBeTruthy();

    answers.list = usual.list;
    fireEvent.click(view.getByRole("button", { name: "Try again" }));
    await expect(
      view.findByRole("link", { name: /\$65\.92/u }),
    ).resolves.toBeTruthy();
  });

  it("takes a payout’s amounts away when it may not be read anymore", async () => {
    const view = show(ONE);
    await parts(view);
    answers.payout = json({ error: "No" }, { status: 403 });
    await act(async () => {
      await client.refetchQueries();
    });

    await expect(
      view.findByText("You can’t open this payout"),
    ).resolves.toBeTruthy();
    expect(document.body.textContent).not.toContain("$65.92");

    answers.payout = json({ error: "Unavailable" }, { status: 503 });
    await act(async () => {
      await client.refetchQueries();
    });
    await view.findByRole("alert");
    expect(document.body.textContent).not.toContain("$65.92");
    expect(view.getByText("This payout couldn’t load")).toBeTruthy();
  });

  it("moves the focus to the heading of the next view, not on arrival", async () => {
    const view = show();
    await view.findByRole("list", { name: "Your payouts" });
    expect(document.activeElement).toBe(document.body);

    act(() => visit(ONE));
    await waitFor(() =>
      expect(document.activeElement?.textContent).toBe("Payout of $65.92"),
    );
    expect(
      view.getByRole("link", { name: "All payouts" }).getAttribute("href"),
    ).toBe(`${PAGE}?entity=${ENTITY}`);

    act(() => visit(PAGE));
    await waitFor(() =>
      expect(document.activeElement?.textContent).toBe("Your payouts"),
    );
  });

  it("asks for nothing without the right, for another legal entity or without one", async () => {
    answers.capabilities = [];
    const stranger = show();
    expect(stranger.getByText("No access to Accounting")).toBeTruthy();
    expect(asked.mock.calls.filter(([path]) => path.startsWith(ROUTE))).toEqual(
      [],
    );

    cleanup();
    answers.capabilities = usual.capabilities;

    const elsewhere = show(
      `${PAGE}?entity=99999999-9999-4999-8999-999999999999`,
    );

    await expect(
      elsewhere.findByText("These payouts aren’t in your organization"),
    ).resolves.toBeTruthy();

    cleanup();
    client.clear();
    answers.doorway = json({
      state: "blocked",
      reason: "multi_entity_not_ready",
    });
    const several = show();
    await expect(
      several.findByText("One legal entity only for now"),
    ).resolves.toBeTruthy();
    expect(askedFor("/payouts")).toEqual([]);
  });
});
