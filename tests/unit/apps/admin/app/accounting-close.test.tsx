// @vitest-environment jsdom
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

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

import { providerWords } from "../../../../../apps/admin/app/(app)/accounting/close-payout-words";
import { Periods } from "../../../../../apps/admin/app/(app)/accounting/periods";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import {
  CLOSE_CHANGED,
  CLOSE_CODES,
  CLOSE_NEEDS_SOMEONE_ELSE,
  CLOSE_STATEMENTS,
  EXCEPTION_NEEDS_AUTHORITY,
} from "../../../../../packages/api/src/admin/accounting/close-answer";
import type {
  AccountingClose,
  CloseBankAccount,
  CloseUnexplained,
  CloseCode,
  CloseFinding,
  CloseItem,
} from "../../../../../packages/api/src/admin/accounting/close-answer";
import { PERIODS_CHANGED } from "../../../../../packages/api/src/admin/accounting/periods-answer";
import type {
  Period,
  PeriodChange,
} from "../../../../../packages/api/src/admin/accounting/periods-answer";
import { ENTITY } from "./accounting-chart-fixture";

const START = "2026-01-01";

const OPEN = "Close for good January 2026";

const REASON = "What did you check?";

const CARD = "cccccccc-0000-4000-8000-000000000001";

const OTHER = "cccccccc-0000-4000-8000-000000000002";

const GIFT = "dddddddd-0000-4000-8000-000000000001";

const NO_CARDS = "We have no organization cards.";

const softClosed: PeriodChange = {
  sequence: 1,
  fromState: "open",
  toState: "soft_closed",
  reason: "The bank agrees.",
  changedAt: "2026-02-03T10:00:00Z",
  changedByName: "Ada Finance",
  commandId: "aaaaaaaa-0000-4000-8000-000000000000",
};

const january: Period = {
  periodStart: START,
  periodEnd: "2026-01-31",
  fiscalYearStart: START,
  numberInYear: 1,
  state: "soft_closed",
  outOfDate: false,
  softCloseRefusal: "period_is_soft_closed",
  sharedCosts: [],
  changes: [softClosed],
};

const item: CloseItem = {
  kind: "gift",
  id: GIFT,
  ordinal: null,
  date: "2026-01-12",
  amountCents: 10_000,
  currency: "usd",
  state: "gift_posted",
  what: null,
  why: null,
  waitsFor: null,
  shortCents: null,
  differenceCents: null,
};

const PROVIDER = "processor-thing-1";

const fromProvider = (
  kind: string,
  state: string | null,
  what: string | null = null,
  extra: Partial<CloseItem> = {},
): CloseItem => ({
  ...item,
  kind,
  state,
  what,
  id: PROVIDER,
  amountCents: 6592,
  ...extra,
});

const UNDATED = { date: null, amountCents: null, currency: null };

const PROVIDER_ITEMS: [string, CloseItem][] = [
  [
    "Asym has read your payment processor’s records only up to this day",
    fromProvider("provider_account", "not_read", null, { amountCents: null }),
  ],
  [
    "Asym hasn’t read your payment processor’s records yet",
    fromProvider("provider_account", "not_read", null, UNDATED),
  ],
  [
    "An account at your payment processor was disconnected before Asym saw it empty",
    fromProvider("provider_account", "disconnected", null, UNDATED),
  ],
  [
    "$65.92 · Difference $0.01 · Your opening balances for money at your payment processor aren’t what it held then",
    fromProvider("opening", "opening_differs", "processor_clearing", {
      differenceCents: 1,
    }),
  ],
  [
    "Your opening balances for payouts on their way aren’t what your payment processor had sent then",
    fromProvider("opening", "opening_differs", "payout_in_transit"),
  ],
  [
    "Asym hasn’t read what your payment processor held when your books opened",
    fromProvider("opening", "opening_not_read", "processor_clearing"),
  ],
  [
    "$65.92 · At your payment processor when your books opened · Asym can’t tell whether 2 payouts reached your bank before your books opened. Check the deposit dates on your bank statement against your opening balances. Contact support to reconcile the payouts.",
    fromProvider("opening", "payout_arrival_unclear", "payout_in_transit", {
      unclearPayouts: 2,
    }),
  ],
  [
    "$65.92 · Payout left your payment processor · Not released yet",
    fromProvider("payout", "exact", "payout_left"),
  ],
  [
    "Payout arrived at your bank · Not released yet",
    fromProvider("payout", null, "payout_arrived"),
  ],
  [
    "Your bank didn’t pay your payment processor · Not released yet",
    fromProvider("payout", null, "payout_returned", { amountCents: -6592 }),
  ],
  [
    "Difference $0.01 · Payout left your payment processor · Its transactions don’t add up to the payout",
    fromProvider("payout", "differs", "payout_left", { differenceCents: 1 }),
  ],
  [
    "The payment processor hasn’t finished its list for this payout",
    fromProvider("payout", "waiting", "payout_left"),
  ],
  [
    "It’s in a currency Asym can’t record yet",
    fromProvider("payout", "payout_in_other_currency", "payout_left", {
      currency: "eur",
    }),
  ],
  [
    "Payout left your payment processor · Not in these books yet",
    fromProvider("payout", "something_new", "payout_left"),
  ],
  ["Fee · Not released yet", fromProvider("processor_cost", "cost")],
  ["Fee · Not released yet", fromProvider("processor_cost", "no_cost")],
  [
    "Fee · Not confirmed by the payment processor yet",
    fromProvider("processor_cost", "not_read"),
  ],
  [
    "Fee · Its details don’t add up",
    fromProvider("processor_cost", "two_costs"),
  ],
  [
    "Fee · It’s in a currency Asym can’t record yet",
    fromProvider("processor_cost", "cost_in_other_currency"),
  ],
  [
    "Payment at your payment processor that Giving doesn’t know",
    fromProvider("provider_movement", "not_in_giving", "charge"),
  ],
  [
    "Refund at your payment processor that Giving doesn’t know",
    fromProvider("provider_movement", "not_in_giving", "refund"),
  ],
  [
    "Payment that failed after its gift was posted",
    fromProvider("provider_movement", "payment_failed", "charge_failure"),
  ],
  [
    "Payout that Asym hasn’t read yet",
    fromProvider("provider_movement", "payout_not_read", "payout"),
  ],
  [
    "Payment that your payment processor changed after a payout had counted it",
    fromProvider("provider_movement", "amount_differs", "charge"),
  ],
  [
    "Part of a dispute above what its gift had left",
    fromProvider("provider_movement", "dispute_above_gift", "dispute"),
  ],
  [
    "Transaction only partly in your opening balances",
    fromProvider("provider_movement", "before_the_opening", "refund"),
  ],
  [
    "A kind of transaction Asym can’t record without your team",
    fromProvider("provider_movement", "movement_not_ready", "topup"),
  ],
  [
    "Gift · Your payment processor never counted this money",
    fromProvider("entry", "not_at_the_processor", "gift_posted"),
  ],
  [
    "Difference $0.01 · Refund · Your payment processor counted another amount",
    fromProvider("entry", "amount_differs", "refund", { differenceCents: 1 }),
  ],
  [
    "Failed refund · Your payment processor already paid out without it",
    fromProvider("entry", "left_behind", "refund_returned"),
  ],
  [
    "Returned fee · Your payment processor never counted this money",
    fromProvider("entry", "not_at_the_processor", "processor_cost_returned"),
  ],
  [
    "Payout that came back · Your payment processor never counted this money",
    fromProvider("entry", "not_at_the_processor", "payout_returned"),
  ],
  [
    "Decision of your team · Your books have this money twice · Take that entry back under “Refunds and disputes”, in “Decided so far”",
    fromProvider("entry", "booked_twice", "money_settled"),
  ],
  [
    "Money that moved back · Your payment processor counted another amount · Take that entry back under “Refunds and disputes”, in “Decided so far”",
    fromProvider("entry", "amount_differs", "money_returned"),
  ],
  [
    "Lost dispute · Your payment processor counted another amount",
    fromProvider("entry", "amount_differs", "dispute_lost"),
  ],
  [
    "Your payment processor and these books don’t agree on this",
    fromProvider("something_new", "something_new", "something_new", UNDATED),
  ],
];

