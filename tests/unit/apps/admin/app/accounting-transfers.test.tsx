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

import { WAITS } from "../../../../../apps/admin/app/(app)/accounting/book-check-words";
import { Entries } from "../../../../../apps/admin/app/(app)/accounting/entries";
import { Restrictions } from "../../../../../apps/admin/app/(app)/accounting/restrictions";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";
import type { AccountingChart } from "../../../../../packages/api/src/admin/accounting/chart-answer";
import { ENTRY_REFUSED } from "../../../../../packages/api/src/admin/accounting/entries-answer";
import type {
  AccountingEntries,
  EntryDetail,
  EntryPreview,
} from "../../../../../packages/api/src/admin/accounting/entries-answer";
import { askedTransferSchema } from "../../../../../packages/api/src/admin/accounting/fund-transfers-answer";
import type {
  DonorRestrictions,
  Restriction,
} from "../../../../../packages/api/src/admin/accounting/restrictions-answer";
import type { DonorTermsSet } from "../../../../../packages/api/src/admin/accounting/terms-answer";
import { CHECKED_BOOKS, HELD_BOOKS } from "./accounting-book-check-fixture";
import { ACCOUNTS, ENTITY, NO_BOOKS } from "./accounting-chart-fixture";

const ROUTE = "/api/admin/accounting/fund-transfers";
const TODAY = "2026-06-10";
const WATER = "eeeeeeee-0000-4000-8000-000000000000";
const RELIEF = "eeeeeeee-0000-4000-8000-000000000001";
const BANK = "bbbbbbbb-0000-4000-8000-000000000000";
const MOVE = "aaaaaaaa-0000-4000-8000-000000000009";
const SHA = "a".repeat(64);
const WELLS = "b".repeat(64);
const PUMPS = "c".repeat(64);
const WHY = "Both asked for clean water in the north.";
const REASON = "Why does this money move?";

const fundOf = (fundId: string, name: string, isActive = true) => ({
  fundId,
  name,
  restrictionClass: "purpose_restricted" as const,
  isActive,
  holdsAddedFees: false,
});

const chart: AccountingChart = {
  ...NO_BOOKS,
  state: "native",
  today: TODAY,
  accounts: ACCOUNTS,
  funds: [fundOf(WATER, "Clean water"), fundOf(RELIEF, "Relief")],
  policy: { confirmed: true, notDecided: [] },
};

const wells: Restriction = {
  fundId: WATER,
  fundName: "Clean water",
  restrictionKey: WELLS,
  purpose: null,
  version: 1,
  restricted: true,
  endsBy: "purpose",
  endsOn: null,
  heldCents: 80_000,
  lowestCents: 80_000,
  firstOn: "2026-02-01",
  dueCount: 0,
  dueCents: 0,
  dueSince: null,
  waitsForRuleCents: 0,
  due: [],
};

const setOf = (
  fundId: string,
  fundName: string,
  termsKey: string,
  words: string,
  endsBy: "purpose" | "never" = "purpose",
): DonorTermsSet => ({
  fundId,
  fundName,
  fundState: "open",
  termsKey,
  towardMissionaries: false,
  words,
  wordsState: "shown",
  wordsKeptBack: false,
  waiting: [],
  decisions: [
    {
      version: 1,
      donorRestriction: "with_donor_restrictions",
      supportCondition: "unconditional",
      heldAs: "own",
      endsBy,
      endsOn: null,
      reason: "The page says so.",
      reasonKeptBack: false,
      decidedAt: "2026-02-01T10:00:00Z",
      decidedByName: "Ada Finance",
    },
  ],
});

const listOf = (restriction: Restriction): DonorRestrictions => ({
  legalEntityId: ENTITY,
  state: "native",
  today: TODAY,
  earlierExpense: "not_decided",
  dueCount: 0,
  dueCents: 0,
  restrictions: [restriction],
  more: false,
  beyondEvidenceCount: 0,
  beyondEvidence: [],
  setAsideCount: 0,
  setAside: [],
});

const lineOf = (
  ordinal: number,
  fundId: string,
  fundName: string,
  account: "bank" | "moved",
  side: "debit" | "credit",
) => ({
  ordinal,
  accountNumber: account === "bank" ? "1000" : "4950",
  accountName: account === "bank" ? "Bank account" : "Moved between Funds",
  fundId,
  fundName,
  restrictionKey: null,
  towardMissionary: false,
  evidence: null,
  donorRestriction:
    account === "bank"
      ? ("not_applicable" as const)
      : ("without_donor_restrictions" as const),
  expenseFunction: null,
  activityRegion: null,
  debitCents: side === "debit" ? 80_000 : null,
  creditCents: side === "credit" ? 80_000 : null,
});

