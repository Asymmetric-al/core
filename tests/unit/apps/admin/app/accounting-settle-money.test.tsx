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

import { Releases } from "../../../../../apps/admin/app/(app)/accounting/releases";
import { MoneyToDecide } from "../../../../../apps/admin/app/(app)/accounting/settle-money";
import { StartedBooks } from "../../../../../apps/admin/app/(app)/accounting/started-books";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import type {
  Account,
  AccountingChart,
} from "../../../../../packages/api/src/admin/accounting/chart-answer";
import { ENTRY_REFUSED } from "../../../../../packages/api/src/admin/accounting/entries-answer";
import type { AccountingEntries } from "../../../../../packages/api/src/admin/accounting/entries-answer";
import type {
  RecordedLine,
  ReleaseDetail,
  ReleaseSummary,
} from "../../../../../packages/api/src/admin/accounting/releases-answer";
import {
  MONEY_CHANGED,
  MONEY_REFUSALS,
  askedMoneySchema,
} from "../../../../../packages/api/src/admin/accounting/settle-money-answer";
import type {
  MoneyPreview,
  MoneyToDecide as Waiting,
  MoneyToSettle,
  SettledMoney,
} from "../../../../../packages/api/src/admin/accounting/settle-money-answer";
import { CHECKED_BOOKS, HELD_BOOKS } from "./accounting-book-check-fixture";
import { ENTITY, NO_BOOKS } from "./accounting-chart-fixture";

configure({ asyncUtilTimeout: 10_000 });

const ACCOUNTING = "/api/admin/accounting";

const ROUTE = `${ACCOUNTING}/settle-money`;

const SHA = "a".repeat(64);

const MONEY = "11111111-1111-4111-8111-000000000001";

const OTHER_MONEY = "11111111-1111-4111-8111-000000000002";

const WATER = "eeeeeeee-0000-4000-8000-000000000000";

const GENERAL = "eeeeeeee-0000-4000-8000-000000000001";

const MARIA = "eeeeeeee-0000-4000-8000-000000000002";

const HOW = "How do you know what it was?";

const LETTER = "The provider’s letter says what it was.";

const WAITS = "Waiting for your decision";

const CODES = /[a-z]_[a-z]|undefined|null/u;

const account = (
  place: number,
  accountRole: Account["accountRole"],
  number: string,
  name: string,
  retiredAt: string | null = null,
): Account => ({
  accountId: `bbbbbbbb-0000-4000-8000-00000000000${place}`,
  accountRole,
  number,
  name,
  revision: 1,
  retiredAt,
  kindIsFixed: false,
  fixedByBankAccount: null,
});

const LOSSES = account(1, "expense", "5100", "Losses");

const OFFICE = account(2, "expense", "5200", "Office");

const OLD = account(3, "expense", "5300", "Old costs", "2026-01-31T00:00:00Z");

const OWED = account(4, "other_asset", "1300", "Owed to us");

const BANK = account(5, "bank", "1000", "Main bank");

const chart: AccountingChart = {
  ...NO_BOOKS,
  state: "native",
  today: "2026-04-10",
  accounts: [LOSSES, OFFICE, OLD, OWED, BANK],
  funds: [
    {
      fundId: WATER,
      name: "Clean water",
      restrictionClass: "purpose_restricted",
      isActive: true,
      holdsAddedFees: false,
    },
    {
      fundId: GENERAL,
      name: "General",
      restrictionClass: "unrestricted",
      isActive: false,
      holdsAddedFees: false,
    },
  ],
  policy: { confirmed: true, notDecided: [] },
};

const EXCESS: Waiting = {
  moneyId: MONEY,
  kind: "excess",
  amount: -4000,
  class: null,
  category: null,
  contributionId: "gift-one",
  happenedOn: "2026-03-14",
  recordedOn: "2026-03-15",
  roles: ["expense", "other_asset"],
  funds: null,
  fundIsFixed: false,
  confirm: false,
  reason: null,
  inTheWay: null,
  belongsTo: null,
};

const SETTLED: SettledMoney = {
  moneyId: OTHER_MONEY,
  event: "money_settled",
  kind: "movement",
  amount: -1500,
  class: null,
  contributionId: null,
  happenedOn: "2026-03-02",
  entryId: "entry-one",
  entryDate: "2026-03-02",
  reason: "A fee for a chargeback report.",
  account: { accountRole: "expense", number: "5200", name: "Office" },
  state: "stands",
};

const NONE = { count: 0, rows: [] };

const all = <Row,>(...rows: Row[]) => ({ count: rows.length, rows });

const waitingFor = (...rows: Waiting[]): MoneyToSettle["decide"] => ({
  ...all(...rows),
  waiting: rows.reduce((sum, { reason }) => sum + (reason ? 1 : 0), 0),
});

const settledAs = (...rows: SettledMoney[]): MoneyToSettle["settled"] => ({
  ...all(...rows),
  toTakeBack: rows.reduce(
    (sum, { state }) =>
      sum + (["gift_found", "cost_found", "changed"].includes(state) ? 1 : 0),
    0,
  ),
});

const NOTHING: MoneyToSettle = {
  legalEntityId: ENTITY,
  canSettle: true,
  decide: { ...NONE, waiting: 0 },
  open: NONE,
  settled: { ...NONE, toTakeBack: 0 },
  heldBack: [],
};

const lineOf = (
  side: "debit" | "credit",
  accountRole: RecordedLine["accountRole"],
  { accountId, number, name }: Pick<Account, "accountId" | "number" | "name">,
): RecordedLine => ({
  side,
  accountRole,
  account: { accountId, number, name },
  fundId: WATER,
  fundName: "Clean water",
  donorRestriction: null,
  purpose: null,
  amount: 4000,
  gifts: [],
});

const RECORDED = [
  lineOf("debit", "expense", LOSSES),
  lineOf("credit", "processor_clearing", {
    accountId: "clearing",
    number: "1100",
    name: "Clearing",
  }),
];