const clear = (code: CloseCode): CloseFinding => ({
  code,
  state: "clear",
  found: 0,
  amountCents: null,
  items: [],
});

const COMPOSED = new Set<CloseCode>([
  "card_debt",
  "attestation",
  "bank_accounts_at_year_end",
]);

const findings = (...other: CloseFinding[]) =>
  CLOSE_CODES.filter((code) => !COMPOSED.has(code)).map(
    (code) => other.find((finding) => finding.code === code) ?? clear(code),
  );

const ready: AccountingClose = {
  legalEntityId: ENTITY,
  periodStart: START,
  closesYear: false,
  revision: 1,
  viewSha256: "a".repeat(64),
  findings: findings(),
  statements: CLOSE_STATEMENTS.map((code) => ({
    code,
    text: `Statement ${code}.`,
  })),
  liabilities: [
    { accountId: OTHER, number: "2300", name: "Other debts", owedCents: 5 },
    { accountId: CARD, number: "2100", name: "Visa", owedCents: 80_000 },
  ],
  bankAccounts: [],
  yearEndExceptionCents: null,
  mayAcceptExceptions: true,
  cardsLastMonth: [],
  giftsInIntake: 0,
  needsSomeoneElse: false,
};

const gifts: CloseFinding = {
  code: "gifts",
  state: "open",
  found: 22,
  amountCents: 220_000,
  items: [item],
};

const closed: CloseFinding = {
  code: "period",
  state: "open",
  found: 1,
  amountCents: null,
  items: [
    { ...item, kind: "period", id: START, what: "period_is_hard_closed" },
  ],
};

const CHECKING = "eeeeeeee-0000-4000-8000-000000000001";

const SAVINGS = "eeeeeeee-0000-4000-8000-000000000002";

const checking: CloseBankAccount = {
  accountId: CHECKING,
  number: "1000",
  name: "Checking",
  status: "not_reconciled",
  reconciledThrough: "2025-12-31",
  differenceCents: 1,
  changes: [],
  openItemsCents: 0,
  takenBackCents: 0,
  unexplained: [],
  mayAccept: true,
};

const savings: CloseBankAccount = {
  ...checking,
  accountId: SAVINGS,
  number: "1010",
  name: "Savings",
  status: "evidence_changed",
  reconciledThrough: null,
  differenceCents: null,
};

const pettyCash: CloseBankAccount = {
  ...checking,
  accountId: OTHER,
  number: "1020",
  name: "Petty cash",
  status: "account_not_linked",
  reconciledThrough: null,
  differenceCents: 5000,
};

const banks = (
  bankAccounts: CloseBankAccount[],
  extra: Partial<AccountingClose> = {},
  code: CloseCode = "bank_accounts",
): Partial<AccountingClose> => ({
  bankAccounts,
  findings: [
    ...findings().filter((finding) => finding.code !== "bank_accounts"),
    {
      ...clear(code),
      state: "open",
      found: bankAccounts.length,
      items: bankAccounts.map(({ accountId, status }) => ({
        ...item,
        why: status,
        kind: "account",
        id: accountId,
        date: null,
        amountCents: null,
        currency: null,
        state: null,
      })),
    },
  ],
  ...extra,
});

type Answer = () => Promise<Response>;

const json =
  (...answer: Parameters<typeof Response.json>): Answer =>
  () =>
    Promise.resolve(Response.json(...answer));

const closeOf = (extra: Partial<AccountingClose> = {}) =>
  json({ state: "found", found: { ...ready, ...extra } });

const periodsOf = (revision: number, period: Partial<Period> = {}) =>
  json({
    state: "found",
    periods: {
      legalEntityId: ENTITY,
      state: "native",
      today: "2026-04-10",
      revision,
      twoPeople: false,
      mayOpenFully: false,
      periods: [{ ...january, ...period }],
    },
  });

const lost: Answer = () => Promise.reject(new TypeError("Failed to fetch"));

const applied = json({
  outcome: "applied",
  legalEntityId: ENTITY,
  periodStart: START,
  revision: 2,
});

const answers = { periods: periodsOf(1), close: closeOf(), write: applied };

const asked: string[] = [];

const sent = vi.fn<(body: z.infer<typeof sentSchema>) => void>();

const sentSchema = z.looseObject({ commandId: z.uuid() });

const hardClosed = (change: Partial<PeriodChange>): Partial<Period> => ({
  state: "hard_closed",
  softCloseRefusal: "period_is_hard_closed",
  changes: [
    {
      ...softClosed,
      sequence: 2,
      fromState: "soft_closed",
      toState: "hard_closed",
      reason: "All agrees.",
      ...change,
    },
    softClosed,
  ],
});

const storedNow: Answer = () =>
  periodsOf(
    2,
    hardClosed({ commandId: sent.mock.calls[0]?.[0].commandId ?? "" }),
  )();

let client: QueryClient;

configure({ asyncUtilTimeout: 10_000 });

const answerOf = (url: string) => {
  if (url.includes("/book-check")) {
    return json({
      state: "found",
      check: {
        legalEntityId: ENTITY,
        state: "native",
        hold: null,
        mayCheck: true,
        progress: null,
        result: null,
        earlier: [],
      },
    });
  }

  return url.includes("/close") ? answers.close : answers.periods;
};

beforeEach(() => {
  answers.periods = periodsOf(1);
  answers.close = closeOf();
  answers.write = applied;
  asked.length = 0;
  sent.mockReset();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    if (init?.method !== "POST") {
      asked.push(url);

      return answerOf(url)();
    }

    sent(sentSchema.parse(JSON.parse(z.string().parse(init.body))));

    return answers.write();
  });
});