const LINES: Pick<EntryPreview, "lines" | "funds"> = {
  lines: [
    lineOf(1, WATER, "Clean water", "moved", "debit"),
    lineOf(2, WATER, "Clean water", "bank", "credit"),
    lineOf(3, RELIEF, "Relief", "bank", "debit"),
    lineOf(4, RELIEF, "Relief", "moved", "credit"),
  ],
  funds: [
    {
      fundId: WATER,
      fundName: "Clean water",
      debitCents: 80_000,
      creditCents: 80_000,
    },
    {
      fundId: RELIEF,
      fundName: "Relief",
      debitCents: 80_000,
      creditCents: 80_000,
    },
  ],
};

const moved: EntryDetail = {
  ...LINES,
  legalEntityId: ENTITY,
  entryId: MOVE,
  entryDate: TODAY,
  entryKind: "ordinary",
  origin: "fund_transfer",
  amountCents: 80_000,
  reason: WHY,
  reference: null,
  correction: null,
  correctsEntryId: null,
  source: null,
  correctedBy: null,
  postedAt: "2026-06-10T10:00:00Z",
  postedByName: "Ada Finance",
  contentSha256: SHA,
};

const {
  lines: _,
  funds: __,
  correctedBy: ___,
  contentSha256: ____,
  legalEntityId: _____,
  ...listed
} = moved;

const entries: AccountingEntries = {
  legalEntityId: ENTITY,
  state: "native",
  today: TODAY,
  activityLocation: "not_decided",
  rolesByHand: [],
  entries: [{ ...listed, correctedByEntryId: null, expenses: [] }],
  more: false,
};

type Answer = () => Promise<Response>;

const json =
  (...answer: Parameters<typeof Response.json>): Answer =>
  () =>
    Promise.resolve(Response.json(...answer));

const lost: Answer = () => Promise.reject(new TypeError("Failed to fetch"));

const preview = (refusals: Partial<EntryPreview["refusals"][number]>[] = []) =>
  json({
    state: "found",
    preview: {
      ...LINES,
      previewSha256: SHA,
      amountCents: 80_000,
      refusals: refusals.map((refusal) => ({
        line: null,
        fundId: null,
        entryId: null,
        amountCents: null,
        ...refusal,
      })),
    },
  });

const termsWith = (...sets: DonorTermsSet[]) =>
  json({
    state: "found",
    terms: {
      legalEntityId: ENTITY,
      waitingSince: null,
      sets,
      otherWaiting: [],
    },
  });

const restrictionsWith = (extra: Partial<Restriction> = {}) =>
  json({ state: "found", restrictions: listOf({ ...wells, ...extra }) });

const usual = {
  loans: json({
    state: "found",
    legalEntityId: ENTITY,
    openingEntryId: null,
    unpaired: [],
    suggestions: [],
    loans: [
      {
        loanId: MOVE,
        lenderId: WATER,
        lender: "Clean water",
        borrowerId: RELIEF,
        borrower: "Relief",
        dueOn: "2026-05-31",
        late: true,
        lentCents: 50_000,
        paidCents: 20_000,
        openCents: 30_000,
        entryIds: [MOVE],
        fromOpening: false,
      },
    ],
  }),
  restrictions: restrictionsWith(),
  terms: termsWith(
    setOf(WATER, "Clean water", WELLS, "Wells in the north"),
    setOf(RELIEF, "Relief", PUMPS, "Pumps for the north"),
    setOf(RELIEF, "Relief", SHA, "An endowment", "never"),
  ),
  preview: preview(),
  post: json({ outcome: "applied", legalEntityId: ENTITY, entryId: MOVE }),
  entry: json({ entry: moved }),
  entries: json({ state: "found", entries }),
  periods: json({ error: "No" }, { status: 503 }),
  bookCheck: json({ state: "found", check: CHECKED_BOOKS }),
};

const answers = { ...usual };

const bodySchema = z.looseObject({
  commandId: z.uuid().optional(),
  transfer: askedTransferSchema,
});

const matchedSchema = z.looseObject({ commandId: z.uuid() });

const matched = vi.fn<(pair: z.infer<typeof matchedSchema>) => void>();

const sent = vi.fn<(path: string, body: z.infer<typeof bodySchema>) => void>();

let client: QueryClient;

configure({ asyncUtilTimeout: 10_000 });

const reading = (url: string) => {
  if (url.startsWith(ROUTE)) {
    return answers.loans();
  }

  if (url.startsWith("/api/admin/accounting/restrictions")) {
    return answers.restrictions();
  }

  if (url.endsWith("/accounting/book-check")) {
    return answers.bookCheck();
  }

  if (url.endsWith("/accounting/terms")) {
    return answers.terms();
  }

  if (url.includes("/accounting/entries?")) {
    return answers.entries();
  }

  return url.includes("/accounting/entries/")
    ? answers.entry()
    : answers.periods();
};

