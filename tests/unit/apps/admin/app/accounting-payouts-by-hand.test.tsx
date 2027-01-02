// @vitest-environment jsdom
import {
  act,
  cleanup,
  configure,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { Entries } from "../../../../../apps/admin/app/(app)/accounting/entries";
import { PayoutReleases } from "../../../../../apps/admin/app/(app)/accounting/payout-releases";
import { StartedBooks } from "../../../../../apps/admin/app/(app)/accounting/started-books";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import type { AccountingChart } from "../../../../../packages/api/src/admin/accounting/chart-answer";
import { COST_RELEASE_BLOCKED } from "../../../../../packages/api/src/admin/accounting/cost-releases-answer";
import { ENTRY_REFUSED } from "../../../../../packages/api/src/admin/accounting/entries-answer";
import type {
  AccountingEntries,
  EntryDetail,
} from "../../../../../packages/api/src/admin/accounting/entries-answer";
import { PAYOUT_RELEASE_BLOCKED } from "../../../../../packages/api/src/admin/accounting/payout-releases-answer";
import type {
  PayoutReview,
  ReviewedPayout,
} from "../../../../../packages/api/src/admin/accounting/payout-releases-answer";
import {
  BY_HAND_CHANGED,
  PREVIEW_REFUSALS,
  askedPayoutSchema,
} from "../../../../../packages/api/src/admin/accounting/payouts-by-hand-answer";
import type { PayoutPreview } from "../../../../../packages/api/src/admin/accounting/payouts-by-hand-answer";
import { payoutPreviewRow } from "../../../../../packages/api/src/admin/accounting/payouts-by-hand-rows";
import {
  BY_HAND_CAUSES,
  TAKE_BACK_PROBLEMS,
} from "../../../../../packages/api/src/admin/accounting/processor-payouts";
import type { PayoutOfEntry } from "../../../../../packages/api/src/admin/accounting/processor-payouts";
import { REFUND_RELEASE_BLOCKED } from "../../../../../packages/api/src/admin/accounting/refund-releases-answer";
import {
  RELEASE_BLOCKED,
  releaseHeldSchema,
} from "../../../../../packages/api/src/admin/accounting/releases-answer";
import type { RecordedLine } from "../../../../../packages/api/src/admin/accounting/releases-answer";
import { releaseBlockedRow } from "../../../../../packages/api/src/admin/accounting/releases-rows";
import { CHECKED_BOOKS, HELD_BOOKS } from "./accounting-book-check-fixture";
import { ACCOUNTS, ENTITY, NO_BOOKS } from "./accounting-chart-fixture";

configure({ asyncUtilTimeout: 10_000 });

const ACCOUNTING = "/api/admin/accounting";

const ROUTE = `${ACCOUNTING}/releases/payouts/by-hand`;

const TODAY = "2026-04-10";

const LEFT_ON = "2026-03-14";

const SHA = "a".repeat(64);

const FACT = "11111111-1111-4111-8111-000000000001";

const WATER = "eeeeeeee-0000-4000-8000-000000000000";

const MEALS = "eeeeeeee-0000-4000-8000-000000000001";

const GENERAL = "eeeeeeee-0000-4000-8000-000000000002";

const MARIA = "eeeeeeee-0000-4000-8000-000000000003";

const COVER = "eeeeeeee-0000-4000-8000-000000000004";

const STEP_ENTRY = "ffffffff-0000-4000-8000-000000000001";

const UNDO_ENTRY = "ffffffff-0000-4000-8000-000000000002";

const HOW = "How do you know whose money it is?";

const WHY = "Why do you take it back?";

const LETTER = "The agency’s letter names the meals.";

const CODES = /[a-z]_[a-z]|undefined|null/u;

const fundOf = (fundId: string, name: string, isActive = true) => ({
  fundId,
  name,
  restrictionClass: "purpose_restricted" as const,
  isActive,
  holdsAddedFees: false,
});

const FUNDS: AccountingChart["funds"] = [
  fundOf(WATER, "Clean water"),
  fundOf(MEALS, "School meals"),
  fundOf(GENERAL, "General", false),
];

const chart: AccountingChart = {
  ...NO_BOOKS,
  state: "native",
  today: TODAY,
  accounts: ACCOUNTS,
  funds: [...FUNDS, fundOf(COVER, "Fee cover")],
  policy: { confirmed: true, notDecided: [] },
};

const WAITING: ReviewedPayout = {
  factId: FACT,
  payoutId: "po_1",
  event: "payout_left",
  amount: 11_700,
  fromTheOpening: null,
  byBalance: null,
  reversesPayoutId: null,
  failureCode: null,
  state: "waits",
  reason: "movements_waiting",
  waits: [{ reason: "not_in_giving", count: 1, amount: 2000 }],
  shares: [],
  byHand: {
    because: "movements_waiting",
    known: [
      { fundId: WATER, fundName: "Clean water", amount: 10_498 },
      { fundId: MARIA, fundName: null, amount: -798 },
    ],
  },
  bank: null,
  reconciledUntil: null,
  happenedOn: LEFT_ON,
  recordedOn: "2026-03-15",
  accountingDate: null,
};

const REVIEW: PayoutReview = {
  legalEntityId: ENTITY,
  openingDate: "2026-01-01",
  inTheOpening: 0,
  inOtherCurrency: 0,
  evidence: { accounts: 1, knownUntil: "2026-04-02T10:00:00Z" },
  limit: 100,
  stoppedBy: null,
  nextAfter: null,
  mayRelease: true,
  mayChoose: true,
  months: [{ monthStart: "2026-03-01", state: "open", payouts: 1 }],
  monthStart: "2026-03-01",
  periodStart: "2026-03-01",
  periodState: "open",
  decision: null,
  policyVersion: 6,
  correctionVersion: null,
  blocks: [],
  payouts: [WAITING],
  recorded: [],
  reviewSha256: null,
};

const lineOf = (
  side: "debit" | "credit",
  accountRole: "payout_in_transit" | "processor_clearing",
): RecordedLine => ({
  side,
  accountRole,
  account: { accountId: accountRole, number: "1150", name: "On its way" },
  fundId: WATER,
  fundName: "Clean water",
  donorRestriction: null,
  purpose: null,
  amount: 11_700,
  gifts: [],
});

const READY: NonNullable<PayoutPreview["decision"]> = {
  state: "ready",
  reason: null,
  treatment: "own_date",
  treatments: ["own_date"],
  firstOpenMonth: null,
};

const PREVIEW: PayoutPreview = {
  legalEntityId: ENTITY,
  mayChoose: true,
  refusals: [],
  blocks: [],
  payout: {
    factId: FACT,
    payoutId: "po_1",
    event: "payout_left",
    undoes: null,
    amount: 11_700,
    state: "in",
    happenedOn: LEFT_ON,
    accountingDate: LEFT_ON,
  },
  recorded: [
    lineOf("debit", "payout_in_transit"),
    lineOf("credit", "processor_clearing"),
  ],
  decision: READY,
  previewSha256: SHA,
};

const refusing = (
  ...refusals: Partial<PayoutPreview["refusals"][number]>[]
): Partial<PayoutPreview> => ({
  refusals: refusals.map((refusal) => ({
    reason: "release_first",
    difference: null,
    fundId: null,
    until: null,
    ...refusal,
  })),
  recorded: [],
  previewSha256: null,
});

const payoutOf = (extra: Partial<PayoutOfEntry> = {}): PayoutOfEntry => ({
  payoutId: "po_1",
  amount: 11_700,
  leftEntryId: null,
  byHand: true,
  because: "movements_waiting",
  undoesEntryId: null,
  takenBackEntryId: null,
  takeBack: FACT,
  takeBackProblem: null,
  ...extra,
});

const entryOf = (
  payout: Partial<PayoutOfEntry> = {},
  event: NonNullable<EntryDetail["source"]>["event"] = "payout_left",
): EntryDetail => ({
  legalEntityId: ENTITY,
  entryId: STEP_ENTRY,
  entryDate: LEFT_ON,
  entryKind: "ordinary",
  origin: "source_fact",
  amountCents: 11_700,
  reason: null,
  reference: null,
  correction: null,
  correctsEntryId: null,
  source: {
    event,
    contributionId: null,
    releaseId: "release-four",
    releaseSequence: 4,
    giftEntryId: null,
    returnsEntryId: null,
    cost: null,
    payout: payoutOf(payout),
    money: null,
    dates: {
      happenedOn: LEFT_ON,
      recordedOn: "2026-03-15",
      accountingDate: LEFT_ON,
      treatment: "own_date",
    },
    dispute: null,
  },
  correctedBy: null,
  postedAt: "2026-04-10T10:00:00Z",
  postedByName: "Ada Finance",
  lines: [],
  funds: [],
  contentSha256: SHA,
});

const entriesWith = ({
  lines: _,
  funds: __,
  correctedBy: ___,
  contentSha256: ____,
  legalEntityId: _____,
  ...entry
}: EntryDetail): AccountingEntries => ({
  legalEntityId: ENTITY,
  state: "native",
  today: TODAY,
  activityLocation: "not_decided",
  rolesByHand: [],
  entries: [{ ...entry, correctedByEntryId: null, expenses: [] }],
  more: false,
});

type Answer = (init?: RequestInit) => Promise<Response>;

const json =
  (...answer: Parameters<typeof Response.json>): Answer =>
  () =>
    Promise.resolve(Response.json(...answer));

const reviewed = (extra: Partial<PayoutReview> = {}) =>
  json({ state: "found", review: { ...REVIEW, ...extra } });

const checked = (extra: Partial<PayoutPreview> = {}) =>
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
  review: reviewed(),
  release: json({ code: "stale", error: "Changed." }, { status: 409 }),
  check: checked(),
  post: applied,
  entry: entryOf(),
  readEntry: null as Answer | null,
};