afterEach(() => {
  cleanup();
  client.clear();
  vi.unstubAllGlobals();
});

async function open() {
  const view = render(
    <QueryClientProvider client={client}>
      <Periods canManage />
    </QueryClientProvider>,
  );

  fireEvent.click(await view.findByRole("button", { name: OPEN }));

  return view;
}

type View = Awaited<ReturnType<typeof open>>;

const formOf = async (view: View) =>
  await view.findByRole("form", { name: /January 2026/u });

const row = (
  change: "unmatched" | "gone" | "added",
  date: string,
  amountCents: number,
  description: string | null,
) => ({ observationId: date, change, date, amountCents, description });

const reload = () => act(() => client.refetchQueries());

const AGAIN = "I checked this month’s list and my reasons again.";

const CHANGED = /^This month’s list changed while you were working/u;

const tick = (view: View, name: string | RegExp) =>
  fireEvent.click(view.getByRole("checkbox", { name }));

const submit = (view: View) =>
  fireEvent.click(view.getByRole("button", { name: "Close for good" }));

const writeReason = (view: View) =>
  fireEvent.change(view.getByLabelText(REASON), {
    target: { value: "All agrees." },
  });

async function filled() {
  const view = await open();
  await formOf(view);

  for (const code of CLOSE_STATEMENTS) {
    tick(view, `Statement ${code}.`);
  }

  tick(view, NO_CARDS);
  writeReason(view);

  return view;
}