beforeEach(() => {
  Object.assign(answers, usual);
  sent.mockReset();
  matched.mockReset();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    if (init?.method === "PUT") {
      matched(matchedSchema.parse(JSON.parse(z.string().parse(init.body))));

      return json({ outcome: "applied", loanId: MOVE })();
    }

    if (init?.method !== "POST") {
      return reading(url);
    }

    sent(
      url.slice(ROUTE.length),
      bodySchema.parse(JSON.parse(z.string().parse(init.body))),
    );

    return url.endsWith("/preview") ? answers.preview() : answers.post();
  });
});

afterEach(() => {
  cleanup();
  client.clear();
  vi.unstubAllGlobals();
});

const Page = { restrictions: Restrictions, entries: Entries };

const mount = (
  page: keyof typeof Page,
  { canManage = true, shown = chart } = {},
) => {
  const Shown = Page[page];

  return render(
    <QueryClientProvider client={client}>
      <Shown chart={shown} canManage={canManage} canDecide={false} />
    </QueryClientProvider>,
  );
};

type View = ReturnType<typeof mount>;

const click = (view: Pick<View, "getByRole">, name: string | RegExp) =>
  fireEvent.click(view.getByRole("button", { name }));

const type = (view: View, label: string, value: string) =>
  fireEvent.change(view.getByLabelText(label), { target: { value } });

const optionsOf = async (view: View, label: string) => {
  await act(async () => {
    fireEvent.click(view.getByLabelText(label));
  });

  return await within(document.body).findAllByRole("option");
};

async function pick(view: View, label: string, option: string) {
  const found = (await optionsOf(view, label)).find(
    ({ textContent }) => textContent === option,
  );

  if (!found) {
    throw new Error(`Expected ${option} in ${label}`);
  }

  await act(async () => {
    fireEvent.pointerDown(found);
    fireEvent.click(found);
  });
}

const ANY_ID: unknown = expect.any(String);

const TICK = /I compared what the donors of both funds asked for/u;

const MOVE_WELLS =
  "Move to another fund from Clean water, Gifts to the fund: Wells in the north";

const lending = async () => {
  const view = mount("entries");
  await view.findByText(WHY);
  click(view, "Move money between funds");
  await pick(view, "How should the money move?", "As a loan");
  await pick(view, "From fund", "Clean water");
  await pick(view, "To fund", "Relief");
  type(view, "Amount to move", "500");
  type(view, REASON, WHY);

  return view;
};

const movingWells = async (name: string | RegExp = MOVE_WELLS) => {
  const view = mount("restrictions");
  await view.findByText("Wells in the north");
  click(view, name);
  await view.findByLabelText("To fund");
  type(view, REASON, WHY);

  return view;
};

const asked = {
  entryDate: TODAY,
  entryKind: "ordinary",
  reason: WHY,
  reference: null,
  accountId: BANK,
  fromFundId: WATER,
  toFundId: RELIEF,
  restrictionKey: WELLS,
  amountCents: 80_000,
  sameTerms: true,
};