const READY: MoneyPreview["decision"] = {
  state: "ready",
  reason: null,
  treatment: "own_date",
  treatments: ["own_date"],
  firstOpenMonth: null,
};

const PREVIEW: MoneyPreview = {
  legalEntityId: ENTITY,
  refusals: [],
  blocks: [],
  money: {
    moneyId: MONEY,
    event: "money_settled",
    kind: "excess",
    amount: -4000,
    class: null,
    happenedOn: "2026-03-14",
    accountingDate: "2026-03-14",
    payoutCounted: false,
  },
  recorded: RECORDED,
  decision: READY,
  previewSha256: SHA,
};

const refusing = (
  ...refusals: Partial<MoneyPreview["refusals"][number]>[]
): Partial<MoneyPreview> => ({
  refusals: refusals.map((refusal) => ({
    reason: "release_first",
    fundId: null,
    until: null,
    inTheWay: null,
    ...refusal,
  })),
  recorded: [],
  previewSha256: null,
});

const ENTRIES: AccountingEntries = {
  legalEntityId: ENTITY,
  state: "native",
  today: "2026-04-10",
  activityLocation: "where_the_work_was_done",
  rolesByHand: [],
  entries: [],
  more: false,
};

const RELEASE: ReleaseSummary = {
  id: "release-four",
  sequence: 4,
  holds: "money",
  refundTotals: null,
  costTotals: null,
  payoutTotals: null,
  periodStart: "2026-03-01",
  currency: "usd",
  giftCount: 1,
  amount: 4000,
  reason: LETTER,
  releasedAt: "2026-04-10T10:00:00Z",
  releasedByName: "Ada Finance",
  reviewSha256: SHA,
};

const DETAIL: ReleaseDetail = {
  ...RELEASE,
  legalEntityId: ENTITY,
  policyVersion: 2,
  mappingVersion: null,
  evidenceSha256: "b".repeat(64),
  gifts: [],
  refunds: [],
  costs: [],
  payouts: [],
  money: [
    {
      moneyId: MONEY,
      kind: "excess",
      class: null,
      amount: 4000,
      event: "money_taken_back",
      entryId: "entry-two",
      settledEntryId: "entry-one",
      dates: {
        happenedOn: "2026-03-14",
        recordedOn: "2026-04-10",
        accountingDate: "2026-04-01",
        treatment: "first_open_month",
      },
    },
  ],
  shortfalls: [],
  recorded: RECORDED,
};

type Answer = () => Promise<Response>;

const json =
  (...answer: Parameters<typeof Response.json>): Answer =>
  () =>
    Promise.resolve(Response.json(...answer));

const listed = (extra: Partial<MoneyToSettle> = {}) =>
  json({ state: "found", found: { ...NOTHING, ...extra } });

const checked = (extra: Partial<MoneyPreview> = {}) =>
  json({ state: "found", preview: { ...PREVIEW, ...extra } });

const lost: Answer = () => Promise.reject(new TypeError("Failed to fetch"));

const applied = json({
  outcome: "applied",
  legalEntityId: ENTITY,
  releaseId: "release-four",
  sequence: 4,
});

const answers = {
  bookCheck: json({ state: "found", check: CHECKED_BOOKS }),
  list: listed({ decide: waitingFor(EXCESS) }),
  check: checked(),
  post: applied,
};

const FIRST = { ...answers };

const sentSchema = z.strictObject({
  legalEntityId: z.string(),
  money: askedMoneySchema,
  previewSha256: z.string().optional(),
  reason: z.string().optional(),
  commandId: z.uuid().optional(),
});

type Sent = z.infer<typeof sentSchema>;

const asked = vi.fn<(body: Sent) => void>();

const sent = vi.fn<(body: Sent) => void>();

let client: QueryClient;

const bodyOf = (init: RequestInit) =>
  sentSchema.parse(JSON.parse(z.string().parse(init.body)));

beforeEach(() => {
  Object.assign(answers, FIRST);
  asked.mockReset();
  sent.mockReset();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.stubGlobal("fetch", (address: string, init?: RequestInit) => {
    if (address === `${ROUTE}/preview` && init) {
      asked(bodyOf(init));

      return answers.check();
    }

    if (address === ROUTE && init?.method === "POST") {
      sent(bodyOf(init));

      return answers.post();
    }

    if (address === `${ROUTE}?legalEntityId=${ENTITY}`) {
      return answers.list();
    }

    if (address === `${ACCOUNTING}/chart`) {
      return json({ state: "found", chart })();
    }

    if (address === `${ACCOUNTING}/book-check`) {
      return answers.bookCheck();
    }

    if (address.startsWith(`${ACCOUNTING}/entries`)) {
      return json({ state: "found", entries: ENTRIES })();
    }

    if (address.startsWith(`${ACCOUNTING}/releases/release?`)) {
      return json({ state: "found", release: DETAIL })();
    }

    if (address.startsWith(`${ACCOUNTING}/releases/review`)) {
      return json({ state: "nothing_posted", openingDate: "2026-01-01" })();
    }

    return address.startsWith(`${ACCOUNTING}/releases?`)
      ? json({
          state: "found",
          list: {
            legalEntityId: ENTITY,
            releases: [RELEASE],
            nextBefore: null,
          },
        })()
      : json({ code: "unavailable", error: "Not here." }, { status: 503 })();
  });
});

afterEach(() => {
  cleanup();
  client.clear();
  vi.unstubAllGlobals();
});

const mount = (canManage = true) =>
  render(
    <QueryClientProvider client={client}>
      <MoneyToDecide chart={chart} canManage={canManage} />
    </QueryClientProvider>,
  );

type View = ReturnType<typeof mount>;

const says = (view: View) => view.container.textContent;

const click = (view: View, name: string | RegExp) =>
  fireEvent.click(view.getByRole("button", { name }));

const write = (view: View, label: string, value: string) =>
  fireEvent.change(view.getByLabelText(label), { target: { value } });