describe("AL-3702: closing a month for good", () => {
  it("shows no count while it loads, and moves to the list", async () => {
    answers.close = () => Promise.withResolvers<Response>().promise;
    const view = await open();
    expect(
      view.getByRole("status", {
        name: "Checking what this month still needs",
      }),
    ).toBeTruthy();
    expect(document.activeElement?.textContent).toBe(
      "Close January 2026 for good",
    );
    expect(view.queryByText(/points? (?:is|are) left/u)).toBeNull();
    expect(view.queryByText(/\b0\b/u)).toBeNull();
    expect(asked.at(-1)).toBe(
      `/api/admin/accounting/close?legalEntityId=${ENTITY}&periodStart=${START}`,
    );
  });

  it("lists what blocks first, then what Asym can’t check, then what is done, without a button to close", async () => {
    answers.close = closeOf({
      findings: findings(gifts, { ...clear("payouts"), state: "not_built" }),
      giftsInIntake: 3,
    });
    const view = await open();
    await view.findByText(
      "2 points are left before you can close this month for good.",
    );

    const todo = view.getByRole("list", { name: "Still to do" });
    expect(todo.textContent).toContain(
      "22 gifts from this month or earlier aren’t in these books. $2,200.00 in all.",
    );
    expect(todo.textContent).toContain("$100.00 · Not released yet");
    expect(todo.textContent).toContain("And 21 more");
    expect(todo.textContent).not.toContain(GIFT);
    expect(
      within(todo)
        .getByRole("link", { name: "Go to Releases" })
        .getAttribute("href"),
    ).toBe("#accounting-releases");

    const waits = view.getByRole("list", { name: "What Asym can’t check yet" });
    expect(waits.textContent).toBe("Payouts and processor fees");
    const done = view.getByText("Done (16)").closest("details");
    expect(done?.open).toBe(false);
    const words = view.container.textContent;
    expect(words.indexOf("Still to do")).toBeLessThan(
      words.indexOf("What Asym can’t check yet"),
    );
    expect(words.indexOf("What Asym can’t check yet")).toBeLessThan(
      words.indexOf("Done (16)"),
    );
    expect(words).toContain("3 gifts are still in intake.");
    expect(view.queryByRole("form")).toBeNull();
    expect(view.queryByRole("button", { name: "Close for good" })).toBeNull();
  });

  it.each(CLOSE_CODES.filter((code) => !COMPOSED.has(code)))(
    "says in words what %s needs, one and many",
    async (code) => {
      answers.close = closeOf({
        findings: findings({ ...clear(code), state: "open", found: 1 }),
      });
      const view = await open();
      await view.findByText(
        "1 point is left before you can close this month for good.",
      );
      const one = view.getByRole("list", { name: "Still to do" }).textContent;
      expect(one).not.toMatch(/undefined|_|\bnull\b/u);
      expect(one.length).toBeGreaterThan(20);
    },
  );

  it.each([
    ["booked_twice", "money_settled"],
    ["amount_differs", "money_returned"],
  ] as const)("links to Refunds first for %s on %s", async (state, what) => {
    answers.close = closeOf({
      findings: findings({
        code: "payouts",
        state: "open",
        found: 1,
        amountCents: null,
        items: [fromProvider("entry", state, what)],
      }),
    });
    const view = await open();
    await view.findByText(/^1 point is left/u);
    const todo = view.getByRole("list", { name: "Still to do" });
    expect(
      within(todo)
        .getAllByRole("link")
        .map((link) => link.textContent),
    ).toStrictEqual(["Go to Refunds", "Go to Payouts to your bank"]);
  });

  it.each(PROVIDER_ITEMS)(
    "says what is left of a payout or fee in words: %s",
    async (words, one) => {
      answers.close = closeOf({
        findings: findings({
          code: "payouts",
          state: "open",
          found: 1,
          amountCents: null,
          items: [one],
        }),
      });
      const view = await open();
      await view.findByText(/^1 point is left/u);
      const todo = view.getByRole("list", { name: "Still to do" });
      expect(todo.textContent).toContain(words);
      expect(todo.textContent).toContain(
        "1 thing about your payouts and processor fees doesn’t agree with these books yet.",
      );
      expect(todo.textContent).not.toMatch(/_|undefined|\bnull\b/u);
      expect(todo.textContent).not.toContain(PROVIDER);
      expect(todo.textContent).not.toContain("more");
    },
  );

  it.each(["correction", "void"])(
    "explains a %s without sending Finance to Refunds",
    async (what) => {
      answers.close = closeOf({
        findings: findings({
          ...gifts,
          code: "gift_changes",
          found: 1,
          amountCents: null,
          items: [{ ...item, kind: "gift_change", what }],
        }),
      });
      const view = await open();
      const todo = await view.findByRole("list", { name: "Still to do" });
      expect(todo.textContent).toContain("Asym can’t record corrections yet");
      expect(
        within(todo).queryByRole("link", { name: "Go to Refunds" }),
      ).toBeNull();
    },
  );

  it("does not ask to link a retired bank account", async () => {
    answers.close = closeOf(
      banks([{ ...pettyCash, mayAccept: false, status: "account_retired" }]),
    );
    const view = await open();
    const todo = await view.findByRole("list", { name: "Still to do" });
    expect(todo.textContent).toContain("retired");
    expect(todo.textContent).not.toContain("Link this account");
    expect(todo.textContent).not.toContain("Go to Reconciliation");
    expect(todo.textContent).toContain("Go to Entries");
  });

  it("names a by-hand payout that differs, how much stands in other funds, and leads to Entries", async () => {
    answers.close = closeOf({
      findings: findings({
        code: "payouts",
        state: "open",
        found: 2,
        amountCents: 7000,
        items: [
          fromProvider("payout", "by_hand_differs", "payout_left", {
            id: "po_by_hand_1",
            amountCents: 11_700,
            differenceCents: 2000,
          }),
          fromProvider("processor_cost", "cost", null, {
            id: "txn_fee_1",
            amountCents: 5000,
          }),
        ],
      }),
    });
    const view = await open();
    await view.findByText(/^1 point is left/u);
    const todo = view.getByRole("list", { name: "Still to do" });
    expect(todo.textContent).toContain("$117.00");
    expect(todo.textContent).toContain("Difference $20.00");
    expect(todo.textContent).toContain("po_by_hand_1");
    expect(todo.textContent).toContain("under “Entries”");
    expect(
      within(todo)
        .getByRole("link", { name: "Go to Entries" })
        .getAttribute("href"),
    ).toBe("#accounting-entries");
    expect(
      within(todo)
        .getByRole("link", { name: "Go to Payouts to your bank" })
        .getAttribute("href"),
    ).toBe("#accounting-payout-releases");
    expect(
      within(todo)
        .getByRole("link", { name: /po_by_hand_1/u })
        .getAttribute("href"),
    ).toContain("payout=po_by_hand_1");
  });

  it.each([
    "before_the_opening",
    "dispute_above_gift",
    "movement_not_ready",
    "not_in_giving",
  ])("leads to where your team decides about %s", async (state) => {
    answers.close = closeOf({
      findings: findings({
        code: "payouts",
        state: "open",
        found: 1,
        amountCents: null,
        items: [fromProvider("provider_movement", state, "dispute")],
      }),
    });
    const view = await open();
    await view.findByText(/^1 point is left/u);
    const todo = view.getByRole("list", { name: "Still to do" });
    expect(
      within(todo)
        .getAllByRole("link", { name: /^Go to/u })
        .map((link) => [link.textContent, link.getAttribute("href")]),
    ).toEqual([
      ["Go to Refunds", "#accounting-refunds"],
      ["Go to Payouts to your bank", "#accounting-payout-releases"],
    ]);
  });

  it("has dedicated words for every kind, state and what that private.close_payouts can emit", () => {
    const migrationsDir = path.resolve(process.cwd(), "supabase/migrations");

    const files = readdirSync(migrationsDir)
      .filter((name) => name.endsWith(".sql") && !name.startsWith("rollback_"))
      .sort();

    const readFunction = (signature: string, name: string) => {
      let body = "";

      const createPattern = new RegExp(
        `CREATE(?:\\s+OR\\s+REPLACE)?\\s+FUNCTION\\s+${name.replaceAll(".", "\\.")}\\([\\s\\S]*?AS\\s+\\$\\$([\\s\\S]*?)\\$\\$;`,
        "u",
      );

      const patchPattern = new RegExp(
        `\\('${signature.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&")}',\\s*\\d+,\\s*\\$([a-zA-Z0-9_]*)\\$([\\s\\S]*?)\\$\\1\\$,\\s*\\$([a-zA-Z0-9_]*)\\$([\\s\\S]*?)\\$\\3\\$\\)`,
        "gu",
      );

      for (const file of files) {
        const sql = readFileSync(path.join(migrationsDir, file), "utf-8");
        const created = createPattern.exec(sql);

        if (created?.[1]) {
          body = created[1];
        }

        for (const patch of sql.matchAll(patchPattern)) {
          const oldText = patch[2] ?? "";
          const newText = patch[4] ?? "";

          if (oldText && body.includes(oldText)) {
            body = body.replace(oldText, newText);
          }
        }
      }

      expect(body.length, `Missing SQL definition for ${name}`).toBeGreaterThan(
        0,
      );

      return body;
    };

    const literalsIn = (sql: string) =>
      [
        ...new Set(
          [...sql.matchAll(/(?:THEN|ELSE)\s+'([a-z_]+)'/gu)].map(
            (match) => match[1] ?? "",
          ),
        ),
      ].filter(Boolean);

    const cteOf = (sql: string, cteName: string) => {
      const match = new RegExp(
        `${cteName}\\s+AS\\s+MATERIALIZED\\s*\\(([\\s\\S]*?)\\n\\s*\\)(?:,|\\s+SELECT)`,
        "u",
      ).exec(sql);

      expect(match?.[1], `Missing CTE ${cteName}`).toBeTruthy();

      return match?.[1] ?? "";
    };

    const closePayouts = readFunction(
      "private.close_payouts(uuid,uuid,bigint,date)",
      "private.close_payouts",
    );

    const payoutStateSql = readFunction(
      "private.settlement_payout_state(uuid,text,jsonb,boolean,text,text,integer,text[])",
      "private.settlement_payout_state",
    );

    const costStateSql = readFunction(
      "private.settlement_costs_at(uuid,uuid,text[],integer[])",
      "private.settlement_costs_at",
    );

    const kinds = [
      ...new Set(
        [
          ...closePayouts.matchAll(
            /SELECT\s+\d+(?:\s+AS\s+rank)?,\s*'([a-z_]+)'/gu,
          ),
        ].map((match) => match[1] ?? ""),
      ),
    ];

    expect(kinds).toContain("balance");

    const unknownProblem = cteOf(closePayouts, "unknown").replaceAll(
      /EXISTS\s*\([\s\S]*?\)\s*THEN/gu,
      "THEN",
    );

    const movementStates = [
      ...new Set([
        ...literalsIn(cteOf(closePayouts, "intake")),
        ...literalsIn(unknownProblem),
      ]),
    ];

    const entryStates = literalsIn(cteOf(closePayouts, "left_over"));

    const payoutStates = [
      ...new Set([
        ...literalsIn(payoutStateSql),
        "payout_in_other_currency",
        "by_hand_differs",
        "not_attributable",
      ]),
    ];

    const costStateCase = /CASE[\s\S]*?END AS state/u.exec(costStateSql)?.[0];
    expect(costStateCase).toBeTruthy();

    const costStates = [
      ...new Set([
        ...literalsIn(costStateCase ?? ""),
        "cost_in_other_currency",
      ]),
    ];

    const sampleOfKind = new Map<string, [string | null, string | null]>([
      ["provider_account", ["disconnected", null]],
      ["opening", ["opening_differs", "processor_clearing"]],
      ["payout", ["exact", "payout_left"]],
      ["processor_cost", ["cost", null]],
      ["provider_movement", ["payment_failed", null]],
      ["entry", ["not_at_the_processor", "gift_posted"]],
      ["balance", ["balance_differs", "processor_clearing"]],
    ]);

    const cases: {
      label: string;
      item: CloseItem;
      forbidden: readonly string[];
    }[] = [
      ...kinds.map((kind) => {
        const [sampleState, sampleWhat] = sampleOfKind.get(kind) ?? [
          null,
          null,
        ];

        return {
          label: `kind=${kind}`,
          item: fromProvider(kind, sampleState, sampleWhat),
          forbidden: [
            "Your payment processor and these books don’t agree on this",
          ],
        };
      }),
      ...["disconnected", "not_read"].map((state) => ({
        label: `provider_account/${state}`,
        item: fromProvider("provider_account", state, null),
        forbidden: [
          "Your payment processor and these books don’t agree on this",
        ],
      })),
      ...["opening_not_read", "opening_differs"].flatMap((state) =>
        ["processor_clearing", "payout_in_transit"].map((what) => ({
          label: `opening/${state}/${what}`,
          item: fromProvider("opening", state, what),
          forbidden: [
            "Your payment processor and these books don’t agree on this",
          ],
        })),
      ),
      ...["payout_left", "payout_arrived", "payout_returned"].map((what) => ({
        label: `payout/null/${what}`,
        item: fromProvider("payout", null, what),
        forbidden: ["Payout", "Not in these books yet"],
      })),
      ...payoutStates.map((state) => ({
        label: `payout/${state}`,
        item: fromProvider("payout", state, "payout_left"),
        forbidden: [
          "Payout",
          "Not in these books yet",
          "Your payment processor and these books don’t agree on this",
        ],
      })),
      ...costStates.map((state) => ({
        label: `processor_cost/${state}`,
        item: fromProvider("processor_cost", state, null),
        forbidden: [
          "Not in these books yet",
          "Your payment processor and these books don’t agree on this",
        ],
      })),
      ...movementStates.flatMap((state) =>
        state === "not_in_giving"
          ? []
          : [
              {
                label: `provider_movement/${state}`,
                item: fromProvider("provider_movement", state, "charge"),
                forbidden: [
                  "Your payment processor and these books don’t agree on this",
                ],
              },
            ],
      ),
      ...[
        "charge",
        "charge_failure",
        "refund",
        "refund_failure",
        "dispute",
        "dispute_reversal",
      ].map((what) => ({
        label: `provider_movement/not_in_giving/${what}`,
        item: fromProvider("provider_movement", "not_in_giving", what),
        forbidden: [
          "Transaction at your payment processor that Giving doesn’t know",
          "Your payment processor and these books don’t agree on this",
        ],
      })),
      ...entryStates.map((state) => ({
        label: `entry/${state}`,
        item: fromProvider("entry", state, "gift_posted"),
        forbidden: [
          "Entry",
          "Your payment processor and these books don’t agree on this",
        ],
      })),
      ...[
        "gift_posted",
        "refund",
        "refund_returned",
        "dispute_opened",
        "dispute_won",
        "dispute_called_off",
        "dispute_lost",
        "dispute_won_after_loss",
        "processor_cost",
        "processor_cost_returned",
        "payout_returned",
        "payout_taken_back",
      ].map((what) => ({
        label: `entry/not_at_the_processor/${what}`,
        item: fromProvider("entry", "not_at_the_processor", what),
        forbidden: [
          "Entry",
          "Your payment processor and these books don’t agree on this",
        ],
      })),
      {
        label: "balance/balance_differs/processor_clearing",
        item: fromProvider("balance", "balance_differs", "processor_clearing"),
        forbidden: [
          "Your payment processor and these books don’t agree on this",
        ],
      },
    ];

    for (const { label, item: one, forbidden } of cases) {
      const words = providerWords(one);
      expect(words.length, label).toBeGreaterThan(0);

      for (const fallback of forbidden) {
        expect(words, label).not.toContain(fallback);
      }
    }
  });

  it.each([
    ["gift_recorded_outside_asym", "$100.00 · Recorded outside Asym first"],
    ["history_entry_differs", "$100.00 · Changed after its entry was posted"],
  ])(
    "leads a gift from another system to the entries, where a person records it: %s",
    async (state, words) => {
      const outside = {
        ...gifts,
        found: 1,
        items: [{ ...item, state }],
      };

      answers.close = closeOf({ findings: findings(outside) });
      const view = await open();
      await view.findByText(/^1 point is left/u);
      const todo = view.getByRole("list", { name: "Still to do" });
      expect(todo.textContent).toContain(words);
      expect(
        within(todo)
          .getByRole("link", { name: "Record gifts from another system" })
          .getAttribute("href"),
      ).toBe("#accounting-entries");
      expect(
        within(todo).queryByRole("link", { name: "Go to Releases" }),
      ).toBeNull();
      view.unmount();

      answers.close = closeOf({
        findings: findings({
          ...outside,
          found: 2,
          items: [...outside.items, { ...item, id: OTHER }],
        }),
      });
      const both = await open();
      await both.findByText(/^1 point is left/u);

      for (const name of [
        "Go to Releases",
        "Record gifts from another system",
      ]) {
        expect(both.getByRole("link", { name })).toBeTruthy();
      }
    },
  );

  it("says why a dispute keeps the month open, and leads to it", async () => {
    const dispute = { ...item, kind: "dispute", state: null };
    answers.close = closeOf({
      findings: findings({
        code: "ended_disputes",
        state: "open",
        found: 2,
        amountCents: null,
        items: [
          { ...dispute, what: "step_not_booked" },
          { ...dispute, id: OTHER, what: "still_owed", amountCents: 1 },
        ],
      }),
    });
    const view = await open();
    await view.findByText(/^1 point is left/u);
    const todo = view.getByRole("list", { name: "Still to do" });
    expect(todo.textContent).toContain(
      "2 disputes aren’t finished in these books yet.",
    );
    expect(todo.textContent).toContain("$100.00 · Not released yet");
    expect(todo.textContent).toContain(
      "$0.01 · It ended, but these books still show it as owed",
    );
    expect(
      within(todo).getByRole("link", { name: "Go to Refunds" }),
    ).toBeTruthy();
  });

  it("asks for each statement by itself, and says what is missing", async () => {
    const view = await open();
    const form = await formOf(view);
    expect(within(form).getAllByRole("checkbox")).toHaveLength(
      CLOSE_STATEMENTS.length + ready.liabilities.length + 1,
    );
    tick(view, "Statement pay_runs.");
    submit(view);
    await waitFor(() => {
      expect(document.activeElement?.getAttribute("role")).toBe("alert");
    });
    const links = within(view.getByRole("alert")).getAllByRole("link");
    expect(links.map(({ textContent }) => textContent)).toStrictEqual([
      "Confirm: Statement statements.",
      "Confirm: Statement assets_in_service.",
      "Confirm: Statement outside_systems.",
      "Confirm: Statement promise_payments.",
      `Confirm: ${NO_CARDS}`,
      expect.any(String),
    ]);
    fireEvent.click(view.getByRole("link", { name: /Statement statements/u }));
    const box = view.getByRole("checkbox", { name: "Statement statements." });
    expect(document.activeElement).toBe(box);
    expect(box.getAttribute("aria-invalid")).toBe("true");
    expect(sent).not.toHaveBeenCalled();
  });

  it("sends exactly what the person saw and confirmed, then says it closed", async () => {
    const view = await filled();
    answers.periods = storedNow;
    submit(view);
    await waitFor(() => {
      expect(view.queryByRole("form")).toBeNull();
    });
    expect(sent.mock.calls.map(([body]) => body)).toStrictEqual([
      {
        legalEntityId: ENTITY,
        periodStart: START,
        expectedRevision: 1,
        viewSha256: "a".repeat(64),
        confirmed: [...CLOSE_STATEMENTS, "cards"],
        cards: [],
        cardsText: NO_CARDS,
        exceptions: [],
        reason: "All agrees.",
        commandId: z.uuid().parse(sent.mock.calls[0]?.[0].commandId),
      },
    ]);
    expect(view.getByText("The month was closed for good")).toBeTruthy();
    expect(document.activeElement?.textContent).toBe("Periods");
  });

  it("offers the cards of last month again, and never the confirmation", async () => {
    answers.close = closeOf({ cardsLastMonth: [CARD] });
    const view = await open();
    await formOf(view);

    const isTicked = (name: string | RegExp) =>
      view.getByRole("checkbox", { name }).getAttribute("aria-checked");

    const one =
      "What we owe on organization cards is $800.00 in these books (2100 Visa). It agrees with the card statement, with later charges added.";

    const both =
      "What we owe on organization cards is $800.05 in these books (2100 Visa, 2300 Other debts). It agrees with the card statement, with later charges added.";

    expect(isTicked(/^2100 Visa/u)).toBe("true");
    expect(isTicked(/^2300/u)).toBe("false");
    expect(isTicked(one)).toBe("false");
    tick(view, one);
    expect(isTicked(one)).toBe("true");
    tick(view, /^2300/u);
    expect(isTicked(both)).toBe("false");
  });

  it("shows the new list and asks again when something changed since", async () => {
    const view = await filled();
    answers.write = json(
      { code: "stale", error: CLOSE_CHANGED },
      { status: 409 },
    );
    answers.close = closeOf({ viewSha256: "b".repeat(64) });
    submit(view);
    await view.findByText(CLOSE_CHANGED);
    await waitFor(() => {
      expect(view.queryAllByRole("checkbox", { checked: true })).toHaveLength(
        0,
      );
    });
    expect(view.getByLabelText(REASON)).toHaveProperty("value", "All agrees.");
    expect(document.activeElement).not.toBe(document.body);
  });

  it("shows what came in between instead of the form", async () => {
    const view = await filled();
    answers.write = json(
      { code: "stale", error: CLOSE_CHANGED },
      { status: 409 },
    );
    answers.close = closeOf({
      viewSha256: "b".repeat(64),
      findings: findings({ ...gifts, found: 1, amountCents: 10_000 }),
    });
    submit(view);
    await view.findByText(/^1 gift from this month or earlier isn’t/u);
    expect(view.getByText(CLOSE_CHANGED)).toBeTruthy();
    expect(view.queryByRole("form")).toBeNull();
    await waitFor(() => {
      expect(document.activeElement?.textContent).toBe(
        "Close January 2026 for good",
      );
    });
  });

  it("closes the form when somebody else changed the month", async () => {
    const view = await filled();
    answers.write = json(
      { code: "stale", error: CLOSE_CHANGED },
      { status: 409 },
    );
    answers.periods = periodsOf(2, hardClosed({}));
    submit(view);
    await view.findByText("The month wasn’t closed for good");
    expect(view.queryByRole("form")).toBeNull();
    expect(document.activeElement?.textContent).toBe("Periods");
  });

  it("repeats a lost request with the same number, and stops when it was stored", async () => {
    const view = await filled();
    answers.write = lost;
    submit(view);
    await view.findByText("The close isn’t confirmed");
    answers.write = applied;
    answers.periods = storedNow;
    submit(view);
    await view.findByText("The month was closed for good");
    const [first, second] = sent.mock.calls.map(([body]) => body.commandId);
    expect(second).toBe(first);
    expect(view.queryByText(PERIODS_CHANGED)).toBeNull();
  });

  it.each([
    ["the list says that it is closed", [closed]],
    ["nothing else on the list changed", []],
  ])(
    "says that the month was closed when only the answer got lost and %s",
    async (_, stillOpen) => {
      const view = await filled();
      answers.write = lost;
      answers.periods = storedNow;
      answers.close = closeOf({
        viewSha256: "b".repeat(64),
        findings: findings(...stillOpen),
      });
      submit(view);
      await view.findByText("The month was closed for good");
      expect(view.queryByText(CHANGED)).toBeNull();
      expect(view.queryByText("The close isn’t confirmed")).toBeNull();
      expect(view.queryByRole("form")).toBeNull();
      expect(document.activeElement?.textContent).toBe("Periods");
      expect(sent).toHaveBeenCalledOnce();
    },
  );

  it("tells the person who prepared the close that somebody else closes it", async () => {
    answers.close = closeOf({ needsSomeoneElse: true });
    const view = await open();
    await view.findByText(CLOSE_NEEDS_SOMEONE_ELSE);
    expect(view.queryByRole("form")).toBeNull();
  });

  it("says that the last month closes the year, and what the board set aside beyond what is there", async () => {
    answers.close = closeOf({
      closesYear: true,
      findings: findings({
        ...clear("designations"),
        found: 1,
        amountCents: 250_000,
      }),
    });
    const view = await open();
    await formOf(view);
    expect(view.getByText(/closes the year\. You don’t need/u)).toBeTruthy();
    expect(
      view.getByText(/^The board set aside \$2,500\.00 more than you hold/u),
    ).toBeTruthy();
  });

  it("lets a failed read be tried again, and goes back to the months", async () => {
    answers.close = lost;
    const view = await open();
    await view.findByText("What this month still needs couldn’t load");
    answers.close = closeOf();
    fireEvent.click(view.getByRole("button", { name: "Try again" }));
    await formOf(view);
    fireEvent.click(view.getByRole("button", { name: "Cancel" }));
    expect(document.activeElement?.textContent).toBe("Periods");
    expect(view.getByRole("button", { name: OPEN })).toBeTruthy();
  });
});