describe("AL-3702: moving money to another fund", () => {
  it.each([true, false])(
    "matches balances in the opening without a new transfer (suggested %s)",
    async (suggested) => {
      const pair = { lenderId: WATER, borrowerId: RELIEF, amountCents: 30_000 };
      answers.loans = json({
        state: "found",
        legalEntityId: ENTITY,
        openingEntryId: MOVE,
        loans: [],
        unpaired: [
          {
            side: "lender",
            fundId: WATER,
            name: "Clean water",
            amountCents: 30_000,
          },
          {
            side: "borrower",
            fundId: RELIEF,
            name: "Relief",
            amountCents: 30_000,
          },
        ],
        suggestions: suggested ? [pair] : [],
      });
      const view = mount("entries");
      await view.findByText("Loans still to match in the opening");

      expect(view.getByText(/A match can’t be undone/u)).toBeTruthy();

      if (suggested) {
        click(view, "Match $300.00 from Clean water to Relief");
      } else {
        await pick(view, "Fund that lent", "Clean water");
        await pick(view, "Fund that borrowed", "Relief");
        type(view, "Amount to match", "300");
        click(view, "Match loan");
      }

      await vi.waitFor(() =>
        expect(matched.mock.calls[0]?.[0]).toMatchObject({
          ...pair,
          legalEntityId: ENTITY,
          openingEntryId: MOVE,
        }),
      );
      expect(sent).not.toHaveBeenCalled();
    },
  );

  const openingLoan = (loanId: string) => ({
    loanId,
    lenderId: WATER,
    lender: "Clean water",
    borrowerId: RELIEF,
    borrower: "Relief",
    dueOn: null,
    late: false,
    lentCents: 20_000,
    paidCents: 0,
    openCents: 20_000,
    entryIds: [],
    fromOpening: true,
  });

  const openingList = (
    lent: number,
    borrowed: number,
    loans: ReturnType<typeof openingLoan>[],
  ) =>
    json({
      state: "found",
      legalEntityId: ENTITY,
      openingEntryId: MOVE,
      loans,
      suggestions: [],
      unpaired: [
        ...(lent
          ? [
              {
                fundId: WATER,
                name: "Clean water",
                side: "lender",
                amountCents: lent,
              },
            ]
          : []),
        ...(borrowed
          ? [
              {
                fundId: RELIEF,
                name: "Relief",
                side: "borrower",
                amountCents: borrowed,
              },
            ]
          : []),
      ],
    });

  const matchHalf = async (view: View) => {
    await pick(view, "Fund that lent", "Clean water");
    await pick(view, "Fund that borrowed", "Relief");
    type(view, "Amount to match", "200");
    click(view, "Match loan");
  };

  it("matches two equal parts once each and recognizes the refreshed list", async () => {
    const commands = new Set<string>();

    const refreshed = () => {
      const amountCents = 40_000 - commands.size * 20_000;
      answers.loans = openingList(amountCents, amountCents, []);
    };

    refreshed();
    matched.mockImplementation(({ commandId }) => {
      commands.add(commandId);
      refreshed();
    });
    const view = mount("entries");
    await view.findByText("Loans still to match in the opening");

    await matchHalf(view);
    await view.findByText("Clean water lent $200.00");
    await vi.waitFor(() =>
      expect(view.getByLabelText("Amount to match")).toHaveProperty(
        "value",
        "",
      ),
    );
    expect.soft(view.queryByText(/couldn’t load the change/u)).toBeNull();
    await matchHalf(view);
    await vi.waitFor(() => expect(matched).toHaveBeenCalledTimes(2));
    expect(commands.size).toBe(2);
    await view.findByText("No loans between funds yet.");
  });

  it("recognizes a lost answer once and takes focus back to the loan list after the last match", async () => {
    answers.loans = openingList(40_000, 40_000, []);
    matched
      .mockImplementationOnce(() => {
        answers.loans = openingList(20_000, 20_000, [openingLoan(BANK)]);
        throw new TypeError("Failed to fetch");
      })
      .mockImplementationOnce(() => {
        answers.loans = openingList(0, 0, [
          openingLoan(BANK),
          openingLoan(MOVE),
        ]);
      });

    const view = mount("entries");
    await view.findByText("Loans still to match in the opening");
    await matchHalf(view);
    await view.findByText("Clean water lent $200.00");
    await vi.waitFor(() =>
      expect(view.getByLabelText("Amount to match")).toHaveProperty(
        "value",
        "",
      ),
    );
    await view.findByText("Loan matched");
    await matchHalf(view);
    await vi.waitFor(() =>
      expect(view.queryByLabelText("Amount to match")).toBeNull(),
    );
    expect(matched).toHaveBeenCalledTimes(2);
    expect(matched.mock.calls[1]?.[0].commandId).not.toBe(
      matched.mock.calls[0]?.[0].commandId,
    );
    await vi.waitFor(() =>
      expect(document.activeElement).toBe(
        view.getByRole("heading", { name: "Loans between funds" }),
      ),
    );
    await view.findByText("Loan matched");
  });

  it("recognizes a new loan through concurrent matches and never flashes the stale list warning", async () => {
    const existing = openingLoan(WATER);
    const saved = openingLoan(MOVE);
    answers.loans = openingList(40_000, 40_000, [existing]);
    matched.mockImplementationOnce(() => {
      answers.loans = openingList(10_000, 20_000, [existing, saved]);
    });
    const view = mount("entries");
    await view.findByText("Loans still to match in the opening");
    const messages: string[] = [];

    const observer = new MutationObserver(() => {
      messages.push(view.container.textContent ?? "");
    });

    observer.observe(view.container, {
      childList: true,
      subtree: true,
      characterData: true,
    });

    try {
      await matchHalf(view);
      await view.findByText("Clean water lent $100.00");
      await vi.waitFor(() =>
        expect(view.getByLabelText("Amount to match")).toHaveProperty(
          "value",
          "",
        ),
      );
      answers.loans = openingList(10_000, 5000, [saved, existing]);
      await act(async () => {
        await client.invalidateQueries();
      });
      await view.findByText("Relief borrowed $50.00");
      expect(view.queryByText(/couldn’t load the change/u)).toBeNull();
      expect(messages.join(" ")).not.toContain("couldn’t load the change");
    } finally {
      observer.disconnect();
    }
  });

  it.each([
    "same ID",
    "different amount",
    "different borrower",
    "new advance",
  ] as const)(
    "warns when both amounts shrink but the refreshed loan has a %s",
    async (kind) => {
      const existing = openingLoan(WATER);
      const loan = openingLoan(RELIEF);

      const other = {
        "same ID": existing,
        "different amount": { ...loan, lentCents: 5000, openCents: 5000 },
        "different borrower": { ...loan, borrowerId: BANK },
        "new advance": { ...loan, fromOpening: false },
      };

      answers.loans = openingList(40_000, 40_000, [existing]);
      matched.mockImplementationOnce(() => {
        answers.loans = openingList(20_000, 20_000, [other[kind]]);
      });
      const view = mount("entries");
      await view.findByText("Loans still to match in the opening");
      await matchHalf(view);
      await view.findByText("Clean water lent $200.00");
      await vi.waitFor(() =>
        expect(view.getByLabelText("Amount to match")).toHaveProperty(
          "value",
          "",
        ),
      );
      await view.findByText(/couldn’t load the change/u);
    },
  );

  it("keeps the link to the original loan but offers no reversal of a reversal", async () => {
    answers.entry = json({
      entry: {
        ...moved,
        loanId: WATER,
        correction: "reversal",
        correctsEntryId: WATER,
      },
    });
    const view = mount("entries");
    await view.findByText(WHY);
    click(view, /^Open the entry of/u);
    await view.findByRole("button", { name: "Open the entry it corrects" });
    expect(view.queryByRole("button", { name: "Reverse entry" })).toBeNull();
    expect(
      view.getByText(
        "A reversal of a loan or repayment can’t be reversed. Make a new move instead.",
      ),
    ).toBeTruthy();
  });

  it("omits the donor warning when a loan is refused", async () => {
    answers.preview = json({
      state: "found",
      preview: {
        ...LINES,
        previewSha256: SHA,
        amountCents: 50_000,
        restrictedAmountCents: 40_000,
        refusals: [
          {
            reason: "fund_share_short",
            amountCents: 10_000,
            fundId: WATER,
            line: null,
            entryId: null,
          },
        ],
      },
    });
    const view = await lending();
    click(view, "Check move");
    await view.findByRole("heading", { name: "Check this move" });
    expect(view.queryByText(/Donors restricted/u)).toBeNull();
  });

  it("links to the release when a repayment would draw on money that is still restricted", async () => {
    answers.preview = preview([
      { reason: "loan_release_needed", fundId: RELIEF, amountCents: 5000 },
    ]);
    const view = mount("entries");
    await view.findByText("This loan is overdue.");
    click(view, /Pay back/u);
    type(view, REASON, WHY);
    click(view, "Check move");

    const link = await view.findByRole("link", {
      name: "Review donor restrictions",
    });

    expect(link.getAttribute("href")).toBe("#accounting-restrictions");
  });

  it("links an undecided loan to the borrowing rule", async () => {
    answers.preview = preview([{ reason: "loans_not_decided" }]);
    const view = await lending();
    click(view, "Check move");

    const rule = await view.findByRole("link", {
      name: "Check the rule for loans between funds",
    });

    expect(rule.getAttribute("href")).toBe("#accounting-loan-rule");
  });

  it("explains both entries for forgiveness without offering a separate action", async () => {
    const view = mount("entries");
    await view.findByText("This loan is overdue.");
    expect(view.getByText(/To forgive a loan/u).textContent).toContain(
      "move the amount for good from the lender to the borrower, then record a repayment for the same amount.",
    );
    expect(view.queryByRole("button", { name: /forgive/iu })).toBeNull();
  });

  it.each(["loan", "repayment"])(
    "remembers a %s after Cancel and another check",
    async (movement) => {
      const view = mount("entries");

      for (const repeat of [false, true]) {
        await view.findByText("This loan is overdue.");

        if (movement === "loan") {
          click(view, "Move money between funds");
          await pick(view, "How should the money move?", "As a loan");
          await pick(view, "From fund", "Clean water");
          await pick(view, "To fund", "Relief");
          type(view, "Amount to move", "500");
        } else {
          click(view, /Pay back/u);
        }

        type(view, REASON, WHY);
        answers.preview = json({
          state: "found",
          preview: {
            ...LINES,
            previewSha256: repeat ? "b".repeat(64) : SHA,
            amountCents: movement === "loan" ? 50_000 : 30_000,
            restrictedAmountCents: 0,
            refusals: [],
          },
        });
        click(view, "Check move");
        await view.findByRole("heading", { name: "Check this move" });
        answers.post = repeat
          ? json({
              outcome: "exact_replay",
              legalEntityId: ENTITY,
              entryId: MOVE,
            })
          : lost;
        click(view, "Move the money");

        if (!repeat) {
          await view.findByText("The move isn’t confirmed");
          click(view, "Cancel");
        }
      }

      const ids = () =>
        sent.mock.calls.flatMap(([path, { commandId }]) =>
          path === "" ? [commandId] : [],
        );

      await vi.waitFor(() => expect(ids()).toHaveLength(2));
      expect(new Set(ids()).size).toBe(1);
      await view.findByText("The money was already moved");
    },
  );

  it("lends with an optional date and explains the protected amount before posting", async () => {
    answers.preview = json({
      state: "found",
      preview: {
        ...LINES,
        previewSha256: SHA,
        amountCents: 50_000,
        restrictedAmountCents: 12_500,
        refusals: [],
      },
    });
    const view = await lending();
    type(view, "Pay back by", "2026-07-13");
    click(view, "Check move");
    await view.findByText(/Donors restricted \$125.00/u);
    expect(sent.mock.calls[0]?.[1].transfer).toMatchObject({
      act: "loan",
      dueOn: "2026-07-13",
      restrictionKey: null,
      amountCents: 50_000,
    });
  });

  it("shows the overdue balance and starts repayment without asking for either fund again", async () => {
    const view = mount("entries");
    const overdue = await view.findByText("This loan is overdue.");
    expect(overdue.closest("li")?.id).toBe(`loan-${MOVE}`);
    click(view, /Pay back/u);
    expect(view.queryByLabelText("From fund")).toBeNull();
    expect(view.getByDisplayValue("300.00")).toBeTruthy();
    type(view, REASON, WHY);
    click(view, "Check move");
    await view.findByRole("heading", { name: "Check this move" });
    expect(sent.mock.calls[0]?.[1].transfer).toMatchObject({
      act: "repayment",
      loanId: MOVE,
      fromFundId: RELIEF,
      toFundId: WATER,
      amountCents: 30_000,
    });

    answers.bookCheck = json({ state: "found", check: HELD_BOOKS });
    await act(async () => {
      await client.invalidateQueries({
        queryKey: ["admin", "accounting", "book-check"],
      });
    });
    const post = view.getByRole("button", { name: "Move the money" });

    await waitFor(() =>
      expect(post.getAttribute("aria-disabled")).toBe("true"),
    );
    expect(post.getAttribute("aria-describedby")).toBeTruthy();
    fireEvent.click(post);
    expect(sent).toHaveBeenCalledOnce();
  });

  it("lets a reader open a loan entry but keeps repayment for finance", async () => {
    const view = mount("entries", { canManage: false });
    await view.findByText("This loan is overdue.");
    expect(view.queryByRole("button", { name: /Pay back/u })).toBeNull();
    click(view, /View entry 1/u);
    await view.findByText("Why");
  });

  it("shows what the donors of both funds asked for, and moves restricted money only once someone says that it is the same", async () => {
    const view = await movingWells();
    await pick(view, "To fund", "Relief");
    await view.findByText("Pumps for the north");
    expect(view.getByText("Wells in the north")).toBeTruthy();
    expect(view.queryByText("An endowment")).toBeNull();

    click(view, "Check move");
    expect(
      view.getAllByText(ENTRY_REFUSED.terms_not_compared).length,
    ).toBeGreaterThan(0);
    expect(sent).not.toHaveBeenCalled();

    fireEvent.click(view.getByRole("checkbox", { name: TICK }));
    click(view, "Check move");
    await view.findByRole("heading", { name: "Check this move" });
    expect(sent.mock.calls).toStrictEqual([
      ["/preview", { legalEntityId: ENTITY, transfer: asked }],
    ]);

    click(view, "Move the money");
    await view.findByText("The money was moved");
    expect(sent.mock.calls[1]).toStrictEqual([
      "",
      {
        legalEntityId: ENTITY,
        transfer: asked,
        previewSha256: SHA,
        commandId: ANY_ID,
      },
    ]);
  });

  it("takes no restricted money to the fund of the added fees, and says why", async () => {
    const fees = {
      ...fundOf("eeeeeeee-0000-4000-8000-000000000003", "Added fees"),
      holdsAddedFees: true,
    };

    const view = mount("restrictions", {
      shown: { ...chart, funds: [...chart.funds, fees] },
    });

    await view.findByText("Wells in the north");
    click(view, MOVE_WELLS);
    await view.findByLabelText("To fund");
    type(view, REASON, WHY);
    await pick(view, "To fund", "Added fees");
    expect(view.queryByRole("checkbox", { name: TICK })).toBeNull();
    click(view, "Check move");
    expect(
      view.getByRole("link", {
        name: "Added fees holds what donors pay in fees, so it takes no restricted money.",
      }),
    ).toBeTruthy();
    expect(sent).not.toHaveBeenCalled();
    await pick(view, "To fund", "Relief");
    fireEvent.click(await view.findByRole("checkbox", { name: TICK }));
    click(view, "Check move");
    await view.findByRole("heading", { name: "Check this move" });
  });

  it("says of a gift the team placed why no words of the donor stand there, and what else can end in the same way", async () => {
    answers.restrictions = restrictionsWith({
      restrictionKey: "line:1a2b3c4d-0000-4000-8000-000000000000",
      endsBy: "placed_in_service",
    });
    const view = mount("restrictions");
    fireEvent.click(
      await view.findByRole("button", {
        name: /^Move to another fund from Clean water, A gift your team placed/u,
      }),
    );
    await view.findByLabelText("To fund");
    await pick(view, "To fund", "Relief");
    await expect(
      view.findByText(
        "Your team placed this gift, so what the donor accepted doesn’t describe it. See what your team decided, and why, under “Gifts your team placed” in “Donor terms”.",
      ),
    ).resolves.toBeTruthy();
    expect(view.queryByText("No words were saved.")).toBeNull();
    expect(
      view.getByText(
        "None of its decided donor terms end in the same way. Money can still go there if a line of your opening does, or a gift your team placed there.",
      ),
    ).toBeTruthy();
  });

  it("asks again once another fund is chosen, so nobody confirms what they did not compare", async () => {
    const third = fundOf("eeeeeeee-0000-4000-8000-000000000002", "School");

    const view = mount("restrictions", {
      shown: { ...chart, funds: [...chart.funds, third] },
    });

    await view.findByText("Wells in the north");
    click(view, MOVE_WELLS);
    await pick(view, "To fund", "Relief");
    const tick = await view.findByRole("checkbox", { name: TICK });
    fireEvent.click(tick);
    expect(tick.getAttribute("aria-checked")).toBe("true");
    await pick(view, "To fund", "School");
    expect(
      view.getByRole("checkbox", { name: TICK }).getAttribute("aria-checked"),
    ).toBe("false");
    await view.findByText(/None of its decided donor terms end in the same/u);
  });

  it("names the fund whose donors gave moved money, and takes it back there without a comparison", async () => {
    answers.restrictions = restrictionsWith({
      restrictionKey: `fund:${RELIEF}:${PUMPS}`,
    });

    const view = mount("restrictions");
    await view.findByText("Pumps for the north");
    expect(view.getByText("Gifts to Relief, moved here")).toBeTruthy();
    click(view, /^Move to another fund from Clean water, Gifts to Relief/u);
    await view.findByLabelText("To fund");
    type(view, REASON, WHY);
    await pick(view, "To fund", "Relief");
    expect(view.queryByRole("checkbox", { name: TICK })).toBeNull();

    click(view, "Check move");
    await view.findByRole("heading", { name: "Check this move" });
    expect(sent.mock.calls[0]?.[1].transfer).toStrictEqual({
      ...asked,
      restrictionKey: `fund:${RELIEF}:${PUMPS}`,
      sameTerms: false,
    });
  });

  it("leaves it to the check whether money of the opening needs the comparison", async () => {
    answers.restrictions = restrictionsWith({
      restrictionKey: "opening:4",
      purpose: "Wells in the north",
    });
    answers.preview = preview([{ reason: "terms_not_compared" }]);
    const view = await movingWells(/^Move to another fund/u);
    await pick(view, "To fund", "Relief");
    await view.findByRole("checkbox", { name: TICK });
    click(view, "Check move");
    await view.findByText("This can’t be posted yet");
    expect(view.getByText(ENTRY_REFUSED.terms_not_compared)).toBeTruthy();
    expect(view.queryByRole("button", { name: "Move the money" })).toBeNull();
  });

  it.each<[string, Partial<Restriction>]>([
    ["it is a missionary's", { fundName: null }],
    [
      "it was given toward missionaries",
      { restrictionKey: `missionary:${WELLS}` },
    ],
    ["nobody decided how it ends", { endsBy: null }],
    ["its terms no longer restrict", { restricted: false }],
    ["it holds nothing", { heldCents: 0 }],
  ])("doesn't offer to move money when %s", async (_why, extra) => {
    answers.restrictions = restrictionsWith(extra);
    const view = mount("restrictions");
    await view.findByRole("list", { name: "Donor restrictions" });
    expect(view.queryByRole("button", { name: /^Move/u })).toBeNull();
  });

  it("offers no move to people who can only look, or when no other fund is open", async () => {
    const reader = mount("restrictions", { canManage: false });
    await reader.findByText("Wells in the north");
    expect(reader.queryByRole("button", { name: /^Move/u })).toBeNull();
    reader.unmount();

    const alone = mount("restrictions", {
      shown: {
        ...chart,
        funds: [fundOf(WATER, "Clean water"), fundOf(RELIEF, "Relief", false)],
      },
    });

    await alone.findByText("Wells in the north");
    expect(alone.queryByRole("button", { name: /^Move/u })).toBeNull();
  });

  it("moves money without a restriction from the entries, never to the same fund, and asks for no comparison", async () => {
    const view = mount("entries");
    await view.findByText(WHY);
    click(view, "Move money between funds");
    await view.findByText(/Only money without donor restrictions moves here/u);
    click(view, "Check move");
    expect(
      view.getAllByText("Choose the fund it comes from.").length,
    ).toBeGreaterThan(0);
    expect(
      view.getAllByText("Choose the fund it goes to.").length,
    ).toBeGreaterThan(0);
    expect(
      view.getAllByText("Enter an amount in dollars and cents.").length,
    ).toBeGreaterThan(0);

    await pick(view, "From fund", "Clean water");
    expect(
      (await optionsOf(view, "To fund")).map(({ textContent }) => textContent),
    ).toStrictEqual(["Relief"]);
    await act(async () => {
      fireEvent.keyDown(document.activeElement ?? document.body, {
        key: "Escape",
      });
    });
    await pick(view, "To fund", "Relief");
    type(view, "Amount to move", "125.5");
    type(view, REASON, WHY);
    expect(view.queryByRole("checkbox", { name: TICK })).toBeNull();
    click(view, "Check move");
    await view.findByRole("heading", { name: "Check this move" });
    expect(sent.mock.calls[0]?.[1].transfer).toStrictEqual({
      ...asked,
      restrictionKey: null,
      amountCents: 12_550,
      sameTerms: false,
    });
  });

  it.each([
    ["restrictions", MOVE_WELLS],
    ["entries", "Move money between funds"],
  ] as const)(
    "starts no move from the %s while the books wait for a check, and says why",
    async (page, name) => {
      answers.bookCheck = json({ state: "found", check: HELD_BOOKS });
      answers.restrictions = restrictionsWith({ endsBy: "never" });
      const view = mount(page);
      await view.findByText(WAITS);
      const button = view.getByRole("button", { name });
      expect(button.getAttribute("aria-disabled")).toBe("true");
      expect(
        document.querySelector(
          `[id="${button.getAttribute("aria-describedby")}"]`,
        )?.textContent,
      ).toBe(WAITS);
      fireEvent.click(button);
      expect(view.queryByRole("button", { name: "Check move" })).toBeNull();
    },
  );

  it("recognizes the first move after Cancel and a new check", async () => {
    const view = await movingWells();

    for (const repeat of [false, true]) {
      if (repeat) {
        fireEvent.click(await view.findByRole("button", { name: MOVE_WELLS }));
        await view.findByLabelText("To fund");
        type(view, REASON, WHY);
      }

      await pick(view, "To fund", "Relief");
      fireEvent.click(await view.findByRole("checkbox", { name: TICK }));
      click(view, "Check move");
      await view.findByRole("heading", { name: "Check this move" });
      answers.post = repeat
        ? json({
            outcome: "exact_replay",
            legalEntityId: ENTITY,
            entryId: MOVE,
          })
        : lost;
      click(view, "Move the money");

      if (!repeat) {
        await view.findByText("The move isn’t confirmed");
        click(view, "Cancel");
      }
    }

    await view.findByText("The money was already moved");

    const commands = sent.mock.calls.flatMap(([path, { commandId }]) =>
      path === "" ? [commandId] : [],
    );

    expect(commands).toHaveLength(2);
    expect(new Set(commands).size).toBe(1);
  });

  it("sends a move whose answer was lost again as the same command", async () => {
    const view = await movingWells();
    await pick(view, "To fund", "Relief");
    fireEvent.click(await view.findByRole("checkbox", { name: TICK }));
    click(view, "Check move");
    await view.findByRole("heading", { name: "Check this move" });
    answers.post = lost;
    click(view, "Move the money");
    await view.findByText("The move isn’t confirmed");
    answers.post = usual.post;
    click(view, "Move the money");
    await view.findByText("The money was moved");

    const commands = sent.mock.calls.flatMap(([path, { commandId }]) =>
      path === "" ? [commandId] : [],
    );

    expect(commands).toHaveLength(2);
    expect(new Set(commands).size).toBe(1);
  });

  it("offers only a reversal of a move, and says what that does", async () => {
    const view = mount("entries");
    await view.findByText(WHY);
    click(view, /^Open the entry of/u);
    await view.findByText(
      "A move between funds can’t be changed. To undo it, reverse it. Then the first fund has the money again.",
    );
    expect(view.getByRole("button", { name: "Reverse entry" })).toBeTruthy();
    expect(
      view.queryByRole("button", { name: "Post a correction" }),
    ).toBeNull();
  });
});