const optionsOf = async (view: View, label: string) => {
  await act(async () => {
    fireEvent.click(view.getByRole("combobox", { name: label }));
  });
  await view.findAllByRole("option");

  return view.getAllByRole("option").map(({ textContent }) => textContent);
};

async function choose(view: View, label: string, name: string | RegExp) {
  await act(async () => {
    fireEvent.click(view.getByRole("combobox", { name: label }));
  });
  const option = await view.findByRole("option", { name });
  await act(async () => {
    fireEvent.pointerDown(option);
    fireEvent.click(option);
  });
}

const shown = async () => {
  const view = mount();
  await view.findByRole("heading", { name: WAITS });

  return view;
};

const itemsOf = (view: View, name = WAITS) =>
  within(view.getByRole("list", { name })).getAllByRole("listitem");

const deciding = async () => {
  const view = await shown();
  click(view, /^Decide/u);
  await view.findByRole("form", { name: /^What was this money\?/u });

  return view;
};

const asACost = async (view: View) => {
  await choose(view, "What was it?", "A cost of your organization");
  await choose(view, "Account", "5100 Losses");
};

const explainCost = async (view: View) => {
  await asACost(view);
  await choose(view, "Fund", "Clean water");
  await choose(view, "What was it for?", /^Management/u);
  await choose(view, "Where was the activity?", /^United States/u);
  write(view, HOW, LETTER);

  return view;
};

const written = async () => await explainCost(await deciding());

const seen = async (view: View, name = "Check this decision") => {
  await view.findByRole("heading", { name });

  return view;
};

const checkedDecision = async () => {
  const view = await written();
  click(view, "Check it");

  return await seen(view);
};

const COST = {
  moneyId: MONEY,
  treatment: null,
  role: "expense",
  accountId: LOSSES.accountId,
  fundId: WATER,
  expenseFunction: "management",
  activityRegion: "united_states",
} as const;