describe("AL-3702: bank accounts in the close of a month", () => {
  const WHY_CHECKING = "Why do you accept 1000 Checking as it is?";

  const WHY_SAVINGS = "Why do you accept 1010 Savings as it is?";

  const write = (view: View, label: string, value: string) =>
    fireEvent.change(view.getByLabelText(label), { target: { value } });

  const todoOf = (view: View) =>
    view.getByRole("list", { name: "Still to do" }).textContent;

  it("says for each account how far it is right and what is off", async () => {
    answers.close = closeOf(
      banks([
        checking,
        savings,
        { ...pettyCash, mayAccept: false },
        { ...checking, accountId: CARD, name: "Fine", status: "reconciled" },
      ]),
    );
    const view = await open();
    await view.findByText(/^1 point is left/u);
    const todo = todoOf(view);
    expect(todo).toContain(
      "1000 Checking: Reconciled to December 31, 2025. Off by $0.01.",
    );
    expect(todo).toContain(
      "1010 Savings: Its bank evidence changed after it was reconciled. Bank rows that replaced others are unmatched until the statement is finished again. Nobody knows yet how far it is off.",
    );
    expect(todo).toContain(
      "1020 Petty cash: No bank account in Asym belongs to it, so no statement proves its $50.00. That is the balance of each fund, added up without minus signs.",
    );
    expect(todo).not.toContain("Fine");
    expect(todo).not.toMatch(/undefined|_|\bnull\b/u);
    expect(view.queryByRole("form")).toBeNull();
  });

  it("shows the bank rows covered by the acceptance before asking why", async () => {
    answers.close = closeOf(
      banks([
        { ...checking, changes: [row("unmatched", "2026-01-06", -1, null)] },
        {
          ...savings,
          changes: [
            row("gone", "2026-01-07", -50, "Bank fee"),
            row("added", "2026-01-08", 50, "Refund"),
          ],
        },
      ]),
    );
    const view = await filled();
    const todo = todoOf(view);

    expect(todo).toContain("Unmatched, January 6, 2026, -$0.01");
    expect(todo).toContain("Removed, January 7, 2026, -$0.50, Bank fee");
    expect(todo).toContain("Added, January 8, 2026, $0.50, Refund");
    expect(todo).not.toMatch(/undefined|\bnull\b/u);
    expect(view.getByLabelText(WHY_SAVINGS)).toBeTruthy();
  });

  describe("what a month was closed with", () => {
    const old: CloseUnexplained = {
      why: "exception",
      bankAccount: "Old checking",
      link: "linked",
      month: "2025-02-01",
      amountCents: 7501,
    };

    const todoWith = async (...accounts: CloseBankAccount[]) => {
      answers.close = closeOf(
        banks(
          accounts.map((account) => ({ ...account, mayAccept: false })),
          { closesYear: true, yearEndExceptionCents: 5000 },
          "bank_accounts_at_year_end",
        ),
      );
      const view = await open();
      await view.findByText(/^1 point is left/u);
      const todo = todoOf(view);
      expect(todo).not.toMatch(/undefined|_|\bnull\b/u);

      return todo;
    };

    it("says which bank account it was, how much, and both ways out", async () => {
      const todo = await todoWith({ ...checking, unexplained: [old] });
      expect(todo).toContain(
        "1000 Checking: Reconciled to December 31, 2025. Off by $0.01. February 2025 was closed with $75.01 unexplained at “Old checking”, and since then nobody finished a statement of it that reaches February 28, 2025. Finish one, or correct what is wrong, reopen February 2025 and close it without this exception.",
      );
      expect(todo).toContain(
        "For each bank account the larger amount counts: what is off now, or what an earlier month was closed with.",
      );
    });

    it.each([
      { link: "replaced", to: "to an account of its own" },
      { link: "unlinked", to: "to an account again" },
    ] as const)(
      "says to link the bank account first when it is $link",
      async ({ link, to }) => {
        await expect(
          todoWith({
            ...pettyCash,
            status: "not_explained",
            differenceCents: 0,
            unexplained: [
              { ...old, link, month: "2025-10-01" },
              {
                why: "unlinked",
                bankAccount: "Tried once",
                link,
                month: null,
                amountCents: null,
              },
            ],
          }),
        ).resolves.toContain(
          `1020 Petty cash: October 2025 was closed with $75.01 unexplained at “Old checking”, and since then nobody finished a statement of it that reaches October 31, 2025. Link it ${to} under “Bank reconciliation” and finish one, or correct what is wrong, reopen October 2025 and close it without this exception. The bank account “Tried once” belongs to no account any more, but Asym still has bank rows or a statement balance of it, so nobody knows how far it is off. Link it ${to} under “Bank reconciliation” and finish its statement, or withdraw its statement file under “Bank” if it doesn’t belong here.`,
        );
      },
    );

    it("says that nobody knew the amount, and when it was cash", async () => {
      await expect(
        todoWith({
          ...checking,
          unexplained: [
            {
              ...old,
              bankAccount: null,
              month: "2024-02-01",
              amountCents: null,
            },
          ],
        }),
      ).resolves.toContain(
        "February 2024 was closed with an unknown amount here when no bank account belonged to it, and since then nobody finished a statement of this account that reaches February 29, 2024. Finish one, or correct what is wrong, reopen February 2024 and close it without this exception.",
      );
    });
  });

  const BEFORE_THE_BOOKS =
    "$100.00 of that is from before your books began: the bank hasn’t shown it yet, or your books don’t have it.";

  const TAKEN_BACK =
    "An entry that the bank had confirmed was taken back: $25.00. Match the reversal with the entry that replaces it, or enter what this money was.";

  it.each([
    { open: 10_000, taken: 0, off: "$100.00", words: BEFORE_THE_BOOKS },
    { open: 2500, taken: 2500, off: "$25.00", words: TAKEN_BACK },
    {
      open: 12_500,
      taken: 2500,
      off: "$125.00",
      words: `${BEFORE_THE_BOOKS} ${TAKEN_BACK}`,
    },
  ])(
    "says what $off of open items is",
    async ({ open: openItemsCents, taken: takenBackCents, off, words }) => {
      answers.close = closeOf(
        banks([
          {
            ...checking,
            status: "items_open",
            differenceCents: openItemsCents,
            openItemsCents,
            takenBackCents,
          },
        ]),
      );
      const view = await formOf(await open());
      expect(view.textContent).toContain(
        `Reconciled to December 31, 2025. Off by ${off}. ${words}What you confirm`,
      );
    },
  );

  it("asks for a reason for each account that isn’t reconciled, and sends them", async () => {
    answers.close = closeOf(banks([checking, savings]));
    const view = await filled();
    submit(view);
    await view.findByRole("link", {
      name: "Say why you accept 1000 Checking as it is.",
    });
    expect(sent).not.toHaveBeenCalled();
    write(view, WHY_CHECKING, " The bank owes us a cent. ");
    write(view, WHY_SAVINGS, "They only changed the wording.");
    submit(view);
    await waitFor(() => {
      expect(sent).toHaveBeenCalledOnce();
    });
    expect(sent.mock.calls[0]?.[0].exceptions).toStrictEqual([
      { accountId: CHECKING, reason: "The bank owes us a cent." },
      { accountId: SAVINGS, reason: "They only changed the wording." },
    ]);
  });

  it("keeps the reasons when the list changed since", async () => {
    answers.close = closeOf(banks([checking]));
    const view = await filled();
    write(view, WHY_CHECKING, "The bank owes us a cent.");
    answers.write = json(
      { code: "stale", error: CLOSE_CHANGED },
      { status: 409 },
    );
    answers.close = closeOf(
      banks([checking, savings], { viewSha256: "b".repeat(64) }),
    );
    submit(view);
    await view.findByLabelText(WHY_SAVINGS);
    expect(view.getByLabelText(WHY_CHECKING)).toHaveProperty(
      "value",
      "The bank owes us a cent.",
    );
  });

  it("never sends a reason for bank rows that arrived after it was written, until the person checked them", async () => {
    answers.close = closeOf(banks([savings]));
    const view = await filled();
    write(view, WHY_SAVINGS, "They only changed the wording.");
    expect(view.queryByText(CHANGED)).toBeNull();
    expect(view.queryByRole("checkbox", { name: AGAIN })).toBeNull();

    answers.close = closeOf(
      banks(
        [
          {
            ...savings,
            changes: [row("added", "2026-01-08", 5000, "New deposit")],
          },
        ],
        { viewSha256: "b".repeat(64) },
      ),
    );
    await reload();
    await view.findByText(CHANGED);
    expect(todoOf(view)).toContain("New deposit");
    expect(view.getByLabelText(WHY_SAVINGS)).toHaveProperty(
      "value",
      "They only changed the wording.",
    );

    for (const code of CLOSE_STATEMENTS) {
      tick(view, `Statement ${code}.`);
    }

    tick(view, NO_CARDS);
    submit(view);
    await view.findByRole("link", { name: `Confirm: ${AGAIN}` });
    expect(sent).not.toHaveBeenCalled();
    tick(view, AGAIN);
    submit(view);
    await waitFor(() => {
      expect(sent).toHaveBeenCalledOnce();
    });
    expect(sent.mock.calls[0]?.[0]).toMatchObject({
      viewSha256: "b".repeat(64),
      confirmed: [...CLOSE_STATEMENTS, "cards"],
    });
  });

  it("remembers that the list changed while the form was away", async () => {
    answers.close = closeOf(banks([savings]));
    const view = await filled();
    write(view, WHY_SAVINGS, "They only changed the wording.");
    answers.close = closeOf({
      viewSha256: "b".repeat(64),
      findings: findings({ ...gifts, found: 1, amountCents: 10_000 }),
    });
    await reload();
    await waitFor(() => {
      expect(view.queryByRole("form")).toBeNull();
    });
    answers.close = closeOf(banks([savings], { viewSha256: "c".repeat(64) }));
    await reload();
    await formOf(view);
    expect(view.getByText(CHANGED)).toBeTruthy();
    expect(view.getByRole("checkbox", { name: AGAIN })).toBeTruthy();
  });

  it("asks nothing more when the list changed before the form was there", async () => {
    answers.close = closeOf({
      findings: findings({ ...gifts, found: 1, amountCents: 10_000 }),
    });
    const view = await open();
    await view.findByText(/^1 gift from this month or earlier isn’t/u);
    answers.close = closeOf({ viewSha256: "b".repeat(64) });
    await reload();
    await formOf(view);
    expect(view.queryByText(CHANGED)).toBeNull();
    expect(view.queryByRole("checkbox", { name: AGAIN })).toBeNull();
  });

  it("asks for no reason while something else is open", async () => {
    const { findings: open_, ...rest } = banks([checking]);
    answers.close = closeOf({
      ...rest,
      findings: [
        gifts,
        ...(open_ ?? []).filter(({ code }) => code !== "gifts"),
      ],
    });
    const view = await open();
    await view.findByText(/^2 points are left/u);
    expect(view.queryByRole("form")).toBeNull();
    expect(
      view.getByText(
        "Reconcile it first if you can. Otherwise, once nothing else is left to do, you can accept it as it is, with a reason.",
      ),
    ).toBeTruthy();
  });

  it("tells a person who may not accept it who may", async () => {
    answers.close = closeOf(banks([checking], { mayAcceptExceptions: false }));
    const view = await open();
    await view.findByText(EXCEPTION_NEEDS_AUTHORITY);
    expect(view.queryByRole("form")).toBeNull();
  });

  it("names the amount of the accounting policy at the end of the year, and offers a reason only within it", async () => {
    const atYearEnd = (mayAccept: boolean) =>
      closeOf(
        banks(
          [{ ...checking, mayAccept }],
          { closesYear: true, yearEndExceptionCents: 100 },
          "bank_accounts_at_year_end",
        ),
      );

    answers.close = atYearEnd(false);
    const view = await open();
    await view.findByText(
      "Your accounting rules allow a difference of up to $1.00 for all bank accounts together at the end of a fiscal year, and only when every difference is known.",
    );
    expect(view.queryByRole("form")).toBeNull();
    cleanup();
    client.clear();
    answers.close = atYearEnd(true);
    const within_ = await open();
    await formOf(within_);
    expect(within_.getByLabelText(WHY_CHECKING)).toBeTruthy();
  });

  it("asks who counted petty cash, and when, and sends the sentence", async () => {
    const why = "Why do you accept 1020 Petty cash as it is?";
    answers.close = closeOf(banks([pettyCash]));
    const view = await filled();
    expect(
      view.getByText(
        "First reconcile what has a bank statement, if you can. Or accept it as it is: say why below, and close the month.",
      ),
    ).toBeTruthy();

    const describedBy = view
      .getByLabelText(why)
      .getAttribute("aria-describedby");

    expect(
      document.querySelector(`[id="${describedBy?.split(" ")[0]}"]`)
        ?.textContent,
    ).toBe(
      "No bank account in Asym belongs to it, so no statement proves its $50.00. That is the balance of each fund, added up without minus signs. If it is cash, say when it was counted and how much there was, for example: “Counted on September 30: 50.00.”",
    );
    write(view, why, "Counted on January 31: 50.00.");
    submit(view);
    await waitFor(() => {
      expect(sent).toHaveBeenCalledOnce();
    });
    expect(sent.mock.calls[0]?.[0].exceptions).toStrictEqual([
      { accountId: OTHER, reason: "Counted on January 31: 50.00." },
    ]);
  });

  it("says at the end of the year that petty cash counts with its whole balance", async () => {
    answers.close = closeOf(
      banks(
        [pettyCash],
        { closesYear: true, yearEndExceptionCents: 5000 },
        "bank_accounts_at_year_end",
      ),
    );
    const view = await open();
    await formOf(view);
    expect(
      view.getByText(
        "Your accounting rules allow a difference of up to $50.00 for all bank accounts together at the end of a fiscal year, and only when every difference is known. An account that no bank account in Asym belongs to counts with all of its balance.",
      ),
    ).toBeTruthy();
  });

  it("says what closes the year when the accounting rules allow no difference", async () => {
    answers.close = closeOf(
      banks(
        [{ ...pettyCash, mayAccept: false }],
        { closesYear: true, yearEndExceptionCents: null },
        "bank_accounts_at_year_end",
      ),
    );
    const view = await open();
    await view.findByText(
      "Your accounting rules allow no difference at the end of a fiscal year, so every cent has to be explained first. An account that no bank account in Asym belongs to counts with all of its balance.",
    );
    expect(view.queryByRole("form")).toBeNull();
  });
});