const FIRST = { ...answers };

const sentSchema = z.strictObject({
  legalEntityId: z.string(),
  payout: askedPayoutSchema,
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

    if (address === ROUTE && init) {
      sent(bodyOf(init));

      return answers.post();
    }

    if (address === `${ACCOUNTING}/releases/payouts/review`) {
      return answers.review(init);
    }

    if (address === `${ACCOUNTING}/releases/payouts` && init) {
      return answers.release(init);
    }

    if (address === `${ACCOUNTING}/chart`) {
      return json({ state: "found", chart })();
    }

    if (address === `${ACCOUNTING}/book-check`) {
      return answers.bookCheck();
    }

    if (address.startsWith(`${ACCOUNTING}/entries/`)) {
      return answers.readEntry
        ? answers.readEntry(init)
        : json({ entry: answers.entry })();
    }

    return address.startsWith(`${ACCOUNTING}/entries`)
      ? json({ state: "found", entries: entriesWith(answers.entry) })()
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
      <PayoutReleases
        legalEntityId={ENTITY}
        funds={FUNDS}
        canManage={canManage}
      />
    </QueryClientProvider>,
  );

type View = ReturnType<typeof mount>;

const says = (view: View) => view.container.textContent;

const click = (view: View, name: string | RegExp) =>
  fireEvent.click(view.getByRole("button", { name }));

const write = (view: View, label: string, value: string) =>
  fireEvent.change(view.getByLabelText(label), { target: { value } });

async function choose(view: View, label: string, name: string) {
  await act(async () => {
    fireEvent.click(view.getByRole("combobox", { name: label }));
  });
  const option = await view.findByRole("option", { name });
  await act(async () => {
    fireEvent.pointerDown(option);
    fireEvent.click(option);
  });
}

const settling = async (view = mount()) => {
  fireEvent.click(
    await view.findByRole("button", { name: /^Say whose money it is/u }),
  );
  await view.findByRole("form", { name: /^Whose money is this\?/u });

  return view;
};

const divided = async () => {
  const view = await settling();
  await choose(view, "Add another fund", "School meals");
  write(view, HOW, LETTER);

  return view;
};

const checking = async (view: View, name = "Check this payout") => {
  await view.findByRole("heading", { name });

  return view;
};

const checkedPayout = async () => {
  const view = await divided();
  click(view, "Check payout");

  return await checking(view);
};

const opening = async (canManage = true) => {
  const view = render(
    <QueryClientProvider client={client}>
      <Entries chart={chart} canManage={canManage} canDecide />
    </QueryClientProvider>,
  );

  fireEvent.click(
    await view.findByRole("button", { name: /^Open the entry of/u }),
  );
  await view.findByRole("heading", { name: /^Entry of/u });

  return view;
};

const takingBack = async () => {
  const view = await opening();
  fireEvent.click(await view.findByRole("button", { name: "Take it back" }));
  write(view, WHY, "It was another agency.");
  click(view, "Check");

  return await checking(view, "Check what this takes back");
};

const UNDOING: Partial<PayoutPreview> = {
  payout: {
    ...PREVIEW.payout,
    event: "payout_taken_back",
    undoes: "payout_left",
  },
};

describe("AL-3702: a person says whose money a payout is", () => {
  it("offers it only for a payout that a person can settle", async () => {
    answers.review = reviewed({
      payouts: [
        WAITING,
        {
          ...WAITING,
          factId: "11111111-1111-4111-8111-000000000002",
          reason: "payout_not_read",
          waits: [],
          byHand: null,
        },
      ],
    });
    const view = mount();
    await view.findByText("Payouts to your bank");
    await expect(
      view.findAllByRole("button", { name: /^Say whose money it is/u }),
    ).resolves.toHaveLength(1);
    expect(
      view.getByRole("button", {
        name: "Say whose money it is: Payout left your payment processor, $117.00",
      }),
    ).toBeTruthy();
  });

  it("tells who can do it to a person who may not", async () => {
    const view = mount(false);
    await view.findByText(
      "Finance staff and administrators of this organization can say whose money it is, and post it.",
    );
    expect(
      view.queryByRole("button", { name: /^Say whose money it is/u }),
    ).toBeNull();
  });

  it("starts with what Asym knows, and offers the rest to another fund", async () => {
    const view = await settling();
    expect(
      view.getByRole("form", {
        name: "Whose money is this? Payout left your payment processor, March 14, 2026, $117.00",
      }),
    ).toBeTruthy();
    expect(view.getByLabelText("Clean water")).toMatchObject({
      value: "104.98",
    });
    expect(view.getByLabelText("A missionary’s fund")).toMatchObject({
      value: "-7.98",
    });
    expect(says(view)).toContain("Asym knows of $104.98.");
    expect(says(view)).toContain("Asym knows of -$7.98.");
    expect(says(view)).toContain(
      "These parts add up to $97.00, and the payout is $117.00. The difference is $20.00.",
    );

    await act(async () => {
      fireEvent.click(view.getByRole("combobox", { name: "Add another fund" }));
    });
    await view.findByRole("option", { name: "General (closed)" });
    expect(
      view.getAllByRole("option").map(({ textContent }) => textContent),
    ).toStrictEqual(["School meals", "General (closed)"]);
  });

  it("offers the fund that holds what donors add for fees, which no other entry may use", async () => {
    const view = await settling(
      render(
        <QueryClientProvider client={client}>
          <StartedBooks canManage canDecide />
        </QueryClientProvider>,
      ),
    );

    await choose(view, "Add another fund", "Fee cover");
    expect(view.getByLabelText("Fee cover")).toMatchObject({ value: "20.00" });
  });

  it("asks for the whole payout, for readable amounts and for a reason before it checks", async () => {
    const view = await settling();
    write(view, "Clean water", "a lot");
    click(view, "Check payout");
    await view.findByText("This can’t be saved yet");
    expect(
      view.getAllByRole("link").map(({ textContent }) => textContent),
    ).toStrictEqual([
      "Clean water: Enter an amount in dollars and cents, or leave it empty.",
      "Divide the whole payout. The difference is $124.98.",
      "Give a reason.",
    ]);
    expect(asked).not.toHaveBeenCalled();
  });

  it("checks it with the parts that hold something, shows what would be posted, and posts exactly that", async () => {
    const view = await divided();
    expect(view.getByLabelText("School meals")).toMatchObject({
      value: "20.00",
    });
    write(view, "A missionary’s fund", "");
    write(view, "School meals", "12.02");
    expect(says(view)).toContain(
      "These parts add up to the whole payout, $117.00.",
    );
    click(view, "Check payout");
    await checking(view);

    const payout = {
      factId: FACT,
      treatment: null,
      shares: [
        { fundId: WATER, amount: 10_498 },
        { fundId: MEALS, amount: 1202 },
      ],
    };

    expect(asked.mock.calls).toStrictEqual([
      [{ legalEntityId: ENTITY, payout }],
    ]);
    expect(says(view)).toContain("Payout left your payment processor, $117.00");
    expect(says(view)).toContain(`Why: ${LETTER}`);
    expect(says(view)).toContain("It goes into your books on March 14, 2026.");
    expect(says(view)).toContain("More on its way to your bank");
    expect(
      view.queryByLabelText("Where does this go in your books?"),
    ).toBeNull();

    answers.review = reviewed({ payouts: [], months: [] });
    click(view, "Post this payout");
    await view.findByText("The payout was posted");
    const commandId = sent.mock.calls[0]?.[0].commandId;
    expect(z.uuid().safeParse(commandId).success).toBe(true);
    expect(sent.mock.calls).toStrictEqual([
      [
        {
          legalEntityId: ENTITY,
          payout,
          reason: LETTER,
          previewSha256: SHA,
          commandId,
        },
      ],
    ]);
    expect(view.queryByRole("form", { name: /^Whose money/u })).toBeNull();
    await waitFor(() => {
      expect(document.activeElement?.textContent).toBe("Payouts to your bank");
    });
  });

  it("says each reason why it can't be posted, and lets the person change it", async () => {
    answers.check = checked(
      refusing(
        { reason: "shares_differ", difference: -500 },
        { reason: "fund_unknown", fundId: MEALS },
        { reason: "bank_balance_reconciled", until: "2026-03-31" },
      ),
    );
    const view = await checkedPayout();
    await view.findByText("This can’t be posted yet");
    expect(says(view)).toContain(
      "The parts don’t add up to the payout. The difference is -$5.00.",
    );
    expect(says(view)).toContain(`School meals: ${ENTRY_REFUSED.fund_unknown}`);
    expect(says(view)).toContain(
      "Its bank account is already reconciled to March 31, 2026.",
    );
    expect(view.queryByRole("button", { name: "Post this payout" })).toBeNull();
    click(view, "Change it");
    expect(view.getByLabelText(HOW)).toMatchObject({ value: LETTER });
    await waitFor(() => {
      expect(document.activeElement).toBe(view.getByLabelText("Clean water"));
    });
  });

  it("has true words for every reason", async () => {
    answers.check = checked(
      refusing(...PREVIEW_REFUSALS.map((reason) => ({ reason }))),
    );
    const view = await checkedPayout();
    const title = await view.findByText("This can’t be posted yet");

    const items = [...(title.parentElement?.querySelectorAll("li") ?? [])].map(
      ({ textContent }) => textContent,
    );

    expect(items).toHaveLength(new Set(PREVIEW_REFUSALS).size);
    expect(
      items.filter((words, place) => items.indexOf(words) !== place),
    ).toStrictEqual([]);

    for (const words of items) {
      expect(words).not.toMatch(CODES);
      expect(words).not.toMatch(/points above|One of their dates/u);
      expect(words).not.toBe("Asym can’t post this payout now.");
      expect(words.length).toBeGreaterThan(30);
    }
  });

  it("asks where a payout of a closed month goes, and checks it again with the answer", async () => {
    const choosing = {
      ...READY,
      state: "choose" as const,
      reason: "several_ways" as const,
      treatment: null,
      treatments: ["first_open_month" as const, "reopen_own_month" as const],
      firstOpenMonth: "2026-04-01",
    };

    answers.check = checked({
      payout: { ...PREVIEW.payout, state: "choose", accountingDate: null },
      recorded: [],
      decision: choosing,
      previewSha256: null,
    });
    const view = await checkedPayout();
    expect(says(view)).toContain(
      "This month is hard closed. Choose where its payouts go.",
    );
    expect(view.queryByRole("button", { name: "Post this payout" })).toBeNull();
    answers.check = checked({
      payout: { ...PREVIEW.payout, accountingDate: "2026-04-01" },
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
    await view.findByRole("button", { name: "Post this payout" });
    expect(asked.mock.lastCall?.[0].payout.treatment).toBe("first_open_month");
    expect(says(view)).toContain("It goes into your books on April 1, 2026.");
    click(view, "Post this payout");
    await view.findByText("The payout was posted");
    expect(sent.mock.lastCall?.[0].payout.treatment).toBe("first_open_month");
  });

  it("asks to check it again when something changed", async () => {
    const view = await checkedPayout();
    answers.post = json(
      { code: "stale", error: BY_HAND_CHANGED },
      { status: 409 },
    );
    click(view, "Post this payout");
    await view.findByText("The payout wasn’t posted");
    expect(says(view)).toContain(BY_HAND_CHANGED);
    click(view, "Check again");
    await view.findByRole("button", { name: "Post this payout" });
    expect(asked).toHaveBeenCalledTimes(2);
  });

  it("sends the same command again when the answer was lost", async () => {
    const view = await checkedPayout();
    answers.post = lost;
    click(view, "Post this payout");
    await view.findByText("The payout isn’t confirmed");
    answers.post = applied;
    click(view, "Post this payout");
    await view.findByText("The payout was posted");
    const [first, second] = sent.mock.calls.map(([body]) => body.commandId);
    expect(first).toBe(second);
  });

  it("stops saying an earlier try may have gone through after a definite refusal, and sends a new command after checking again", async () => {
    const view = await checkedPayout();
    answers.post = lost;
    click(view, "Post this payout");
    await view.findByText("The payout isn’t confirmed");
    answers.post = json(
      { code: "stale", error: BY_HAND_CHANGED },
      { status: 409 },
    );
    click(view, "Post this payout");
    await view.findByText("The payout wasn’t posted");
    expect(says(view)).toContain(BY_HAND_CHANGED);
    expect(view.queryByText("The payout isn’t confirmed")).toBeNull();
    expect(
      view.queryByText("An earlier try may still have gone through."),
    ).toBeNull();
    answers.check = checked({ previewSha256: "b".repeat(64) });
    answers.post = applied;
    click(view, "Check again");
    fireEvent.click(
      await view.findByRole("button", { name: "Post this payout" }),
    );
    await view.findByText("The payout was posted");

    const [first, second, third] = sent.mock.calls.map(
      ([body]) => body.commandId,
    );

    expect(second).toBe(first);
    expect(third).not.toBe(first);
  });

  it("keeps the first command after a lost try when another check gives a different result", async () => {
    const view = await checkedPayout();
    answers.post = lost;
    click(view, "Post this payout");
    await view.findByText("The payout isn’t confirmed");
    answers.check = checked({ previewSha256: "b".repeat(64) });
    click(view, "Change it");
    click(view, "Check payout");
    await checking(view);
    click(view, "Post this payout");
    await view.findByText("The payout isn’t confirmed");
    answers.check = checked({ previewSha256: "c".repeat(64) });
    answers.post = json({
      outcome: "exact_replay",
      legalEntityId: ENTITY,
      releaseId: "release-four",
      sequence: 4,
    });
    click(view, "Change it");
    click(view, "Check payout");
    await checking(view);
    click(view, "Post this payout");
    await view.findByText("The payout was already posted");
    const [first, second, third] = sent.mock.calls;
    expect(second).toStrictEqual(first);
    expect(third).toStrictEqual(first);
  });

  it("keeps the first command when the step is closed and opened again after a lost try", async () => {
    const view = await checkedPayout();
    answers.post = lost;
    click(view, "Post this payout");
    await view.findByText("The payout isn’t confirmed");
    click(view, "Cancel");
    await settling(view);
    await choose(view, "Add another fund", "School meals");
    write(view, HOW, LETTER);
    answers.post = json({
      outcome: "exact_replay",
      legalEntityId: ENTITY,
      releaseId: "release-four",
      sequence: 4,
    });
    click(view, "Check payout");
    await checking(view);
    click(view, "Post this payout");
    await view.findByText("The payout was already posted");
    const [first, second] = sent.mock.calls.map(([body]) => body.commandId);
    expect(second).toBe(first);
  });

  it("offers the saved request when the payout is no longer waiting after a lost answer", async () => {
    const view = await checkedPayout();
    answers.post = lost;
    click(view, "Post this payout");
    await view.findByText("The payout isn’t confirmed");
    click(view, "Cancel");
    await settling(view);
    await choose(view, "Add another fund", "School meals");
    write(view, HOW, LETTER);
    answers.post = json({
      outcome: "exact_replay",
      legalEntityId: ENTITY,
      releaseId: "release-four",
      sequence: 4,
    });
    answers.check = json(
      { code: "stale", error: BY_HAND_CHANGED },
      { status: 409 },
    );
    click(view, "Check payout");
    fireEvent.click(
      await view.findByRole("button", {
        name: "Try the original posting again",
      }),
    );
    await view.findByText("The payout was already posted");
    const [first, second] = sent.mock.calls.map(([body]) => body.commandId);
    expect(second).toBe(first);
    expect(sent.mock.calls[1]).toEqual(sent.mock.calls[0]);
  });

  it("goes back to the list without posting anything", async () => {
    const view = await divided();
    click(view, "Cancel");
    await view.findByRole("button", { name: /^Say whose money it is/u });
    expect(sent).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(document.activeElement?.textContent).toBe("Payouts to your bank");
    });
  });

  it("starts back at the first page after posting a payout from a later page", async () => {
    const secondFact = "11111111-1111-4111-8111-000000000002";
    let settled = false;

    const firstPage: PayoutReview = {
      ...REVIEW,
      stoppedBy: "payouts",
      nextAfter: FACT,
      payouts: [WAITING],
    };

    const secondPage: PayoutReview = {
      ...REVIEW,
      payouts: [{ ...WAITING, factId: secondFact, payoutId: "po_2" }],
    };

    answers.review = (init) => {
      const body = init
        ? z
            .object({ after: z.string().nullable() })
            .parse(JSON.parse(z.string().parse(init.body)))
        : null;

      if (body?.after === FACT) {
        return json({
          state: "found",
          review: settled ? { ...REVIEW, payouts: [] } : secondPage,
        })();
      }

      return json({ state: "found", review: firstPage })();
    };

    answers.post = () => {
      settled = true;

      return applied();
    };

    const view = mount();
    click(
      view,
      await view
        .findByRole("button", { name: "Next payouts" })
        .then(() => "Next payouts"),
    );
    fireEvent.click(
      await view.findByRole("button", { name: /^Say whose money it is/u }),
    );
    await choose(view, "Add another fund", "School meals");
    write(view, HOW, LETTER);
    click(view, "Check payout");
    await checking(view);
    click(view, "Post this payout");
    await view.findByText("The payout was posted");
    await waitFor(() => {
      expect(says(view)).not.toContain("No payouts to release.");
    });
    expect(
      view.getByRole("button", { name: /^Say whose money it is/u }),
    ).toBeTruthy();
  });

  it("clears the posted notice when changing month, changing page, or starting a regular release", async () => {
    const ready: ReviewedPayout = {
      ...WAITING,
      factId: "11111111-1111-4111-8111-000000000009",
      payoutId: "po_ready",
      state: "in",
      reason: null,
      waits: [],
      byHand: null,
      accountingDate: LEFT_ON,
    };

    const twoMonths: PayoutReview = {
      ...REVIEW,
      stoppedBy: "payouts",
      nextAfter: FACT,
      months: [
        { monthStart: "2026-03-01", state: "open", payouts: 2 },
        { monthStart: "2026-04-01", state: "open", payouts: 1 },
      ],
      payouts: [WAITING, ready],
      reviewSha256: SHA,
      recorded: PREVIEW.recorded,
    };

    answers.review = reviewed(twoMonths);
    const view = await checkedPayout();
    click(view, "Post this payout");
    await view.findByText("The payout was posted");

    click(view, "Next payouts");
    await waitFor(() => {
      expect(view.queryByText("The payout was posted")).toBeNull();
    });

    fireEvent.click(
      await view.findByRole("button", { name: /^Say whose money it is/u }),
    );
    await choose(view, "Add another fund", "School meals");
    write(view, HOW, LETTER);
    click(view, "Check payout");
    await checking(view);
    click(view, "Post this payout");
    await view.findByText("The payout was posted");

    await choose(view, "Month of the payouts", "April 2026: 1 payout step");
    await waitFor(() => {
      expect(view.queryByText("The payout was posted")).toBeNull();
    });

    fireEvent.click(
      await view.findByRole("button", { name: /^Say whose money it is/u }),
    );
    await choose(view, "Add another fund", "School meals");
    write(view, HOW, LETTER);
    click(view, "Check payout");
    await checking(view);
    click(view, "Post this payout");
    await view.findByText("The payout was posted");

    click(view, "Next: how it will be recorded");
    await waitFor(() => {
      expect(view.queryByText("The payout was posted")).toBeNull();
    });
  });

  it.each(["opening_holds_less", "amount_differs", "balance_differs"] as const)(
    "offers the by-hand step alone for %s",
    async (reason) => {
      answers.review = reviewed({
        payouts: [
          {
            ...WAITING,
            reason,
            byHand: { because: reason, known: [] },
            waits: [],
          },
        ],
      });
      const view = mount();
      await view.findByRole("button", { name: /^Say whose money it is/u });
      expect(says(view)).not.toContain("Contact support");
    },
  );

  it.each(["movement_not_ready", "dispute_above_gift"] as const)(
    "leads to the gift first when it waits next to %s",
    async (reason) => {
      answers.review = reviewed({
        payouts: [
          {
            ...WAITING,
            byHand: null,
            waits: [
              { reason, count: 1, amount: 2000 },
              { reason: "gift_not_released", count: 1, amount: 9700 },
            ],
          },
        ],
      });
      const view = mount();
      await view.findByText(/1 gift isn’t released yet/u);
      expect(says(view)).toContain("Your team releases gifts");
      expect(says(view)).not.toContain("Nothing for your team to do");
    },
  );

  it("explains why Asym can't work out a by-hand payout without saying nothing to do or that the team can't settle it", async () => {
    const reversalCrossing: ReviewedPayout = {
      ...WAITING,
      factId: "11111111-1111-4111-8111-000000000011",
      payoutId: "po_rev",
      event: "payout_left",
      amount: -5000,
      reversesPayoutId: "po_old",
      reason: "payout_crosses_the_opening",
      waits: [],
      byHand: { because: "payout_crosses_the_opening", known: [] },
    };

    const returnCrossing: ReviewedPayout = {
      ...WAITING,
      factId: "11111111-1111-4111-8111-000000000012",
      payoutId: "po_ret",
      event: "payout_returned",
      reason: "payout_crosses_the_opening",
      waits: [],
      byHand: { because: "payout_crosses_the_opening", known: [] },
    };

    const unknownKind: ReviewedPayout = {
      ...WAITING,
      factId: "11111111-1111-4111-8111-000000000013",
      payoutId: "po_unk",
      reason: "payout_unknown_kind",
      waits: [],
      byHand: { because: "payout_unknown_kind", known: [] },
    };

    const movementWaits: ReviewedPayout = {
      ...WAITING,
      factId: "11111111-1111-4111-8111-000000000014",
      payoutId: "po_mov",
      reason: "movements_waiting",
      waits: [
        { reason: "movement_not_ready", count: 1, amount: 1000 },
        { reason: "before_the_opening", count: 1, amount: 1000 },
      ],
      byHand: { because: "movements_waiting", known: [] },
    };

    const notByHand: ReviewedPayout = {
      ...unknownKind,
      factId: "11111111-1111-4111-8111-000000000015",
      payoutId: "po_auto",
      byHand: null,
    };

    answers.review = reviewed({
      payouts: [reversalCrossing, returnCrossing, unknownKind, movementWaits],
    });
    const view = mount();
    await view.findByText(
      /Asym counts the payout it takes back as in your bank before your books opened/u,
    );
    expect(says(view)).toContain(
      "Asym counts this payout as in your bank before your books opened, but it came back after that",
    );
    expect(says(view)).not.toContain("Nothing for your team to do.");
    expect(says(view)).not.toContain("Your team can’t settle this.");
    expect(
      view.getAllByRole("button", { name: /^Say whose money it is/u }),
    ).toHaveLength(4);

    cleanup();
    client.clear();
    answers.review = reviewed({ payouts: [notByHand] });
    const automatic = mount();
    await automatic.findByText(/Your team can’t settle this\./u);
  });

  it("hides Post and shows the check problem once when re-checking a month choice fails", async () => {
    const choosing = {
      ...READY,
      state: "choose" as const,
      reason: "several_ways" as const,
      treatment: null,
      treatments: ["first_open_month" as const, "reopen_own_month" as const],
      firstOpenMonth: "2026-04-01",
    };

    let checks = 0;

    answers.check = () => {
      checks += 1;

      if (checks === 1) {
        return checked({
          payout: { ...PREVIEW.payout, state: "choose", accountingDate: null },
          recorded: [],
          decision: choosing,
          previewSha256: null,
        })();
      }

      if (checks === 2) {
        return checked({
          payout: { ...PREVIEW.payout, accountingDate: "2026-04-01" },
          decision: {
            ...choosing,
            state: "ready",
            reason: null,
            treatment: "first_open_month",
          },
        })();
      }

      return json({ code: "stale", error: BY_HAND_CHANGED }, { status: 409 })();
    };

    const view = await checkedPayout();
    await choose(
      view,
      "Where does this go in your books?",
      "The first day of the first open month, April 2026",
    );
    await view.findByRole("button", { name: "Post this payout" });
    await choose(
      view,
      "Where does this go in your books?",
      "Its own month, once a person reopens it",
    );
    await expect(view.findAllByText(BY_HAND_CHANGED)).resolves.toHaveLength(1);
    expect(view.queryByRole("button", { name: "Post this payout" })).toBeNull();
    expect(
      view.getByRole("combobox", { name: "Where does this go in your books?" })
        .textContent,
    ).toContain("Its own month, once a person reopens it");
    expect(says(view)).not.toContain(
      "It goes into your books on April 1, 2026.",
    );
  });

  it("shows Checking and hides the old date and lines while a new month choice is being checked", async () => {
    const choosing = {
      ...READY,
      state: "choose" as const,
      reason: "several_ways" as const,
      treatment: null,
      treatments: ["first_open_month" as const, "reopen_own_month" as const],
      firstOpenMonth: "2026-04-01",
    };

    const pending = Promise.withResolvers<Response>();
    let checks = 0;

    answers.check = () => {
      checks += 1;

      if (checks === 1) {
        return checked({
          payout: { ...PREVIEW.payout, state: "choose", accountingDate: null },
          recorded: [],
          decision: choosing,
          previewSha256: null,
        })();
      }

      if (checks === 2) {
        return checked({
          payout: { ...PREVIEW.payout, accountingDate: "2026-04-01" },
          decision: {
            ...choosing,
            state: "ready",
            reason: null,
            treatment: "first_open_month",
          },
        })();
      }

      return pending.promise;
    };

    const view = await checkedPayout();
    await choose(
      view,
      "Where does this go in your books?",
      "The first day of the first open month, April 2026",
    );
    await view.findByRole("button", { name: "Post this payout" });
    await choose(
      view,
      "Where does this go in your books?",
      "Its own month, once a person reopens it",
    );
    await view.findByText("Checking…");
    expect(
      view.getByRole("combobox", { name: "Where does this go in your books?" })
        .textContent,
    ).toContain("Its own month, once a person reopens it");
    expect(says(view)).not.toContain(
      "It goes into your books on April 1, 2026.",
    );
    expect(view.queryByRole("button", { name: "Post this payout" })).toBeNull();
    pending.resolve(
      Response.json({
        state: "found",
        preview: {
          ...PREVIEW,
          payout: { ...PREVIEW.payout, state: "waits", accountingDate: null },
          recorded: [],
          decision: {
            ...choosing,
            state: "waits",
            reason: "month_must_be_reopened",
            treatment: "reopen_own_month",
          },
          previewSha256: null,
        },
      }),
    );
    await waitFor(() => {
      expect(view.queryByText("Checking…")).toBeNull();
    });
  });

  it("tells who can choose a closed month and hides the choice when the person may not", async () => {
    const choosing = {
      ...READY,
      state: "choose" as const,
      reason: "several_ways" as const,
      treatment: null,
      treatments: ["first_open_month" as const, "reopen_own_month" as const],
      firstOpenMonth: "2026-04-01",
    };

    const parsed = payoutPreviewRow.safeParse({
      outcome: "found",
      legal_entity_id: ENTITY,
      may_choose: false,
      refusals: [],
      blocks: [],
      payout: {
        fact_id: FACT,
        payout_id: "po_1",
        event: "payout_left",
        undoes: null,
        amount: 11_700,
        state: "choose",
        happened_on: LEFT_ON,
        accounting_date: null,
      },
      recorded: [],
      decision: {
        state: "choose",
        reason: "several_ways",
        treatment: null,
        treatments: ["first_open_month", "reopen_own_month"],
        first_open_month: "2026-04-01",
      },
      review_sha256: null,
    });

    expect(parsed.success && "mayChoose" in parsed.data).toBe(true);

    answers.check = json({
      state: "found",
      preview: {
        ...PREVIEW,
        mayChoose: false,
        payout: { ...PREVIEW.payout, state: "choose", accountingDate: null },
        recorded: [],
        decision: choosing,
        previewSha256: null,
      },
    });
    const view = await checkedPayout();
    expect(says(view)).toContain(
      "This month is hard closed. Someone who may post to closed months chooses where its payouts go.",
    );
    expect(
      view.queryByRole("combobox", {
        name: "Where does this go in your books?",
      }),
    ).toBeNull();
  });

  it("hides the month choice after choice_needs_permission or a permanent refusal", async () => {
    const choosing = {
      ...READY,
      state: "choose" as const,
      reason: "several_ways" as const,
      treatment: null,
      treatments: ["first_open_month" as const, "reopen_own_month" as const],
      firstOpenMonth: "2026-04-01",
    };

    answers.check = checked({
      payout: { ...PREVIEW.payout, state: "choose", accountingDate: null },
      recorded: [],
      decision: choosing,
      previewSha256: null,
    });
    const view = await checkedPayout();
    answers.check = json({
      state: "found",
      preview: {
        ...PREVIEW,
        mayChoose: false,
        payout: { ...PREVIEW.payout, state: "waits", accountingDate: null },
        ...refusing({ reason: "choice_needs_permission" }),
        decision: {
          ...choosing,
          state: "waits",
          reason: "choice_needs_permission",
          treatment: null,
        },
      },
    });
    await choose(
      view,
      "Where does this go in your books?",
      "The first day of the first open month, April 2026",
    );
    await view.findByText(/You can’t choose where these payouts go/u);
    expect(
      view.queryByRole("combobox", {
        name: "Where does this go in your books?",
      }),
    ).toBeNull();

    cleanup();
    client.clear();
    answers.check = checked({
      payout: { ...PREVIEW.payout, state: "waits", accountingDate: null },
      ...refusing({ reason: "payout_counted" }),
      decision: choosing,
    });
    const blocked = await checkedPayout();
    await blocked.findByText(
      /Another payout in your books already counts on this one/u,
    );
    expect(
      blocked.queryByRole("combobox", {
        name: "Where does this go in your books?",
      }),
    ).toBeNull();
    expect(says(blocked)).not.toContain("Choose where its payouts go.");
  });

  it("locks the form fields while a payout check is in flight", async () => {
    const pending = Promise.withResolvers<Response>();
    answers.check = () => pending.promise;
    const view = await divided();
    click(view, "Check payout");
    await view.findByRole("button", { name: "Checking…" });
    expect(
      view.getByLabelText("Clean water").closest("[inert]"),
    ).not.toBeNull();
    expect(view.getByLabelText(HOW).closest("[inert]")).not.toBeNull();
    pending.resolve(Response.json({ state: "found", preview: PREVIEW }));
    await checking(view);
  });

  it("keeps visible focus on the payout total when jumping from the error summary", async () => {
    const view = await settling();
    click(view, "Check payout");
    fireEvent.click(
      await view.findByRole("link", { name: /Divide the whole payout/u }),
    );
    const focused = document.activeElement;
    expect(focused?.tagName).toBe("P");
    expect(focused?.className).toContain("focus-visible:ring-");
  });

  it("knows policy_not_confirmed across release hold schemas and shows what to do", async () => {
    const hold = {
      cause: "account",
      reason: "policy_not_confirmed",
      accountRole: "processor_clearing",
    };

    expect(releaseHeldSchema.safeParse(hold).success).toBe(true);
    expect(
      releaseBlockedRow.safeParse({
        outcome: "blocked",
        reason: "policy_not_confirmed",
      }).success,
    ).toBe(true);

    const parsed = payoutPreviewRow.safeParse({
      outcome: "found",
      legal_entity_id: ENTITY,
      may_choose: true,
      refusals: [],
      blocks: [
        {
          cause: "account",
          reason: "policy_not_confirmed",
          role: "processor_clearing",
        },
      ],
      payout: {
        fact_id: FACT,
        payout_id: "po_1",
        event: "payout_taken_back",
        undoes: "payout_left",
        amount: 11_700,
        state: "held",
        happened_on: LEFT_ON,
        accounting_date: LEFT_ON,
      },
      recorded: [],
      decision: null,
      review_sha256: null,
    });

    expect(parsed.success).toBe(true);

    for (const blocked of [
      RELEASE_BLOCKED,
      COST_RELEASE_BLOCKED,
      PAYOUT_RELEASE_BLOCKED,
      REFUND_RELEASE_BLOCKED,
    ]) {
      expect(blocked.policy_not_confirmed).toContain(
        "Confirm the rules for your books first",
      );
    }

    answers.check = json({
      state: "found",
      preview: {
        ...PREVIEW,
        ...UNDOING,
        blocks: [hold],
        recorded: [],
        decision: null,
        previewSha256: null,
      },
    });
    const view = await takingBack();
    expect(says(view)).toContain(
      "For money on its way from the payment processor: Confirm the rules for your books first, under “How your books record gifts”.",
    );
    expect(view.queryByRole("button", { name: "Take it back" })).toBeNull();
  });

  it("leads the person to release an unreleased fee first when one waits next to other transactions", async () => {
    answers.review = reviewed({
      payouts: [
        {
          ...WAITING,
          byHand: null,
          waits: [
            { reason: "not_in_giving", count: 1, amount: 2000 },
            { reason: "cost_not_released", count: 1, amount: -200 },
          ],
        },
      ],
    });
    const waiting = mount();
    await waiting.findByText(/1 fee isn’t released yet, -\$2\.00/u);
    expect(says(waiting)).toContain(
      "1 fee isn’t released yet, -$2.00. Your team releases fees under “Processing fees”.",
    );
    expect(
      waiting.queryByRole("button", { name: /^Say whose money it is/u }),
    ).toBeNull();

    cleanup();
    client.clear();
    answers.review = reviewed();
    answers.check = checked(refusing({ reason: "release_first" }));
    const view = await checkedPayout();
    await view.findByText("This can’t be posted yet");
    expect(says(view)).toContain("processing fee");
    expect(view.queryByRole("button", { name: "Post this payout" })).toBeNull();
  });

  it("hides the month choice instead of showing a raw key after a closed month is reopened", async () => {
    const choosing = {
      ...READY,
      state: "choose" as const,
      reason: "several_ways" as const,
      treatment: null,
      treatments: ["first_open_month" as const, "reopen_own_month" as const],
      firstOpenMonth: "2026-04-01",
    };

    let checks = 0;

    answers.check = () => {
      checks += 1;

      if (checks === 1) {
        return checked({
          payout: { ...PREVIEW.payout, state: "choose", accountingDate: null },
          recorded: [],
          decision: choosing,
          previewSha256: null,
        })();
      }

      if (checks === 2) {
        return checked({
          payout: { ...PREVIEW.payout, accountingDate: "2026-04-01" },
          decision: {
            ...choosing,
            state: "ready",
            reason: null,
            treatment: "first_open_month",
          },
        })();
      }

      return checked({
        payout: { ...PREVIEW.payout, accountingDate: LEFT_ON },
        decision: READY,
      })();
    };

    const view = await checkedPayout();
    await choose(
      view,
      "Where does this go in your books?",
      "The first day of the first open month, April 2026",
    );
    answers.post = json(
      { code: "stale", error: BY_HAND_CHANGED },
      { status: 409 },
    );
    click(
      view,
      await view
        .findByRole("button", { name: "Post this payout" })
        .then(() => "Post this payout"),
    );
    click(
      view,
      await view
        .findByRole("button", { name: "Check again" })
        .then(() => "Check again"),
    );
    await view.findByRole("button", { name: "Post this payout" });
    expect(
      view.queryByRole("combobox", {
        name: "Where does this go in your books?",
      }),
    ).toBeNull();
    expect(says(view)).not.toContain("first_open_month");
  });

  it("doesn't say the parts add up or pre-fill a new fund while an amount can't be read", async () => {
    const view = await settling();
    write(view, "Clean water", "117.00");
    write(view, "A missionary’s fund", "12.025");
    expect(says(view)).not.toContain("add up");
    await choose(view, "Add another fund", "School meals");
    expect(view.getByLabelText("School meals")).toMatchObject({ value: "" });
  });

  it("focuses a newly added fund and returns focus to a present field on Change it", async () => {
    answers.review = reviewed({
      payouts: [
        {
          ...WAITING,
          reason: "payout_crosses_the_opening",
          waits: [],
          byHand: { because: "payout_crosses_the_opening", known: [] },
        },
      ],
    });

    const view = render(
      <QueryClientProvider client={client}>
        <PayoutReleases
          legalEntityId={ENTITY}
          funds={[fundOf(WATER, "Clean water")]}
          canManage={true}
        />
      </QueryClientProvider>,
    );

    fireEvent.click(
      await view.findByRole("button", { name: /^Say whose money it is/u }),
    );
    await choose(view, "Add a fund", "Clean water");
    await waitFor(() => {
      expect(document.activeElement).toBe(view.getByLabelText("Clean water"));
    });
    write(view, HOW, LETTER);
    click(view, "Check payout");
    await checking(view);
    click(view, "Change it");
    await waitFor(() => {
      expect(document.activeElement).toBe(view.getByLabelText("Clean water"));
    });

    cleanup();
    client.clear();
    answers.review = reviewed();
    const withKnown = await settling();
    await choose(withKnown, "Add another fund", "School meals");
    await waitFor(() => {
      expect(document.activeElement).toBe(
        withKnown.getByLabelText("School meals"),
      );
    });
  });
});

describe("AL-3702: a step that a person posted can be taken back", () => {
  it.each(BY_HAND_CAUSES)(
    "says why a person had to settle it (%s)",
    async (because) => {
      answers.entry = entryOf({ because });
      const view = await opening();
      expect(says(view)).toContain(
        "Someone on your team said whose money this is, because Asym couldn’t work it out by itself.",
      );
      expect(says(view)).not.toContain(ENTRY_REFUSED.entry_from_source);
      expect(says(view)).not.toMatch(CODES);
    },
  );

  it("checks what it takes back, posts it, and shows the entry again", async () => {
    answers.check = checked(UNDOING);
    const view = await takingBack();
    expect(asked.mock.calls).toStrictEqual([
      [
        {
          legalEntityId: ENTITY,
          payout: { factId: FACT, treatment: null, takeBack: true },
        },
      ],
    ]);
    expect(says(view)).toContain(
      "Taken back: Payout left your payment processor, $117.00",
    );
    answers.entry = entryOf({ takeBack: null, takenBackEntryId: UNDO_ENTRY });
    click(view, "Take it back");
    await view.findByText("The payout step was taken back");
    await view.findByText("This step was taken back.");
    expect(sent.mock.lastCall?.[0]).toMatchObject({
      payout: { factId: FACT, takeBack: true },
      previewSha256: SHA,
      reason: "It was another agency.",
    });
    expect(
      view.getByRole("button", { name: "Open the entry that took it back" }),
    ).toBeTruthy();
    expect(view.queryByRole("button", { name: "Take it back" })).toBeNull();
    click(view, "Back to all entries");
    await expect(view.findByText("Taken back")).resolves.toBeTruthy();
  });

  it("leads from the entry that took a step back to the step", async () => {
    answers.entry = {
      ...entryOf(
        {
          byHand: false,
          because: null,
          takeBack: null,
          undoesEntryId: STEP_ENTRY,
        },
        "payout_taken_back",
      ),
      entryId: UNDO_ENTRY,
    };
    const view = await opening();
    expect(says(view)).toContain(
      "This took back a step of a payout. The step waits again under “Payouts to your bank”",
    );
    expect(
      view.getByRole("link", { name: "A payout step, taken back, $117.00" }),
    ).toBeTruthy();
    answers.entry = entryOf();
    click(view, "Open the entry it took back");
    await expect(
      view.findByText("Left your payment processor"),
    ).resolves.toBeTruthy();
  });

  it.each(TAKE_BACK_PROBLEMS)(
    "says why a step can't be taken back now (%s)",
    async (takeBackProblem) => {
      answers.entry = entryOf({ takeBack: null, takeBackProblem });
      const view = await opening();
      expect(says(view)).toMatch(/(?:first|taken back)\./u);
      expect(says(view)).not.toMatch(CODES);
      expect(view.queryByRole("button", { name: "Take it back" })).toBeNull();
    },
  );

  it("offers it to no one who may not post entries, and not while the books wait for their check", async () => {
    const reader = await opening(false);
    expect(reader.queryByRole("button", { name: "Take it back" })).toBeNull();
    cleanup();
    client.clear();
    answers.bookCheck = json({ state: "found", check: HELD_BOOKS });
    const view = await opening();
    const button = await view.findByRole("button", { name: "Take it back" });
    await waitFor(() => {
      expect(button.getAttribute("aria-disabled")).toBe("true");
    });
  });

  it("explains a retired bank account on take-back without pointing to Bank reconciliation", async () => {
    answers.check = checked({
      ...UNDOING,
      ...refusing({ reason: "bank_account_retired" }),
    });
    const view = await takingBack();
    await view.findByText("This can’t be posted yet");
    expect(says(view)).toContain("retired");
    expect(says(view)).not.toContain("Bank reconciliation");
  });

  it("waits for the fresh entry after taking a step back and never shows the stale Take it back button", async () => {
    answers.check = checked(UNDOING);
    const view = await takingBack();

    let finishRead!: (response: Response) => void;
    let reads = 0;

    answers.readEntry = () => {
      reads += 1;

      if (reads === 1) {
        return new Promise<Response>((resolve) => {
          finishRead = resolve;
        });
      }

      return json({
        entry: entryOf({ takeBack: null, takenBackEntryId: UNDO_ENTRY }),
      })();
    };

    click(view, "Take it back");
    await waitFor(() => {
      expect(reads).toBe(1);
    });
    expect(view.queryByText("The payout step was taken back")).toBeNull();

    finishRead(
      Response.json({
        entry: entryOf({ takeBack: null, takenBackEntryId: UNDO_ENTRY }),
      }),
    );
    await view.findByText("The payout step was taken back");
    expect(view.getByText("This step was taken back.")).toBeTruthy();
    expect(view.queryByRole("button", { name: "Take it back" })).toBeNull();
  });

  it("drops the stale cached entry if loading the fresh entry fails after taking a step back", async () => {
    answers.check = checked(UNDOING);
    const view = await takingBack();
    answers.readEntry = json(
      { code: "unavailable", error: "Down." },
      { status: 503 },
    );
    click(view, "Take it back");
    await view.findByText("The payout step was taken back");
    await view.findByText("This entry couldn’t load");
    expect(view.queryByRole("button", { name: "Take it back" })).toBeNull();
  });

  it("sends a new command when taking back a later booking after a lost take-back", async () => {
    const secondEntry = "ffffffff-0000-4000-8000-000000000009";
    answers.check = checked(UNDOING);
    const view = await takingBack();
    answers.post = lost;
    click(view, "Take it back");
    await view.findByText("Taking it back isn’t confirmed");
    click(view, "Cancel");
    await view.findByRole("heading", { name: /^Entry of/u });
    click(view, "Back to all entries");
    answers.entry = { ...entryOf(), entryId: secondEntry };
    fireEvent.click(
      await view.findByRole("button", { name: /^Open the entry of/u }),
    );
    await view.findByRole("heading", { name: /^Entry of/u });
    fireEvent.click(await view.findByRole("button", { name: "Take it back" }));
    write(view, WHY, "It was another agency.");
    answers.check = checked({ ...UNDOING, previewSha256: "b".repeat(64) });
    answers.post = applied;
    click(view, "Check");
    await checking(view, "Check what this takes back");
    click(view, "Take it back");
    await view.findByText("The payout step was taken back");
    const [first, second] = sent.mock.calls.map(([body]) => body.commandId);
    expect(second).not.toBe(first);
  });

  it("shows the true direction of a negative payout in the list, on the entry page, and when taking it back", async () => {
    answers.entry = {
      ...entryOf({ amount: -5000 }, "payout_arrived"),
      amountCents: 5000,
    };

    const view = render(
      <QueryClientProvider client={client}>
        <Entries chart={chart} canManage canDecide />
      </QueryClientProvider>,
    );

    await view.findByRole("button", { name: /^Open the entry of/u });
    expect(says(view)).toContain(
      "Your bank paid your payment processor, in release 4",
    );
    expect(says(view)).not.toContain("From a payout that arrived at your bank");

    click(view, /^Open the entry of/u);
    await view.findByRole("heading", { name: /^Entry of/u });
    expect(
      view.getByRole("link", {
        name: "Your bank paid your payment processor, -$50.00",
      }),
    ).toBeTruthy();
    expect(says(view)).not.toContain(
      "A payout that arrived at your bank of -$50.00",
    );

    click(view, "Take it back");
    await view.findByRole("heading", {
      name: "Take back: Your bank paid your payment processor, -$50.00",
    });
  });

  it.each(["payout_arrived", "payout_returned"] as const)(
    "doesn’t say a %s step resting on a by-hand payout can’t be changed here",
    async (event) => {
      answers.entry = entryOf(
        { byHand: false, because: null, takeBack: FACT, takeBackProblem: null },
        event,
      );
      const view = await opening();
      await view.findByRole("button", { name: "Take it back" });
      expect(says(view)).toContain(
        "This step rests on a payout step that someone on your team booked by hand.",
      );
      expect(says(view)).not.toContain(ENTRY_REFUSED.entry_from_source);
    },
  );

  it("names a reversal payout as well as a later step when later_step_booked stops take-back", async () => {
    answers.entry = entryOf({
      takeBack: null,
      takeBackProblem: "later_step_booked",
    });
    const view = await opening();
    expect(says(view)).toContain(
      "A later step of this payout, or of a payout that took it back, is in your books. Take that one back first.",
    );
  });
});