describe("AL-3702: money at the payment processor that no gift explains", () => {
  it("shows nothing when there is none", async () => {
    answers.list = listed();
    const view = mount();
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(client.getQueryCache().getAll()).not.toHaveLength(0);
    expect(says(view)).toBe("");
  });

  it("stands at the end of “Refunds and disputes”", async () => {
    const view = render(
      <QueryClientProvider client={client}>
        <StartedBooks canManage canDecide />
      </QueryClientProvider>,
    );

    const heading = await view.findByRole("heading", { name: WAITS });

    expect(
      heading
        .closest("section")
        ?.parentElement?.closest("section")
        ?.querySelector("h2")?.textContent,
    ).toBe("Refunds and disputes");
  });

  it("says what each one is, when it happened and where its gift is, and names nobody", async () => {
    const view = await shown();
    const [item] = itemsOf(view);
    expect(item?.textContent).toContain(
      "Part of a dispute that was above its gift: $40.00",
    );
    expect(item?.textContent).toContain(
      "It happened March 14, 2026. Asym recorded it March 15, 2026.",
    );
    expect(
      within(item ?? view.container)
        .getByRole("link", { name: "Open the gift in Contributions" })
        .getAttribute("href"),
    ).toMatch(/\/contributions\/gift-one$/u);
  });

  it("has its own true words for each kind of money", async () => {
    const kinds: Partial<Waiting>[] = [
      {},
      { amount: 4000, roles: ["other_asset", "other_income"] },
      { kind: "refund" },
      { kind: "refund", amount: 4000, confirm: true, roles: [] },
      { kind: "loss" },
      { kind: "loss", amount: 4000, confirm: true, roles: [] },
      { kind: "unposted", class: "refund" },
      {
        kind: "unposted",
        class: "refund",
        amount: 4000,
        confirm: true,
        roles: [],
      },
      { kind: "unposted" },
      { kind: "unposted", amount: 4000, confirm: true, roles: [] },
      { kind: "movement" },
      { kind: "movement", amount: 4000 },
      { kind: "movement", class: "charge", amount: 4000 },
      { kind: "movement", class: "charge_failure" },
      { kind: "movement", class: "refund" },
      { kind: "movement", class: "refund_failure", amount: 4000 },
      { kind: "movement", class: "dispute" },
      { kind: "movement", class: "dispute_reversal", amount: 4000 },
      { kind: "movement", class: "topup", amount: 4000 },
      { kind: "movement", class: "topup_reversal" },
    ];

    answers.list = listed({
      decide: waitingFor(
        ...kinds.map((extra, place) => ({
          ...EXCESS,
          moneyId: `money-${place}`,
          ...extra,
        })),
      ),
    });
    const items = itemsOf(await shown()).map(({ textContent }) => textContent);
    const names = items.map((words) => words.split(": $40.00")[0]);
    expect(new Set(names).size).toBe(kinds.length);

    for (const words of items) {
      expect(words).not.toMatch(CODES);
    }
  });

  it.each([
    [{ kind: "movement", class: "charge", amount: 4000 }, true],
    [{ kind: "movement", class: null, amount: 4000 }, true],
    [{ kind: "movement", class: null, amount: -4000 }, false],
    [{ kind: "movement", class: "topup", amount: 4000 }, false],
    [{ kind: "movement", class: "refund", amount: -4000 }, false],
  ] as const)(
    "says that a gift belongs in Contributions: %o %s",
    async (extra, told) => {
      answers.list = listed({ decide: waitingFor({ ...EXCESS, ...extra }) });
      expect(
        says(await shown()).includes(
          "If this is a gift, it belongs in Contributions, not here.",
        ),
      ).toBe(told);
    },
  );

  it("says what the provider calls a kind that Asym doesn't know", async () => {
    answers.list = listed({
      decide: waitingFor({
        ...EXCESS,
        kind: "movement",
        category: "other_adjustment",
        contributionId: null,
      }),
    });
    const view = await shown();
    expect(says(view)).toContain(
      "Your payment processor calls it “other adjustment”.",
    );
    expect(view.queryByRole("link")).toBeNull();
  });

  it.each([
    [
      { class: "refund", contributionId: null },
      "Refund of a payment taken outside Asym: $40.00",
    ],
    [
      { class: "refund" },
      "Refund of a payment that never became a gift: $40.00",
    ],
    [
      {
        class: "dispute_reversal",
        amount: 4000,
        belongsTo: {
          entryId: "entry-one",
          entryDate: "2026-03-02",
          amount: -5000,
        },
      },
      "Won dispute of a payment: $40.00",
    ],
    [
      { class: "refund", amount: 4000, confirm: true, contributionId: null },
      "Moved back: Refund of a payment taken outside Asym: $40.00",
    ],
    [
      { class: "refund_failure", confirm: true, contributionId: null },
      "Moved back: Failed refund of a payment taken outside Asym: $40.00",
    ],
  ] as const)(
    "says which payment a movement was of: %o",
    async (extra, name) => {
      answers.list = listed({
        decide: waitingFor({ ...EXCESS, kind: "movement", ...extra }),
      });
      const [item] = itemsOf(await shown());
      expect(item?.querySelector("p")?.textContent).toBe(name);
    },
  );

  it.each([
    [
      -4000,
      "Nobody had posted this payment when your books opened. Your opening balances still have it, but its money has gone back since.",
    ],
    [
      4000,
      "Nobody had posted this payment when your books opened. Your opening balances show that the payment processor owed you this money. It has now paid you back.",
    ],
  ])(
    "says how the opening balances differ from a payment nobody had posted: %d",
    async (amount, words) => {
      answers.list = listed({
        decide: waitingFor({ ...EXCESS, kind: "unposted", amount }),
      });
      expect(says(await shown())).toContain(words);
    },
  );

  it("names the entry that other money may belong to", async () => {
    answers.list = listed({
      decide: waitingFor({
        ...EXCESS,
        kind: "movement",
        class: "refund_failure",
        amount: 4000,
        belongsTo: {
          entryId: "entry-one",
          entryDate: "2026-03-02",
          amount: -5000,
        },
      }),
    });
    const [item] = itemsOf(await shown());
    expect(item?.textContent).toContain(
      "It may belong to the entry of March 2, 2026 for $50.00 that your team decided about. It isn’t exactly that money, so your team says what it was.",
    );
    expect(item?.textContent).not.toContain("No gift in Contributions");
  });

  it.each([
    [
      "decide_the_other_first",
      "This money went both ways. Decide about the other half first.",
    ],
    [
      "booked_by_hand",
      "Booked by hand on March 2, 2026. Take that entry back first, under “Decided so far”.",
    ],
    [
      "booked_by_core",
      "Asym already booked this money on March 2, 2026. Contact support if it still waits tomorrow.",
    ],
    [
      "more_than_moved",
      "Your books would have more of this money than moved. Contact support if it still waits tomorrow.",
    ],
    [
      "release_first",
      "Other steps of this gift aren’t in your books yet. Release them first, under “Refunds and disputes”.",
    ],
  ] as const)(
    "says what has to happen first, and offers nothing until then: %s",
    async (reason, words) => {
      answers.list = listed({
        decide: waitingFor({
          ...EXCESS,
          reason,
          inTheWay: reason.startsWith("booked_by")
            ? { entryId: "entry-one", entryDate: "2026-03-02" }
            : null,
        }),
      });
      const view = await shown();
      expect(says(view)).toContain(words);
      expect(view.queryByRole("button")).toBeNull();
    },
  );

  it("counts what waits for something else beside what can be decided now", async () => {
    answers.list = listed({
      decide: waitingFor(
        EXCESS,
        { ...EXCESS, moneyId: "money-two", reason: "release_first" },
        { ...EXCESS, moneyId: "money-three", reason: "release_first" },
      ),
    });
    const view = await shown();
    expect(says(view)).toContain(
      "What your team can decide now comes first. 2 of these 3 wait for something else.",
    );
  });

  it("counts nothing when all of it can be decided, or none", async () => {
    answers.list = listed({
      decide: waitingFor({ ...EXCESS, reason: "release_first" }),
    });
    const view = await shown();
    expect(says(view)).not.toContain("comes first");
  });

  it("says how many more there are than it shows", async () => {
    answers.list = listed({
      decide: { count: 320, waiting: 0, rows: [EXCESS] },
    });
    const view = await shown();
    expect(says(view)).toContain("These are the first 1 of 320.");
  });

  it("asks what it was, the account, the fund and what a cost was for", async () => {
    const view = await deciding();
    await waitFor(() => {
      expect(document.activeElement).toBe(
        view.getByRole("combobox", { name: "What was it?" }),
      );
    });
    click(view, "Check it");
    await view.findByText("This can’t be saved yet");
    expect(
      view
        .getAllByRole("link")
        .map(({ textContent }) => textContent)
        .filter((words) => words !== "Open the gift in Contributions"),
    ).toStrictEqual(["Say what it was.", "Choose a fund.", "Give a reason."]);
    await expect(optionsOf(view, "What was it?")).resolves.toStrictEqual([
      "A cost of your organization",
      "Money that someone owes your organization",
    ]);
    await act(async () => {
      fireEvent.click(
        view.getByRole("option", { name: "A cost of your organization" }),
      );
    });
    await expect(optionsOf(view, "Account")).resolves.toStrictEqual([
      "5100 Losses",
      "5200 Office",
    ]);
    expect(says(view)).toContain(ENTRY_REFUSED.expense_function_needed);
    expect(says(view)).toContain(ENTRY_REFUSED.activity_region_needed);
    expect(says(view)).toContain(
      "Your organization counts the place where the work was done.",
    );
    expect(asked).not.toHaveBeenCalled();
  });

  it("checks what the person chose, shows what would be posted, and posts exactly that", async () => {
    const view = await checkedDecision();
    expect(asked.mock.calls).toStrictEqual([
      [{ legalEntityId: ENTITY, money: COST }],
    ]);
    expect(says(view)).toContain(`Why: ${LETTER}`);
    expect(says(view)).toContain("It goes into your books on March 14, 2026.");
    expect(says(view)).toContain("5100 LossesA cost of your organization");
    answers.list = listed({ settled: settledAs(SETTLED) });
    click(view, "Post it");
    await view.findByText("Your decision was posted");
    expect(sent).toHaveBeenCalledOnce();
    expect(sent.mock.lastCall?.[0]).toMatchObject({
      legalEntityId: ENTITY,
      money: COST,
      reason: LETTER,
      previewSha256: SHA,
    });
    expect(sent.mock.lastCall?.[0].commandId).toBeDefined();
    await view.findByText("Nothing waits for a decision now.");
    await waitFor(() => {
      expect(document.activeElement?.textContent).toBe(WAITS);
    });
  });

  it("asks nothing about a cost for money that someone owes, and takes the only account for it", async () => {
    const view = await deciding();
    await choose(
      view,
      "What was it?",
      "Money that someone owes your organization",
    );
    expect(
      view.queryByRole("combobox", { name: "What was it for?" }),
    ).toBeNull();
    expect(
      view.getByRole("combobox", { name: "Account" }).textContent,
    ).toContain("1300 Owed to us");
    await choose(view, "Fund", "General (closed)");
    write(view, HOW, LETTER);
    click(view, "Check it");
    await seen(view);
    expect(asked.mock.lastCall?.[0].money).toStrictEqual({
      moneyId: MONEY,
      treatment: null,
      role: "other_asset",
      accountId: OWED.accountId,
      fundId: GENERAL,
      expenseFunction: null,
      activityRegion: null,
    });
  });

  it("forgets the account of another answer", async () => {
    const view = await deciding();
    await asACost(view);
    await choose(
      view,
      "What was it?",
      "Money that someone owes your organization",
    );
    await choose(view, "Fund", "Clean water");
    write(view, HOW, LETTER);
    click(view, "Check it");
    await seen(view);
    expect(asked.mock.lastCall?.[0].money).toMatchObject({
      role: "other_asset",
      accountId: OWED.accountId,
    });
  });

  it("says where to add an account when the books have none for it", async () => {
    answers.list = listed({
      decide: waitingFor({
        ...EXCESS,
        kind: "movement",
        amount: 4000,
        roles: ["other_income", "other_liability", "bank"],
        class: "topup",
      }),
    });
    const view = await deciding();
    await expect(optionsOf(view, "What was it?")).resolves.toStrictEqual([
      "Other income, not a gift",
      "Money that your organization owes someone",
      "Money from your own bank account",
    ]);
    await act(async () => {
      fireEvent.click(
        view.getByRole("option", { name: "Other income, not a gift" }),
      );
    });
    expect(view.queryByRole("combobox", { name: "Account" })).toBeNull();
    expect(says(view)).toContain(
      "Your books have no account for this yet. Add one first, under “Chart of accounts”.",
    );
  });

  it("asks for no fund when Asym knows it", async () => {
    answers.list = listed({
      decide: waitingFor({ ...EXCESS, kind: "refund", fundIsFixed: true }),
    });
    const view = await deciding();
    expect(view.queryByRole("combobox", { name: "Fund" })).toBeNull();
    expect(says(view)).toContain(
      "Asym takes it from the fund that has this money in your books.",
    );
    await choose(
      view,
      "What was it?",
      "Money that someone owes your organization",
    );
    write(view, HOW, LETTER);
    click(view, "Check it");
    await seen(view);
    expect(asked.mock.lastCall?.[0].money).toMatchObject({ fundId: null });
  });

  it("offers only the funds that have the money in the opening, without the name of a worker", async () => {
    answers.list = listed({
      decide: waitingFor({
        ...EXCESS,
        kind: "unposted",
        class: "refund",
        funds: [
          { fundId: WATER, fundName: "Clean water", amount: 8000 },
          { fundId: MARIA, fundName: null, amount: 9000 },
        ],
      }),
    });
    const view = await deciding();
    await expect(optionsOf(view, "Fund")).resolves.toStrictEqual([
      "Clean water ($80.00 in your opening balances)",
      "A missionary’s fund ($90.00 in your opening balances)",
    ]);
  });

  it.each([
    [
      { kind: "movement", class: "topup", amount: -4000 },
      "Asym reverses the entry that put this money into your books.",
    ],
    [
      { kind: "unposted", amount: 4000 },
      "Your opening balances show that the payment processor owed you this money. This entry clears that amount.",
    ],
    [
      {
        kind: "unposted",
        amount: 4000,
        belongsTo: {
          entryId: "entry-one",
          entryDate: "2026-03-02",
          amount: -4000,
        },
      },
      "Asym reverses the entry that took this money out of your books.",
    ],
  ] as const)("explains the confirmation for %j", async (change, words) => {
    answers.list = listed({
      decide: waitingFor({ ...EXCESS, ...change, confirm: true, roles: [] }),
    });
    const view = await shown();
    expect(says(view)).not.toContain("Asym can’t tell what it was.");
    expect(
      says(view).includes(
        "Nobody had posted this payment when your books opened.",
      ),
    ).toBe(change.kind === "unposted" && !("belongsTo" in change));
    click(view, /^Confirm/u);
    const form = await view.findByRole("form", { name: /^Confirm:/u });
    expect(form.textContent).toContain(words);
    expect(
      within(form).getByLabelText(
        change.amount < 0
          ? "How do you know it was taken back?"
          : "How do you know it came back?",
      ),
    ).toBeTruthy();
  });

  it("only asks why for money that came back, and posts the way back", async () => {
    answers.list = listed({
      decide: waitingFor({
        ...EXCESS,
        kind: "refund",
        amount: 4000,
        confirm: true,
        roles: [],
      }),
    });
    answers.check = checked({
      money: {
        ...PREVIEW.money,
        event: "money_returned",
        kind: "refund",
        amount: 4000,
      },
    });
    const view = await shown();
    expect(says(view)).toContain(
      "The money moved back. Asym knows where it goes, so you only confirm it.",
    );
    click(view, /^Confirm/u);
    await view.findByRole("form", { name: /^Confirm: Failed refund/u });
    expect(view.queryByRole("combobox")).toBeNull();
    write(view, "How do you know it came back?", LETTER);
    click(view, "Check it");
    await seen(view, "Check what moved back");
    expect(asked.mock.lastCall?.[0].money).toStrictEqual({
      moneyId: MONEY,
      treatment: null,
      confirm: true,
    });
    click(view, "Post it");
    await view.findByText("The money that moved back was posted");
  });

  it("keeps what was decided, and takes it back", async () => {
    answers.list = listed({
      settled: settledAs(SETTLED, {
        ...SETTLED,
        moneyId: MONEY,
        entryId: "entry-three",
        state: "taken_back",
      }),
    });
    answers.check = checked({
      money: { ...PREVIEW.money, event: "money_taken_back", amount: 4000 },
    });
    const view = await shown();
    expect(says(view)).toContain("Decided so far: 2");
    const items = itemsOf(view, "Decided so far");
    expect(items[0]?.textContent).toContain(
      "In your books on March 2, 2026, in 5200 Office. Why: A fee for a chargeback report.",
    );
    expect(items[1]?.textContent).toContain("Taken back");
    expect(
      view.getAllByRole("button", { name: /^Take it back/u, hidden: true }),
    ).toHaveLength(1);
    fireEvent.click(
      view.getByRole("button", { name: /^Take it back/u, hidden: true }),
    );
    await view.findByRole("form", { name: /^Take back: / });
    write(view, "Why do you take it back?", "It was a loan.");
    click(view, "Check it");
    await seen(view, "Check what this takes back");
    expect(asked.mock.lastCall?.[0].money).toStrictEqual({
      moneyId: OTHER_MONEY,
      treatment: null,
      takeBack: true,
    });
    click(view, "Take it back");
    await view.findByText("Your decision was taken back");
    expect(sent.mock.lastCall?.[0]).toMatchObject({ reason: "It was a loan." });
  });

  it.each([
    ["gift_found", "Asym can then book the gift."],
    ["cost_found", "Asym can then book the fee."],
    ["stands", "After that this money waits for a decision again."],
  ] as const)(
    "explains what follows a take-back for %s",
    async (state, next) => {
      answers.list = listed({ settled: settledAs({ ...SETTLED, state }) });
      const view = await shown();
      fireEvent.click(
        view.getByRole("button", { name: /^Take it back/u, hidden: true }),
      );
      const form = await view.findByRole("form", { name: /^Take back: /u });
      expect(form.textContent).toContain(next);
      expect(form.textContent?.includes("waits for a decision again")).toBe(
        state === "stands",
      );
    },
  );

  it("warns when a gift explains money that somebody had settled", async () => {
    answers.list = listed({
      settled: settledAs({ ...SETTLED, state: "gift_found" }),
    });
    const view = await shown();
    expect(says(view)).toContain(
      "A gift in Contributions explains this money now, so your books can have it twice. Take this entry back.",
    );
  });

  it.each([
    [
      "cost_found",
      "Your payment processor calls this a fee now, and Asym books fees by itself. Take this entry back.",
    ],
    [
      "changed",
      "Your payment processor changed this since, so this entry isn’t right any more. Take it back, then decide again.",
    ],
  ] as const)(
    "puts an entry that has to go before the eyes of the team: %s",
    async (state, words) => {
      answers.list = listed({ settled: settledAs({ ...SETTLED, state }) });
      const view = await shown();
      expect(says(view)).toContain("Decided so far: 1, 1 to take back");
      expect(says(view)).toContain(words);
      expect(view.getByRole("button", { name: /^Take it back/u })).toBeTruthy();
    },
  );

  it("lets the team take back an entry of money that came back, too", async () => {
    answers.list = listed({
      settled: settledAs({
        ...SETTLED,
        event: "money_returned",
        class: "refund",
        amount: 1500,
        state: "returned",
      }),
    });
    const view = await shown();
    const [item] = itemsOf(view, "Decided so far");
    expect(item?.textContent).toContain(
      "Moved back: Refund of a payment taken outside Asym: $15.00",
    );
    expect(says(view)).not.toContain("to take back");
    expect(
      view.getByRole("button", { name: /^Take it back/u, hidden: true }),
    ).toBeTruthy();
  });

  it("shows open disputes by fund, and offers nothing for them yet", async () => {
    answers.list = listed({
      open: all(
        {
          giftDisputeId: "dispute-one",
          contributionId: "gift-one",
          openedOn: "2026-03-14",
          funds: [
            { fundId: WATER, fundName: "Clean water", amount: 6000 },
            { fundId: MARIA, fundName: null, amount: 1000 },
          ],
          aboveTheGift: 4000,
        },
        {
          giftDisputeId: "dispute-two",
          contributionId: null,
          openedOn: "2026-03-20",
          funds: [{ fundId: WATER, fundName: "Clean water", amount: 500 }],
          aboveTheGift: 0,
        },
      ),
    });
    const view = await shown();
    const items = itemsOf(view, "Open with your payment processor");
    expect(items[0]?.textContent).toContain("Opened March 14, 2026");
    expect(items[0]?.textContent).toContain(
      "Clean water: $60.00 · A missionary’s fund: $10.00",
    );
    expect(items[0]?.textContent).toContain(
      "Another $40.00 is above the gift. If you lose the dispute, it comes under “Waiting for your decision”.",
    );
    expect(items[1]?.textContent).not.toContain("above the gift");
    expect(says(view)).toContain(
      "Together by fund: Clean water: $65.00 · A missionary’s fund: $10.00",
    );
    expect(view.queryByRole("button")).toBeNull();
  });

  it("says that what the provider holds back is still the organization's money", async () => {
    answers.list = listed({
      heldBack: [
        { class: "minimum_balance", amount: 2500 },
        { class: "reserve", amount: 10_000 },
      ],
    });
    const view = await shown();
    expect(says(view)).toContain(
      "Your payment processor holds back $25.00 as a minimum balance and $100.00 as a reserve. That is still your money: it’s no cost, and it gets no entry.",
    );
  });

  it("tells who decides to a person who may only look", async () => {
    answers.list = listed({
      canSettle: false,
      decide: waitingFor(EXCESS),
      settled: settledAs(SETTLED),
    });
    const view = await shown();
    expect(says(view)).toContain(
      "Finance staff and administrators of this organization decide this.",
    );
    expect(view.queryByRole("button", { hidden: true })).toBeNull();
  });

  it("honors read-only page access even when the last list allows decisions", async () => {
    const view = mount(false);
    await view.findByRole("heading", { name: WAITS });
    expect(itemsOf(view)).toHaveLength(1);
    expect(view.queryByRole("button", { hidden: true })).toBeNull();
  });

  it("drops the checked decision when finance access ends, even if access comes back", async () => {
    const view = await checkedDecision();
    answers.list = listed({ canSettle: false, decide: waitingFor(EXCESS) });
    await act(async () => {
      await client.refetchQueries();
    });
    await view.findByText(/Finance staff and administrators/u);
    expect(view.queryByRole("button", { name: "Post it" })).toBeNull();
    expect(view.queryByText(`Why: ${LETTER}`)).toBeNull();

    answers.list = FIRST.list;
    await act(async () => {
      await client.refetchQueries();
    });
    await view.findByRole("button", { name: /^Decide/u });
    expect(view.queryByRole("button", { name: "Post it" })).toBeNull();
    expect(sent).not.toHaveBeenCalled();
  });

  it("holds a checked decision when a restore begins before posting", async () => {
    const view = await checkedDecision();
    answers.bookCheck = json({ state: "found", check: HELD_BOOKS });
    await act(async () => {
      await client.invalidateQueries({
        queryKey: ["admin", "accounting", "book-check"],
      });
    });
    const post = view.getByRole("button", { name: "Post it" });

    await waitFor(() =>
      expect(post.getAttribute("aria-disabled")).toBe("true"),
    );
    expect(post.getAttribute("aria-describedby")).toBeTruthy();
    fireEvent.click(post);
    expect(sent).not.toHaveBeenCalled();
  });

  it("says that a second person is needed, and offers nothing then", async () => {
    answers.list = listed({
      decide: waitingFor({ ...EXCESS, reason: "second_person_needed" }),
    });
    const view = await shown();
    expect(says(view)).toContain(ENTRY_REFUSED.second_person_needed);
    expect(view.queryByRole("button")).toBeNull();
  });

  it("waits while the books wait for a check", async () => {
    answers.bookCheck = json({ state: "found", check: HELD_BOOKS });
    const view = await shown();
    await waitFor(() => {
      expect(
        view
          .getByRole("button", { name: /^Decide/u })
          .getAttribute("aria-disabled"),
      ).toBe("true");
    });
    click(view, /^Decide/u);
    expect(view.queryByRole("form")).toBeNull();
  });

  it("says that it couldn't load, and tries again", async () => {
    answers.list = lost;
    const view = mount();
    await view.findByText("The money that waits for a decision couldn’t load");
    answers.list = FIRST.list;
    click(view, "Try again");
    await view.findByRole("button", { name: /^Decide/u });
    expect(view.queryByRole("alert")).toBeNull();
  });

  it("keeps the last list when it can't be read again", async () => {
    const view = await shown();
    answers.list = lost;
    await act(async () => {
      await client.refetchQueries();
    });
    await view.findByText("This list may be old");
    expect(itemsOf(view)).toHaveLength(1);
  });

  it("names the fund and the day in a reason, and lets the person change it", async () => {
    answers.check = checked(
      refusing(
        { reason: "fund_unknown", fundId: WATER },
        { reason: "fund_not_in_the_opening", fundId: GENERAL },
        { reason: "bank_balance_reconciled", until: "2026-03-31" },
      ),
    );
    const view = await checkedDecision();
    await view.findByText("This can’t be posted yet");
    expect(says(view)).toContain(`Clean water: ${ENTRY_REFUSED.fund_unknown}`);
    expect(says(view)).toContain(
      "General: Your opening balances have none of this money in that fund. Choose another one.",
    );
    expect(says(view)).toContain(
      "The bank account is already reconciled to March 31, 2026.",
    );
    expect(view.queryByRole("button", { name: "Post it" })).toBeNull();
    click(view, "Change it");
    expect(view.getByLabelText(HOW)).toMatchObject({ value: LETTER });
    await waitFor(() => {
      expect(document.activeElement).toBe(
        view.getByRole("combobox", { name: "What was it?" }),
      );
    });
  });

  it("has true words for every reason", async () => {
    answers.check = checked(
      refusing(...MONEY_REFUSALS.map((reason) => ({ reason }))),
    );
    const view = await checkedDecision();
    const title = await view.findByText("This can’t be posted yet");

    const items = [...(title.parentElement?.querySelectorAll("li") ?? [])].map(
      ({ textContent }) => textContent,
    );

    expect(new Set(items).size).toBe(new Set(MONEY_REFUSALS).size);

    for (const words of items) {
      expect(words).not.toMatch(CODES);
      expect(words).not.toMatch(/points above|One of their dates/u);
      expect(words.length).toBeGreaterThan(14);
    }
  });

  it("names the entry that has to go first when something else booked the money", async () => {
    answers.check = checked(
      refusing({
        reason: "booked_by_hand",
        inTheWay: { entryId: "entry-one", entryDate: "2026-03-02" },
      }),
    );
    const view = await checkedDecision();
    await view.findByText("This can’t be posted yet");
    expect(says(view)).toContain(
      "Booked by hand on March 2, 2026. Take that entry back first, under “Decided so far”.",
    );
  });

  it("says in one sentence what stays when a payout counted the entry", async () => {
    const counted =
      "A payout already counted this entry and stays as it is: each fund’s own total is right, and only the split by fund of what is left at your payment processor can be uneven.";

    answers.list = listed({ settled: settledAs(SETTLED) });

    const money = {
      ...PREVIEW.money,
      event: "money_taken_back",
      amount: 4000,
    } as const;

    answers.check = checked({ money: { ...money, payoutCounted: true } });
    const view = await shown();
    fireEvent.click(
      view.getByRole("button", { name: /^Take it back/u, hidden: true }),
    );
    write(view, "Why do you take it back?", "It was a loan.");
    click(view, "Check it");
    await seen(view, "Check what this takes back");
    expect(says(view)).toContain(counted);
    click(view, "Change it");
    answers.check = checked({ money });
    click(view, "Check it");
    await seen(view, "Check what this takes back");
    expect(says(view)).not.toContain(counted);
  });

  it("asks where money of a closed month goes, and checks it again with the answer", async () => {
    const choosing = {
      ...READY,
      state: "choose" as const,
      reason: "several_ways" as const,
      treatment: null,
      treatments: ["first_open_month" as const, "reopen_own_month" as const],
      firstOpenMonth: "2026-04-01",
    };

    answers.check = checked({
      money: { ...PREVIEW.money, accountingDate: null },
      recorded: [],
      decision: choosing,
      previewSha256: null,
    });
    const view = await checkedDecision();
    expect(says(view)).toContain(
      "This month is hard closed. Choose where its amounts go.",
    );
    expect(view.queryByRole("button", { name: "Post it" })).toBeNull();
    answers.check = checked({
      money: { ...PREVIEW.money, accountingDate: "2026-04-01" },
      decision: {
        ...choosing,
        state: "ready",
        reason: null,
        treatment: "first_open_month",
      },
    });
    await choose(
      view,
      "Where does this go in your books?",
      "The first day of the first open month, April 2026",
    );
    await view.findByRole("button", { name: "Post it" });
    expect(asked.mock.lastCall?.[0].money).toStrictEqual({
      ...COST,
      treatment: "first_open_month",
    });
    expect(says(view)).toContain("It goes into your books on April 1, 2026.");
  });

  it("says what the rules still need before anything can be posted", async () => {
    answers.check = checked({
      blocks: [
        {
          cause: "policy_choice",
          reason: "activity_rule_not_decided",
          accountRole: null,
        },
      ],
      previewSha256: null,
    });
    const view = await checkedDecision();
    expect(says(view)).toContain(
      "Decide first, in your rules, which place counts for activity abroad.",
    );
    expect(view.queryByRole("button", { name: "Post it" })).toBeNull();
  });

  it("asks to check it again when something changed", async () => {
    const view = await checkedDecision();
    answers.post = json(
      { code: "stale", error: MONEY_CHANGED },
      { status: 409 },
    );
    click(view, "Post it");
    await view.findByText("Nothing was posted");
    expect(says(view)).toContain(MONEY_CHANGED);
    click(view, "Check again");
    await view.findByRole("button", { name: "Post it" });
    expect(asked).toHaveBeenCalledTimes(2);
  });

  it.each(["stale", "new approval"])(
    "retrieves the original decision after a lost answer and another check (%s)",
    async (result) => {
      const view = await checkedDecision();
      answers.post = lost;
      click(view, "Post it");
      await view.findByText("Your decision isn’t confirmed");
      click(view, "Cancel");
      await view.findByRole("button", { name: /^Decide/u });
      click(view, /^Decide/u);
      await view.findByRole("form", { name: /^What was this money\?/u });
      await explainCost(view);
      answers.check =
        result === "new approval"
          ? checked({ previewSha256: "b".repeat(64) })
          : json({ code: "stale", error: MONEY_CHANGED }, { status: 409 });
      answers.post = json({
        outcome: "exact_replay",
        legalEntityId: ENTITY,
        releaseId: "release-four",
        sequence: 4,
      });
      click(view, "Check it");

      const retry =
        result === "new approval"
          ? "Post it"
          : "Try the original posting again";

      await view.findByRole("button", { name: retry });
      click(view, retry);
      await view.findByText("Your decision was already posted");
      expect(sent).toHaveBeenCalledTimes(2);
      expect(sent.mock.calls[1]).toEqual(sent.mock.calls[0]);
    },
  );

  it("sends the same command again when the answer was lost", async () => {
    const view = await checkedDecision();
    answers.post = lost;
    click(view, "Post it");
    await view.findByText("Your decision isn’t confirmed");
    answers.post = applied;
    click(view, "Post it");
    await view.findByText("Your decision was posted");
    const [first, second] = sent.mock.calls.map(([body]) => body.commandId);
    expect(first).toBe(second);
  });

  it("goes back to the list without posting anything", async () => {
    const view = await deciding();
    click(view, "Cancel");
    await view.findByRole("button", { name: /^Decide/u });
    expect(asked).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(document.activeElement?.textContent).toBe(WAITS);
    });
  });

  it("lists a decision among the releases, with its entry", async () => {
    const view = render(
      <QueryClientProvider client={client}>
        <Releases legalEntityId={ENTITY} />
      </QueryClientProvider>,
    );

    fireEvent.click(
      await view.findByRole("button", { name: "Show release 4" }),
    );
    await view.findByText("1 entry, one for each decision", { exact: false });
    expect(says(view)).toContain(
      "March 2026: Money your team decided about, $40.00",
    );
    expect(says(view)).toContain(
      "Taken back: Part of a dispute that was above its gift: $40.00, March 14, 2026, in the books April 1, 2026",
    );
    expect(says(view)).toContain("5100 LossesA cost of your organization");
  });
});
